// Signed requests between the website and a local AI server (docs/local-ai.md): the Mac's heartbeats to the website,
// and the website's inference and health calls to the Mac's gateway (local-ai/gateway.ts, which imports this file, so
// it has no imports but node:crypto). HMAC-SHA256 with the shared secret (LOCAL_AI_SHARED_SECRET on both sides) over
// the purpose, method, path, timestamp, a random nonce and the body's SHA-256. A request is refused when its
// timestamp is more than MAX_SKEW_MS from the receiver's clock, or its nonce was seen within twice that, so a
// captured request can't be replayed. The purpose keeps a heartbeat's signature from being reused as an inference
// call's, and the other way round.
//
// Other Clarivex applications (the Clarivex website's AI Management, docs/local-ai.md's Other applications) reach the
// same gateway as named clients: each has its own secret (LOCAL_AI_CLIENTS on the Mac), names itself in x-rc-client,
// and its client ID is part of what's signed, so one client's secret can't sign as another, nor as RacingCoach.
// RacingCoach's own requests carry no client and are signed exactly as before.

import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const SIGNATURE_HEADERS = {
  timestamp: 'x-rc-timestamp',
  nonce: 'x-rc-nonce',
  signature: 'x-rc-signature',
  client: 'x-rc-client',
} as const;

// A named client's ID: lowercase letters, digits and dashes
export const CLIENT_ID_PATTERN = /^[a-z][a-z0-9-]{1,30}$/;

// lab: the AI Lab page's calls to the gateway's /lab/* routes (docs/AI_LAB_SETUP.md), kept apart so a production
// inference signature can never be replayed as a model download or deletion, nor the other way round.
// agent: the Mac agent worker's job APIs (docs/agent-platform/ARCHITECTURE.md), kept apart from heartbeats and inference.
export type SignaturePurpose = 'heartbeat' | 'inference' | 'lab' | 'agent';

export const MAX_SKEW_MS = 60_000;
export const MIN_SECRET_LENGTH = 32;

export type SignedParts = { method: string; path: string; body: string };

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

function canonical(purpose: SignaturePurpose, parts: SignedParts, timestamp: string, nonce: string, client: string | null = null): string {
  const lines = ['racingcoach-local-ai-v1', purpose, parts.method.toUpperCase(), parts.path, timestamp, nonce, sha256(parts.body)];
  // A method is never "client:...", so a client's canonical text can't equal one without a client
  if (client !== null) lines.splice(2, 0, `client:${client}`);
  return lines.join('\n');
}

export function secretUsable(secret: string | undefined): secret is string {
  return typeof secret === 'string' && secret.length >= MIN_SECRET_LENGTH;
}

// The headers that sign a request
export function signRequest(
  secret: string,
  purpose: SignaturePurpose,
  parts: SignedParts,
  now: number = Date.now(),
  nonce: string = randomBytes(16).toString('hex'),
  client: string | null = null
): Record<string, string> {
  const timestamp = String(now);
  const signature = createHmac('sha256', secret).update(canonical(purpose, parts, timestamp, nonce, client)).digest('hex');
  return {
    [SIGNATURE_HEADERS.timestamp]: timestamp,
    [SIGNATURE_HEADERS.nonce]: nonce,
    [SIGNATURE_HEADERS.signature]: signature,
    ...(client !== null ? { [SIGNATURE_HEADERS.client]: client } : {}),
  };
}

// The x-rc-client a request names, or null for RacingCoach's own (no header)
export function clientOf(headers: Headers | Record<string, string | string[] | undefined>): string | null {
  return header(headers, SIGNATURE_HEADERS.client);
}

// Nonces seen recently, so each signed request is accepted once
export class NonceCache {
  #seen = new Map<string, number>();
  #maxEntries: number;

  constructor(maxEntries = 50_000) {
    this.#maxEntries = maxEntries;
  }

  // true when the nonce is new (and now remembered), false when it was seen
  remember(nonce: string, now: number): boolean {
    this.prune(now);
    if (this.#seen.has(nonce)) return false;
    if (this.#seen.size >= this.#maxEntries) {
      // Full: forget the oldest, which are past their window anyway once the cache is this busy
      const oldest = this.#seen.keys().next().value;
      if (oldest !== undefined) this.#seen.delete(oldest);
    }
    this.#seen.set(nonce, now);
    return true;
  }

  prune(now: number) {
    for (const [nonce, at] of this.#seen) {
      if (now - at <= 2 * MAX_SKEW_MS) break;
      this.#seen.delete(nonce);
    }
  }
}

export type VerifyResult = { ok: true } | { ok: false; reason: 'missing' | 'malformed' | 'stale' | 'badSignature' | 'replayed' };

const header = (headers: Headers | Record<string, string | string[] | undefined>, name: string): string | null => {
  if (headers instanceof Headers) return headers.get(name);
  const value = headers[name];
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
};

// Checks a request's signature. The nonce is only remembered once the signature is good, so nobody can use up
// nonces with forged requests.
export function verifyRequest(
  secret: string,
  purpose: SignaturePurpose,
  parts: SignedParts,
  headers: Headers | Record<string, string | string[] | undefined>,
  nonces: NonceCache,
  now: number = Date.now(),
  client: string | null = null
): VerifyResult {
  const timestamp = header(headers, SIGNATURE_HEADERS.timestamp);
  const nonce = header(headers, SIGNATURE_HEADERS.nonce);
  const signature = header(headers, SIGNATURE_HEADERS.signature);
  if (!timestamp || !nonce || !signature) return { ok: false, reason: 'missing' };
  if (!/^\d{10,16}$/.test(timestamp) || !/^[0-9a-f]{16,64}$/.test(nonce) || !/^[0-9a-f]{64}$/.test(signature)) {
    return { ok: false, reason: 'malformed' };
  }
  if (Math.abs(now - Number(timestamp)) > MAX_SKEW_MS) return { ok: false, reason: 'stale' };
  const expected = createHmac('sha256', secret).update(canonical(purpose, parts, timestamp, nonce, client)).digest();
  const given = Buffer.from(signature, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'badSignature' };
  if (!nonces.remember(nonce, now)) return { ok: false, reason: 'replayed' };
  return { ok: true };
}
