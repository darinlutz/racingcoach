import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { hostname, networkInterfaces } from 'node:os';
import { isRgbw, RULE_EVENTS, type Rgbw, type RuleEvent } from '../../src/lib/lighting/model.ts';
import type { DeckStore } from './decks.ts';
import { deckState } from './deckState.ts';
import type { LightingProvider } from './providers.ts';
import type { LightingRuntime } from './runtime.ts';
import { MODES, type Mode } from './stateMachine.ts';
import { UI_HTML } from './ui.ts';

// The agent's two APIs (docs/lighting/README.md, Local API; docs/lighting/STREAM_DECK.md, The plugin):
//
// - local (127.0.0.1:8750): the CLI, the Mac's own Stream Deck and the small local page. Nothing on the network can
//   reach it. Every request but /health and the page needs the local token in
//   ~/Library/Application Support/RacingCoachLighting/local-token (Authorization: Bearer). Requests must name
//   127.0.0.1 or localhost as their Host (so a web page can't reach it by pointing a domain name at 127.0.0.1), and a
//   browser's cross-site request is refused by its Origin. Deck management (pairing codes, the list, removing) is here
//   only.
// - lan (0.0.0.0:8751, started only once a deck is paired or a pairing code is asked for): Stream Decks on other
//   computers, e.g. the sim PC's. Only from home network addresses, never from a browser (any Origin is refused), and
//   every request but /health and /pair needs a deck token (decks.ts); the local token isn't taken here, so it never
//   needs to leave the Mac. Plain HTTP on the home network: a deck token only changes the room's lights.

export const LOCAL_PORT = 8750;
export const LAN_PORT = 8751;
const MAX_BODY = 16_384;
// Open event streams per API (each Stream Deck keeps one)
const MAX_STREAMS = 16;
const STREAM_TICK_MS = 250;
const STREAM_PING_MS = 15_000;

export function hexColor(hex: string): Rgbw | null {
  const m = hex.replace(/^#/, '').match(/^([0-9a-f]{6})([0-9a-f]{2})?$/i);
  if (!m) return null;
  const n = (i: number) => parseInt(m[1].slice(i, i + 2), 16);
  return [n(0), n(2), n(4), m[2] ? parseInt(m[2], 16) : 0];
}

const allowedHost = (host: string | undefined, port: number) => host === `127.0.0.1:${port}` || host === `localhost:${port}`;

function tokenMatches(given: string, token: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

// A home network (or this computer's) address: 10/8, 172.16/12, 192.168/16, link-local, loopback, IPv6 ULA and
// link-local, and IPv4 written as IPv6
export function isPrivateAddress(address: string | undefined): boolean {
  if (!address) return false;
  const a = address.toLowerCase().replace(/^::ffff:/, '');
  const v4 = a.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (v4) {
    const [x, y] = [Number(v4[1]), Number(v4[2])];
    return x === 10 || x === 127 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254);
  }
  return a === '::1' || /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);
}

// This Mac's home network addresses, to type into a Stream Deck on another computer: its .local name, then IPv4
export function lanAddresses(): string[] {
  const name = hostname();
  const names = name ? [name.endsWith('.local') ? name : `${name}.local`] : [];
  const ips = Object.values(networkInterfaces())
    .flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal && isPrivateAddress(i.address))
    .map((i) => i!.address);
  return [...names, ...new Set(ips)];
}

async function body(request: IncomingMessage): Promise<Record<string, unknown>> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error('Body too large');
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return parsed && typeof parsed === 'object' ? parsed : {};
}

const send = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(data));
};

export type ApiOptions = {
  // Paired Stream Decks: their tokens are taken on both APIs, and the local one manages them
  decks?: DeckStore;
  // Called when a pairing code is asked for, so the home network API is listening before it's typed in
  onPairingStarted?: () => void;
};

type Access = { kind: 'local'; port: number } | { kind: 'lan'; port: number };

