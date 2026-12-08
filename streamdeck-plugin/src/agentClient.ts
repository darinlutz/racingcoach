import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { DeckState } from '../../lighting-agent/lib/deckState.ts';
import { SseParser } from '../../lighting-agent/lib/sse.ts';
import type { LinkStatus } from './keys.ts';

// How the plugin reaches the RacingCoach Lighting Agent (docs/lighting/STREAM_DECK.md, The plugin):
//   - on the Mac that runs the agent, with no address set: 127.0.0.1:8750 with the agent's local token, read from its
//     file, so the Mac's Stream Deck needs no pairing
//   - anywhere else (the sim PC): the Mac's address on the home network, port 8751, with the deck token pairing gave
// One event stream (GET /events) brings the state, sent again whenever it changes; presses are short POSTs. The stream
// reconnects on its own, backing off to 10 s (30 s once the token is refused).

export const LOCAL_PORT = 8750;
export const LAN_PORT = 8751;

// The plugin's global settings (Stream Deck keeps them per computer, never in a profile)
export type GlobalSettings = { host?: string; token?: string; agentName?: string };

export type Endpoint = { base: string; token: string; local: boolean };
export type Problem = { problem: Extract<LinkStatus, 'notSetUp' | 'noLocalToken'> };

// A host name or IPv4 address, with a port when not 8751
export const hostOk = (host: string) => /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?(?::\d{1,5})?$/.test(host);
const isLoopback = (host: string) => host === '' || host === 'localhost' || host === '127.0.0.1';

// The agent's file (lighting-agent/lib/platform.ts); RC_LIGHTING_HOME moves it, as it does the agent's (tests)
export function localTokenPath(home = homedir()): string {
  const dir = process.env.RC_LIGHTING_HOME ?? join(home, 'Library', 'Application Support', 'RacingCoachLighting');
  return join(dir, 'local-token');
}

export function readLocalToken(path = localTokenPath()): string | null {
  try {
    const token = readFileSync(path, 'utf8').trim();
    return /^[A-Za-z0-9_-]{32,}$/.test(token) ? token : null;
  } catch {
    return null;
  }
}

export function endpointFor(settings: GlobalSettings, platform: string, localToken: () => string | null = readLocalToken): Endpoint | Problem {
  const host = (settings.host ?? '').trim();
  if (isLoopback(host)) {
    // Only the Mac runs the agent
    if (platform !== 'darwin') return { problem: 'notSetUp' };
    const token = localToken();
    return token ? { base: `http://127.0.0.1:${LOCAL_PORT}`, token, local: true } : { problem: 'noLocalToken' };
  }
  if (!hostOk(host) || !settings.token) return { problem: 'notSetUp' };
  return { base: `http://${host.includes(':') ? host : `${host}:${LAN_PORT}`}`, token: settings.token, local: false };
}

export const backoffMs = (attempt: number) => Math.min(10_000, 500 * 2 ** attempt);
const STALE_MS = 40_000; // the agent sends a ping every 15 s at least
const REQUEST_TIMEOUT_MS = 4000;

type Handlers = {
  onState: (state: DeckState | null) => void;
  onLink: (link: LinkStatus, message?: string) => void;
  log: (text: string) => void;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class AgentClient {
  state: DeckState | null = null;
  link: LinkStatus = 'notSetUp';
  private endpoint: Endpoint | null = null;
  private generation = 0;
  private abort: AbortController | null = null;
  private readonly handlers: Handlers;

  constructor(handlers: Handlers) {
    this.handlers = handlers;
  }

  private setLink(link: LinkStatus, message?: string) {
    if (link === this.link && link !== 'offline') return;
    this.link = link;
    this.handlers.onLink(link, message);
  }

  private setState(state: DeckState | null) {
    this.state = state;
    this.handlers.onState(state);
  }

  // A new address or token (or the same again, to reconnect at once, e.g. after the computer wakes)
  configure(target: Endpoint | Problem) {
    this.generation += 1;
    this.abort?.abort();
    this.setState(null);
    if ('problem' in target) {
      this.endpoint = null;
      this.setLink(target.problem);
      return;
    }
    this.endpoint = target;
    this.setLink('connecting');
    void this.run(this.generation, target);
  }

  close() {
    this.generation += 1;
    this.abort?.abort();
  }

  private async run(generation: number, endpoint: Endpoint) {
    let attempt = 0;
    while (generation === this.generation) {
      const abort = new AbortController();
      this.abort = abort;
      let lastByte = Date.now();
      const watchdog = setInterval(() => Date.now() - lastByte > STALE_MS && abort.abort(), 5000);
      try {
        const response = await fetch(`${endpoint.base}/events`, { headers: { Authorization: `Bearer ${endpoint.token}` }, signal: abort.signal });
        if (response.status === 401) {
          this.setState(null);
          this.setLink('unauthorized', 'The agent refused this Stream Deck: pair it again');
          await sleep(30_000);
          continue;
        }
        if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
        attempt = 0;
        const decoder = new TextDecoder();
        const parser = new SseParser((message) => {
          if (message.event !== 'state' || generation !== this.generation) return;
          this.setState(JSON.parse(message.data) as DeckState);
          this.setLink('ok');
        });
        const reader = response.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          lastByte = Date.now();
          parser.push(decoder.decode(value, { stream: true }));
        }
        throw new Error('The agent closed the connection');
      } catch (error) {
        if (generation !== this.generation) return;
        if (this.link === 'ok' || this.link === 'connecting') this.handlers.log(`Lighting agent unreachable at ${endpoint.base}: ${error instanceof Error ? error.message : String(error)}`);
        this.setState(null);
        this.setLink('offline');
        await sleep(backoffMs(attempt++));
      } finally {
        clearInterval(watchdog);
      }
    }
  }

  // A key press: POST to the agent; throws with the agent's reason when refused
  async post(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const endpoint = this.endpoint;
    if (!endpoint) throw new Error('This Stream Deck isn’t connected to the lighting agent yet');
    const response = await fetch(`${endpoint.base}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${endpoint.token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const answer = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) throw new Error(typeof answer.error === 'string' ? answer.error : `HTTP ${response.status}`);
    return answer;
  }

  // The local page for the Status key: the agent's own on the Mac, else the site's Lighting Control
  pageUrl(): string {
    const endpoint = this.endpoint;
    return endpoint?.local ? `${endpoint.base}/#token=${endpoint.token}` : 'https://racingcoach.app/admin/lighting';
  }
}

export type Paired = { token: string; agent: string; deckId: string };

// Pairing with the code `racingcoach-lighting deck pair` printed on the Mac
export async function pairWith(host: string, code: string, name: string): Promise<Paired> {
  const clean = host.trim();
  if (isLoopback(clean)) throw new Error('Type the Mac’s address on the home network (it’s printed by racingcoach-lighting deck pair)');
  if (!hostOk(clean)) throw new Error('That isn’t an address: type e.g. 192.168.1.20 or MacBook-Pro.local');
  const base = `http://${clean.includes(':') ? clean : `${clean}:${LAN_PORT}`}`;
  let response: Response;
  try {
    response = await fetch(`${base}/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, name }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error(`Couldn’t reach the Mac at ${clean}: is the agent running, the address right, and node allowed through the Mac’s firewall?`);
  }
  const answer = (await response.json().catch(() => ({}))) as { token?: string; agent?: string; deck?: { id: string }; error?: string };
  if (!response.ok || !answer.token) throw new Error(answer.error ?? `HTTP ${response.status}`);
  return { token: answer.token, agent: answer.agent ?? clean, deckId: answer.deck?.id ?? '' };
}
