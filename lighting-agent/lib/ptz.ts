import { createHash, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { connect } from 'node:net';
import { join } from 'node:path';
import {
  nextSwitchAt,
  SHOT_PRESETS,
  shotAt,
  type CameraAgentStatus,
  type CameraCommand,
  type CameraShot,
  type CameraState,
} from '../../src/lib/ptz/cameraModel.ts';
import { homeDir, readJson, type Logger } from './platform.ts';

// The sim room's PTZ camera (docs/lighting/PTZ_CAMERA.md). The website never reaches the camera: the Live Racing
// page's buttons and the Admin page's camera test become camera events on the lighting agent's event stream
// (src/lib/lighting/hub.ts), and this module, on the Mac, sends the camera the command over the home network.
//
// The camera is set up in ptz.json beside config.json (~/Library/Application Support/RacingCoachLighting/), which
// never leaves the Mac: its address and any password stay here. Protocols:
//   visca-ip   Sony's VISCA over IP (UDP, port 52381, with its 8-byte header): Sony, BirdDog, many others
//   visca-udp  plain VISCA in UDP packets (port 1259): PTZOptics, Marshall, AVer, most "NDI|HX" cameras
//   visca-tcp  plain VISCA over TCP (port 5678): PTZOptics and others
//   http       a URL per command ({host}, {preset} filled in), e.g. PTZOptics' /cgi-bin/ptzctrl.cgi
// A preset number goes out as the preset plus presetOffset: cameras that count their presets from 0 need -1.
// Which preset each of the site's shots recalls is presets ({ "sim": 4, "driver": 1, "wheel": 2 }), so a camera whose
// presets are already saved for other uses (another Stream Deck's keys) keeps them; unset shots use SHOT_PRESETS (1-3).

export type PtzProtocol = 'visca-ip' | 'visca-udp' | 'visca-tcp' | 'http';
const PROTOCOLS: PtzProtocol[] = ['visca-ip', 'visca-udp', 'visca-tcp', 'http'];
const DEFAULT_PORTS: Record<PtzProtocol, number> = { 'visca-ip': 52381, 'visca-udp': 1259, 'visca-tcp': 5678, http: 80 };

export type PtzConfig = {
  protocol: PtzProtocol;
  host: string;
  port: number;
  presetOffset: number;
  presets: Record<CameraShot, number>;
  timeoutMs: number;
  http: { recall: string; store: string; home: string; username: string; password: string };
};

// PTZOptics' HTTP-CGI commands, the http protocol's defaults
const PTZOPTICS_HTTP = {
  recall: 'http://{host}/cgi-bin/ptzctrl.cgi?ptzcmd&poscall&{preset}',
  store: 'http://{host}/cgi-bin/ptzctrl.cgi?ptzcmd&posset&{preset}',
  home: 'http://{host}/cgi-bin/ptzctrl.cgi?ptzcmd&home',
};

export const PTZ_CONFIG_FILE = 'ptz.json';

// ptz.json, checked; { config: null } when there's none (no camera), { error } when it's wrong
export function parsePtzConfig(value: unknown): { config: PtzConfig | null; error?: string } {
  if (value === null || value === undefined) return { config: null };
  if (typeof value !== 'object') return { config: null, error: 'ptz.json must be a JSON object' };
  const v = value as Record<string, unknown>;
  if (v.enabled === false) return { config: null };
  const protocol = v.protocol as PtzProtocol;
  if (!PROTOCOLS.includes(protocol)) return { config: null, error: `protocol must be one of ${PROTOCOLS.join(', ')}` };
  const host = typeof v.host === 'string' ? v.host.trim() : '';
  if (!/^[A-Za-z0-9.:\-[\]]{1,253}$/.test(host)) return { config: null, error: 'host must be the camera’s address, e.g. 192.168.1.60' };
  const port = v.port === undefined ? DEFAULT_PORTS[protocol] : Number(v.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { config: null, error: 'port must be 1-65535' };
  const presetOffset = v.presetOffset === undefined ? 0 : Number(v.presetOffset);
  if (!Number.isInteger(presetOffset) || presetOffset < -1 || presetOffset > 1) return { config: null, error: 'presetOffset must be -1, 0 or 1' };
  const presets = { ...SHOT_PRESETS };
  if (v.presets !== undefined) {
    if (!v.presets || typeof v.presets !== 'object' || Array.isArray(v.presets)) return { config: null, error: 'presets must be an object, e.g. { "sim": 4, "driver": 1, "wheel": 2 }' };
    for (const [shot, n] of Object.entries(v.presets as Record<string, unknown>)) {
      if (!Object.hasOwn(SHOT_PRESETS, shot)) return { config: null, error: `presets: unknown shot "${shot}" (sim, driver or wheel)` };
      if (!Number.isInteger(n) || (n as number) < 1 || (n as number) > 254) return { config: null, error: `presets.${shot} must be a preset number, 1-254` };
      presets[shot as CameraShot] = n as number;
    }
  }
  const timeoutMs = v.timeoutMs === undefined ? 3000 : Number(v.timeoutMs);
  if (!Number.isFinite(timeoutMs) || timeoutMs < 200 || timeoutMs > 30_000) return { config: null, error: 'timeoutMs must be 200-30000' };
  const h = (v.http && typeof v.http === 'object' ? v.http : {}) as Record<string, unknown>;
  const str = (x: unknown, fallback: string) => (typeof x === 'string' && x.trim() ? x.trim() : fallback);
  return {
    config: {
      protocol,
      host,
      port,
      presetOffset,
      presets,
      timeoutMs,
      http: {
        recall: str(h.recall, PTZOPTICS_HTTP.recall),
        store: str(h.store, PTZOPTICS_HTTP.store),
        home: str(h.home, PTZOPTICS_HTTP.home),
        username: str(h.username, ''),
        password: str(h.password, ''),
      },
    },
  };
}

export function loadPtzConfig(log?: Logger): PtzConfig | null {
  const path = join(homeDir(), PTZ_CONFIG_FILE);
  let raw: unknown;
  try {
    raw = readJson<unknown>(path);
  } catch (error) {
    log?.('error', `${path} isn't valid JSON; the PTZ camera is off`, { error: error instanceof Error ? error.message : String(error) });
    return null;
  }
  const parsed = parsePtzConfig(raw);
  if (parsed.error) log?.('error', `${path}: ${parsed.error}; the PTZ camera is off`);
  return parsed.config;
}

// ---- VISCA ----

const presetByte = (preset: number, offset: number) => {
  const pp = preset + offset;
  if (!Number.isInteger(pp) || pp < 0 || pp > 0xfe) throw new Error(`Preset ${preset} is out of the camera's range`);
  return pp;
};

// The VISCA command for a camera command (camera address 1)
export function viscaPayload(command: CameraCommand, presetOffset = 0): number[] {
  if (command.action === 'home') return [0x81, 0x01, 0x06, 0x04, 0xff];
  return [0x81, 0x01, 0x04, 0x3f, command.action === 'recall' ? 0x02 : 0x01, presetByte(command.preset, presetOffset), 0xff];
}

// Sony's VISCA over IP: payload type 0x0100 (a VISCA command), payload length, sequence number, then the command
export function viscaOverIp(payload: number[], sequence: number): Buffer {
  const packet = Buffer.alloc(8 + payload.length);
  packet.writeUInt16BE(0x0100, 0);
  packet.writeUInt16BE(payload.length, 2);
  packet.writeUInt32BE(sequence >>> 0, 4);
  Buffer.from(payload).copy(packet, 8);
  return packet;
}

// The camera's answer in some bytes: 90 4y FF acknowledged, 90 5y FF done, 90 6y .. FF refused; null when none yet
export function viscaReply(bytes: Uint8Array): 'ack' | 'done' | 'error' | null {
  let result: 'ack' | 'done' | 'error' | null = null;
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] !== 0x90) continue;
    const kind = bytes[i + 1] & 0xf0;
    if (kind === 0x60) return 'error';
    if (kind === 0x50) result = 'done';
    else if (kind === 0x40 && result === null) result = 'ack';
  }
  return result;
}