function makeHandler(runtime: LightingRuntime, localToken: string | null, version: string, access: Access, options: ApiOptions) {
  const streams = new Set<ServerResponse>();
  const decks = options.decks;

  // The state as an event stream: sent at once, then whenever it changes; ended when its deck is removed
  const stream = (req: IncomingMessage, res: ServerResponse, deckId: string | null) => {
    if (streams.size >= MAX_STREAMS) return send(res, 503, { error: 'Too many Stream Decks connected' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Content-Type-Options': 'nosniff' });
    streams.add(res);
    let last = '';
    let wrote = Date.now();
    const tick = () => {
      if (deckId && !decks?.has(deckId)) return res.end();
      const data = JSON.stringify(deckState(runtime, version));
      if (data !== last) {
        last = data;
        res.write(`event: state\ndata: ${data}\n\n`);
        wrote = Date.now();
      } else if (Date.now() - wrote > STREAM_PING_MS) {
        res.write(': ping\n\n');
        wrote = Date.now();
      }
    };
    tick();
    const timer = setInterval(tick, STREAM_TICK_MS);
    const end = () => {
      clearInterval(timer);
      streams.delete(res);
    };
    req.on('close', end);
    res.on('close', end);
  };

  return async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const port = access.port;
      if (access.kind === 'local') {
        if (!allowedHost(req.headers.host, port)) return send(res, 421, { error: 'Use 127.0.0.1' });
        const origin = req.headers.origin;
        if (origin && origin !== `http://127.0.0.1:${port}` && origin !== `http://localhost:${port}`) return send(res, 403, { error: 'Cross-site request' });
      } else {
        if (!isPrivateAddress(req.socket.remoteAddress)) return send(res, 403, { error: 'Only from the home network' });
        // A Stream Deck plugin sends no Origin; a browser always does on a POST, and a page has no business here
        if (req.headers.origin) return send(res, 403, { error: 'Not from a browser' });
      }
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
      const path = url.pathname.replace(/\/+$/, '') || '/';

      if (req.method === 'GET' && path === '/health') return send(res, 200, { ok: true, version });
      if (access.kind === 'local' && req.method === 'GET' && path === '/') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'",
          'X-Frame-Options': 'DENY',
        });
        return res.end(UI_HTML);
      }
      // Pairing a Stream Deck on another computer with the code `racingcoach-lighting deck pair` printed
      if (access.kind === 'lan' && req.method === 'POST' && path === '/pair') {
        if (!decks) return send(res, 404, { error: 'Not found' });
        const input = await body(req);
        const result = decks.pair(input.code, input.name, req.socket.remoteAddress ?? null);
        if (!result.ok) {
          const error = {
            noCode: 'No pairing code is waiting: run racingcoach-lighting deck pair on the Mac',
            expired: 'That code has expired: run racingcoach-lighting deck pair again',
            wrong: 'Wrong code',
            full: 'Too many Stream Decks are paired: remove one with racingcoach-lighting deck remove',
          }[result.reason];
          return send(res, 403, { error, reason: result.reason });
        }
        return send(res, 200, { ok: true, token: result.token, deck: result.deck, agent: hostname(), version });
      }

      const auth = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1] ?? '';
      const local = access.kind === 'local' && localToken !== null && tokenMatches(auth, localToken);
      const deck = local ? null : (decks?.verify(auth, req.socket.remoteAddress ?? null) ?? null);
      if (!local && !deck) return send(res, 401, { error: access.kind === 'local' ? 'Missing or wrong local token' : 'Missing, wrong or removed deck token: pair this Stream Deck again' });

      if (req.method === 'GET' && path === '/state') return send(res, 200, deckState(runtime, version));
      if (req.method === 'GET' && path === '/events') return stream(req, res, deck?.id ?? null);

      // Deck management: the Mac only, with the local token
      if (path === '/decks' || path.startsWith('/decks/')) {
        if (!local || !decks) return send(res, 404, { error: 'Not found' });
        const segments = path.split('/').filter(Boolean);
        if (req.method === 'GET' && segments.length === 1) return send(res, 200, { decks: decks.list(), listening: decks.count > 0 || decks.pairingOpen() });
        if (req.method === 'POST' && segments[1] === 'pairing-code') {
          const code = decks.startPairing();
          options.onPairingStarted?.();
          return send(res, 200, { ...code, port: LAN_PORT, addresses: lanAddresses() });
        }
        if (req.method === 'POST' && segments.length === 3 && segments[2] === 'remove') {
          return decks.remove(segments[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No such Stream Deck' });
        }
        return send(res, 404, { error: 'Not found' });
      }

      const input = req.method === 'POST' ? await body(req) : {};
      const segments = path.split('/').filter(Boolean);

      if (req.method === 'GET' && path === '/status') return send(res, 200, { version, ...runtime.status() });
      if (req.method === 'GET' && path === '/zones') return send(res, 200, { zones: runtime.status().zones });
      if (req.method === 'GET' && path === '/scenes') return send(res, 200, { scenes: runtime.config.scenes.map((s) => ({ id: s.id, name: s.name })), active: runtime.sceneId });
      if (req.method === 'GET' && path === '/diagnostics') return send(res, 200, { diagnostics: runtime.recentDiagnostics() });
      if (req.method === 'GET' && path === '/controllers') {
        return send(res, 200, { controllers: runtime.config.controllers.map((c) => ({ ...c, ...runtime.status().controllers.find((s) => s.id === c.id) })) });
      }
      if (req.method === 'POST' && segments[0] === 'controllers' && segments[2] === 'test') {
        const provider: LightingProvider | undefined = runtime.providers.get(segments[1]);
        if (!provider) return send(res, 404, { error: 'No such controller' });
        const started = Date.now();
        try {
          const info = await provider.info();
          return send(res, 200, { ok: true, latencyMs: Date.now() - started, info });
        } catch (error) {
          return send(res, 200, { ok: false, latencyMs: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
        }
      }
      if (req.method === 'POST' && segments[0] === 'zones' && segments[2] === 'state') {
        const color = typeof input.color === 'string' ? hexColor(input.color) : isRgbw(input.color) ? input.color : undefined;
        if (input.color !== undefined && !color) return send(res, 400, { error: 'color is RRGGBB, RRGGBBWW or [r,g,b,w]' });
        const ok = runtime.changeZone(segments[1], {
          toggle: input.toggle === true,
          on: typeof input.on === 'boolean' ? input.on : undefined,
          color: color ?? undefined,
          brightness: typeof input.brightness === 'number' ? input.brightness : undefined,
          effect: typeof input.effect === 'number' ? input.effect : undefined,
        });
        return ok ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No such zone' });
      }
      if (req.method === 'POST' && segments[0] === 'scenes' && segments[2] === 'activate') {
        return runtime.activateScene(segments[1]) ? send(res, 200, { ok: true }) : send(res, 404, { error: 'No such scene' });
      }
      if (req.method === 'POST' && path === '/mode') {
        const mode = String(input.mode ?? '').toUpperCase() as Mode;
        if (!MODES.includes(mode)) return send(res, 400, { error: `mode is one of ${MODES.join(', ')}` });
        runtime.setMode(mode);
        return send(res, 200, { ok: true, mode });
      }
      if (req.method === 'POST' && path === '/brightness') {
        const value =
          input.action === 'increase' ? runtime.masterBrightness + 0.1 : input.action === 'decrease' ? runtime.masterBrightness - 0.1 : typeof input.percent === 'number' ? input.percent / 100 : NaN;
        if (!Number.isFinite(value)) return send(res, 400, { error: 'action increase|decrease, or percent 0-100' });
        runtime.setMasterBrightness(value);
        return send(res, 200, { ok: true, masterBrightness: runtime.masterBrightness });
      }
      if (req.method === 'POST' && path === '/test/pit-limiter') {
        const active = runtime.testEvent('pitLimiter', input.toggle === true ? 'toggle' : input.active === true);
        return send(res, 200, { ok: true, active, ruleEnabled: runtime.ruleFollows('pitLimiter') });
      }
      // Any rule event, e.g. { event: 'yellowFlag', toggle: true }: a flag's look can be tried before the collector sends flags
      if (req.method === 'POST' && path === '/test/event') {
        const event = String(input.event ?? '') as RuleEvent;
        if (!RULE_EVENTS.includes(event)) return send(res, 400, { error: `event is one of ${RULE_EVENTS.join(', ')}` });
        const active = runtime.testEvent(event, input.toggle === true ? 'toggle' : input.active === true);
        return send(res, 200, { ok: true, event, active, ruleEnabled: runtime.ruleFollows(event) });
      }
      if (req.method === 'POST' && path === '/color') {
        const color = typeof input.color === 'string' ? hexColor(input.color) : isRgbw(input.color) ? input.color : null;
        if (!color) return send(res, 400, { error: 'color is RRGGBB, RRGGBBWW or [r,g,b,w]' });
        runtime.setColor(color);
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && (path === '/all-off' || path === '/all-on')) {
        runtime.setAllOff(path === '/all-off');
        return send(res, 200, { ok: true });
      }
      if (req.method === 'POST' && path === '/restore') {
        if (input.what === 'defaults') runtime.restoreDefaults();
        else runtime.restoreBaseline();
        return send(res, 200, { ok: true });
      }
      return send(res, 404, { error: 'Not found' });
    } catch (error) {
      if (res.headersSent) return res.end();
      return send(res, 400, { error: error instanceof Error ? error.message : 'Bad request' });
    }
  };
}

export function startLocalApi(runtime: LightingRuntime, token: string, version: string, port = LOCAL_PORT, options: ApiOptions = {}): Server {
  const server = createServer(makeHandler(runtime, token, version, { kind: 'local', port }, options));
  server.listen(port, '127.0.0.1');
  return server;
}

// The home network API for Stream Decks on other computers; host is 0.0.0.0 (every interface) but for tests
export function startLanApi(runtime: LightingRuntime, decks: DeckStore, version: string, port = LAN_PORT, host = '0.0.0.0'): Server {
  const server = createServer(makeHandler(runtime, null, version, { kind: 'lan', port }, { decks }));
  server.listen(port, host);
  return server;
}