const VISCA_ERRORS: Record<number, string> = { 0x02: 'syntax error', 0x03: 'command buffer full', 0x04: 'command canceled', 0x05: 'no socket', 0x41: 'command not executable now' };

function viscaErrorText(bytes: Uint8Array): string {
  for (let i = 0; i + 2 < bytes.length; i++) if (bytes[i] === 0x90 && (bytes[i + 1] & 0xf0) === 0x60) return `Camera refused the command (${VISCA_ERRORS[bytes[i + 2]] ?? `error ${bytes[i + 2]}`})`;
  return 'Camera refused the command';
}

// ---- The camera ----

export class PtzCamera {
  readonly config: PtzConfig;
  private sequence = 0;
  private resetSent = false;
  // One command at a time: a camera given a second while moving may drop the first
  private queue: Promise<unknown> = Promise.resolve();

  constructor(config: PtzConfig) {
    this.config = config;
  }

  // Sends one command; resolves with how long the camera took to answer (ms)
  send(command: CameraCommand): Promise<number> {
    const run = this.queue.then(() => this.sendNow(command));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async sendNow(command: CameraCommand): Promise<number> {
    const started = Date.now();
    const { protocol } = this.config;
    if (protocol === 'http') await this.sendHttp(command);
    else {
      const payload = viscaPayload(command, this.config.presetOffset);
      if (protocol === 'visca-tcp') await this.sendTcp(payload);
      else await this.sendUdp(payload);
    }
    return Date.now() - started;
  }

  private async sendHttp(command: CameraCommand): Promise<void> {
    const { http, host, port, presetOffset, timeoutMs } = this.config;
    const template = command.action === 'home' ? http.home : command.action === 'recall' ? http.recall : http.store;
    const preset = command.action === 'home' ? '' : String(presetByte(command.preset, presetOffset));
    const url = template
      .replaceAll('{host}', port === 80 ? host : `${host}:${port}`)
      .replaceAll('{preset}', preset);
    const signal = AbortSignal.timeout(timeoutMs);
    const get = async (authorization?: string) => {
      const response = await fetch(url, { headers: authorization ? { Authorization: authorization } : {}, signal }).catch((error: unknown) => {
        throw new Error(`Camera not reachable over HTTP (${error instanceof Error ? error.message : String(error)})`);
      });
      await response.arrayBuffer().catch(() => null);
      return response;
    };
    // The first request carries no password; the camera's 401 says how it wants one (Basic, or Digest, as newer
    // PTZOptics firmware does), so a password never goes out in the clear to a camera that asks for Digest
    let response = await get();
    if (response.status === 401 && http.username) {
      const authorization = httpAuthorization(response.headers.get('www-authenticate') ?? '', http.username, http.password, new URL(url));
      if (authorization) response = await get(authorization);
    }
    if (response.status === 401) throw new Error('Camera refused the user name or password (HTTP 401)');
    if (!response.ok) throw new Error(`Camera answered HTTP ${response.status}`);
  }

  private sendUdp(payload: number[]): Promise<void> {
    const { host, port, timeoutMs, protocol } = this.config;
    const overIp = protocol === 'visca-ip';
    return new Promise((resolve, reject) => {
      const socket = createSocket(host.includes(':') ? 'udp6' : 'udp4');
      const finish = (error?: Error) => {
        clearTimeout(timer);
        socket.close();
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => finish(new Error(`No answer from the camera at ${protocol} port ${port}`)), timeoutMs);
      socket.on('error', (error) => finish(new Error(`Camera not reachable (${error.message})`)));
      socket.on('message', (message) => {
        // Sony answers a sequence reset with 0x0201; it says nothing about the command
        if (overIp && message[0] === 0x02) return;
        const reply = viscaReply(overIp && message[0] === 0x01 ? message.subarray(8) : message);
        if (reply === 'error') finish(new Error(viscaErrorText(message)));
        else if (reply) finish();
      });
      const packets: Buffer[] = [];
      if (overIp && !this.resetSent) {
        // Sony's sequence number reset (payload type 0x0200), once per run, so the camera takes our numbering
        const reset = Buffer.from([0x02, 0x00, 0x00, 0x01, 0, 0, 0, 0, 0x01]);
        packets.push(reset);
        this.resetSent = true;
        this.sequence = 0;
      }
      packets.push(overIp ? viscaOverIp(payload, ++this.sequence) : Buffer.from(payload));
      for (const packet of packets) socket.send(packet, port, host, (error) => error && finish(new Error(`Camera not reachable (${error.message})`)));
    });
  }

  private sendTcp(payload: number[]): Promise<void> {
    const { host, port, timeoutMs } = this.config;
    return new Promise((resolve, reject) => {
      const socket = connect({ host, port });
      let received = Buffer.alloc(0);
      const finish = (error?: Error) => {
        clearTimeout(timer);
        socket.destroy();
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => finish(new Error(`No answer from the camera at TCP port ${port}`)), timeoutMs);
      socket.on('error', (error) => finish(new Error(`Camera not reachable (${error.message})`)));
      socket.on('connect', () => socket.write(Buffer.from(payload)));
      socket.on('data', (chunk) => {
        received = Buffer.concat([received, chunk]).subarray(-64);
        const reply = viscaReply(received);
        if (reply === 'error') finish(new Error(viscaErrorText(received)));
        else if (reply) finish();
      });
    });
  }
}

// ---- HTTP login ----

// The Authorization header answering a camera's 401 challenge: Digest (RFC 7616: MD5 or SHA-256, -sess, qop auth)
// or Basic; null for a scheme we can't answer
export function httpAuthorization(challenge: string, username: string, password: string, url: URL, cnonce = randomBytes(8).toString('hex')): string | null {
  const scheme = challenge.trim().split(/\s+/)[0]?.toLowerCase();
  if (scheme === 'basic') return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  if (scheme !== 'digest') return null;
  const params: Record<string, string> = {};
  for (const m of challenge.matchAll(/(\w+)=(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g)) params[m[1].toLowerCase()] = m[2] ?? m[3];
  const { realm = '', nonce, opaque } = params;
  if (!nonce) return null;
  const algorithm = params.algorithm ?? 'MD5';
  const base = algorithm.toUpperCase().replace(/-SESS$/, '');
  const hashName = base === 'MD5' ? 'md5' : base === 'SHA-256' ? 'sha256' : null;
  if (!hashName) return null;
  const h = (text: string) => createHash(hashName).update(text).digest('hex');
  const qops = (params.qop ?? '').split(',').map((q) => q.trim());
  const qop = qops.includes('auth') ? 'auth' : null;
  if (params.qop && !qop) return null;
  const nc = '00000001';
  const uri = url.pathname + url.search;
  let ha1 = h(`${username}:${realm}:${password}`);
  if (/-sess$/i.test(algorithm)) ha1 = h(`${ha1}:${nonce}:${cnonce}`);
  const ha2 = h(`GET:${uri}`);
  const response = qop ? h(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : h(`${ha1}:${nonce}:${ha2}`);
  const quote = (v: string) => `"${v.replace(/(["\\])/g, '\\$1')}"`;
  const parts = [`username=${quote(username)}`, `realm=${quote(realm)}`, `nonce=${quote(nonce)}`, `uri=${quote(uri)}`, `algorithm=${algorithm}`, `response=${quote(response)}`];
  if (qop) parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce=${quote(cnonce)}`);
  if (opaque !== undefined) parts.push(`opaque=${quote(opaque)}`);
  return `Digest ${parts.join(', ')}`;
}

// ---- Following the site's camera state ----

// The preset a shot recalls on this camera: ptz.json's presets, else the site's numbering
export const presetFor = (config: Pick<PtzConfig, 'presets'> | null | undefined, shot: CameraShot): number =>
  config?.presets?.[shot] ?? SHOT_PRESETS[shot];

const RETRY_MS = 10_000;

// Moves the camera to the shot the site's camera state says: at once when a button is pressed, then at each of Auto's
// turns, from the server's clock (serverOffsetMs: server time minus this Mac's, from the stream's heartbeats)
export class PtzController {
  private readonly camera: PtzCamera | null;
  private readonly log: Logger;
  private readonly serverOffsetMs: () => number | null;
  private state: CameraState | null = null;
  // The shot the camera last confirmed; null after a test command moved it elsewhere, or a failure
  private shown: CameraShot | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  private status: CameraAgentStatus;

  constructor(camera: PtzCamera | null, log: Logger, serverOffsetMs: () => number | null) {
    this.camera = camera;
    this.log = log;
    this.serverOffsetMs = serverOffsetMs;
    this.status = {
      configured: !!camera,
      protocol: camera?.config.protocol ?? null,
      reachable: null,
      shot: null,
      preset: null,
      lastCommandAtUtc: null,
      lastError: null,
      latencyMs: null,
    };
  }

  private serverNow(): number {
    return Date.now() + (this.serverOffsetMs() ?? 0);
  }

  // The state from a snapshot (connecting, reconnecting): the camera moves only when the shot differs from what it shows
  applyState(state: CameraState): void {
    this.state = state;
    this.sync(false);
  }

  // A button pressed on the site: the shot is sent again even when it's the one showing (the camera may have been moved)
  onChanged(state: CameraState): void {
    this.state = state;
    this.sync(true);
  }

  // The Admin page's camera test
  onCommand(command: CameraCommand, expiresAtMs: number): void {
    if (this.serverNow() > expiresAtMs) {
      this.log('info', 'Camera test command skipped: it expired before it arrived', { command });
      return;
    }
    if (command.action !== 'store') this.shown = null;
    void this.send(command, null);
  }

  report(): CameraAgentStatus {
    return { ...this.status };
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
  }

  private sync(force: boolean): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.stopped || !this.state) return;
    const now = this.serverNow();
    const shot = shotAt(this.state, now);
    if (force || shot !== this.shown) {
      void this.send({ action: 'recall', preset: presetFor(this.camera?.config, shot) }, shot).then((ok) => {
        if (!ok && !this.stopped && !this.timer) this.timer = setTimeout(() => this.sync(false), RETRY_MS);
      });
    }
    const next = nextSwitchAt(this.state, now);
    if (next !== null) this.timer = setTimeout(() => this.sync(false), Math.max(50, next - now + 50));
  }

  private async send(command: CameraCommand, shot: CameraShot | null): Promise<boolean> {
    if (!this.camera) {
      if (!this.status.lastError) this.log('warn', `No PTZ camera set up: add ${PTZ_CONFIG_FILE} (docs/lighting/PTZ_CAMERA.md)`);
      this.status.lastError = 'No camera set up on the Mac (ptz.json)';
      return false;
    }
    this.status.lastCommandAtUtc = new Date().toISOString();
    try {
      const latencyMs = await this.camera.send(command);
      this.status = { ...this.status, reachable: true, lastError: null, latencyMs };
      if (command.action === 'recall') this.status.preset = command.preset;
      if (shot) {
        this.shown = shot;
        this.status.shot = shot;
      } else if (command.action !== 'store') this.status.shot = null;
      this.log('info', `Camera ${command.action}${'preset' in command ? ` preset ${command.preset}` : ''}${shot ? ` (${shot})` : ''}`, { latencyMs });
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (shot) this.shown = null;
      this.status = { ...this.status, reachable: false, lastError: message.slice(0, 200) };
      this.log('warn', `Camera ${command.action} failed`, { error: message });
      return false;
    }
  }
}
