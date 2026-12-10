import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { homeDir, readJson, writePrivate } from './platform.ts';

// Stream Decks on other computers (docs/lighting/STREAM_DECK.md, The plugin): the RacingCoach Lighting plugin on the
// sim PC reaches this agent over the home network (lan port, localApi.ts) with a deck token of its own. A token comes
// from pairing: `racingcoach-lighting deck pair` asks the running agent for a code, which is typed into the plugin's
// settings with this Mac's address within 10 minutes. The code is single use and dies after 5 wrong tries. Only each
// token's SHA-256 is kept (decks.json, 0600); `deck remove` revokes one at once. The Mac's own Stream Deck needs none
// of this: its plugin uses the local token on 127.0.0.1.

export type Deck = { id: string; name: string; tokenHash: string; createdAt: string; lastUsedAt: string | null; lastAddress: string | null };
export type DeckInfo = Omit<Deck, 'tokenHash'>;

// No 0/O or 1/I/L, so a code read off the screen is typed right
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const PAIRING_CODE_MS = 10 * 60_000;
export const PAIRING_ATTEMPTS = 5;
export const MAX_DECKS = 16;
// The last-used time is saved at most this often (every request checks the token)
const TOUCH_SAVE_MS = 60_000;

export const DECK_TOKEN = /^rcdk_[A-Za-z0-9_-]{43}$/;

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
// Constant time for equal lengths (a token's hash, a code of the right length)
const sameHex = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const publicInfo = (deck: Deck): DeckInfo => ({ id: deck.id, name: deck.name, createdAt: deck.createdAt, lastUsedAt: deck.lastUsedAt, lastAddress: deck.lastAddress });
const normalizeCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');
const cleanName = (name: unknown) =>
  (typeof name === 'string' ? name : '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 60) || 'Stream Deck';

export type PairResult = { ok: true; token: string; deck: DeckInfo } | { ok: false; reason: 'noCode' | 'expired' | 'wrong' | 'full' };

export class DeckStore {
  private decks: Deck[];
  private pairing: { code: string; expiresAt: number; attempts: number } | null = null;
  private readonly path: string | null;
  private lastSave = 0;

  // path null: kept in memory only (tests)
  constructor(path: string | null = join(homeDir(), 'decks.json')) {
    this.path = path;
    const saved = path ? readJson<{ decks?: Deck[] }>(path) : null;
    this.decks = Array.isArray(saved?.decks) ? saved.decks.filter((d) => d && typeof d.id === 'string' && /^[0-9a-f]{64}$/.test(d.tokenHash)) : [];
  }

  private save() {
    this.lastSave = Date.now();
    if (this.path) writePrivate(this.path, JSON.stringify({ decks: this.decks }, null, 2));
  }

  list(): DeckInfo[] {
    return this.decks.map(publicInfo);
  }

  has(id: string): boolean {
    return this.decks.some((d) => d.id === id);
  }

  get count(): number {
    return this.decks.length;
  }

  pairingOpen(now = Date.now()): boolean {
    return this.pairing !== null && now <= this.pairing.expiresAt;
  }

  // A new code replaces any earlier one
  startPairing(now = Date.now()): { code: string; expiresAt: string } {
    const raw = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join('');
    this.pairing = { code: raw, expiresAt: now + PAIRING_CODE_MS, attempts: 0 };
    return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt: new Date(this.pairing.expiresAt).toISOString() };
  }

  pair(code: unknown, name: unknown, address: string | null, now = Date.now()): PairResult {
    const pairing = this.pairing;
    if (!pairing) return { ok: false, reason: 'noCode' };
    if (now > pairing.expiresAt) {
      this.pairing = null;
      return { ok: false, reason: 'expired' };
    }
    const given = normalizeCode(typeof code === 'string' ? code : '');
    if (!sameHex(given, pairing.code)) {
      pairing.attempts += 1;
      if (pairing.attempts >= PAIRING_ATTEMPTS) this.pairing = null;
      return { ok: false, reason: 'wrong' };
    }
    this.pairing = null;
    if (this.decks.length >= MAX_DECKS) return { ok: false, reason: 'full' };
    const token = `rcdk_${randomBytes(32).toString('base64url')}`;
    const deck: Deck = {
      id: randomBytes(4).toString('hex'),
      name: cleanName(name),
      tokenHash: sha256(token),
      createdAt: new Date(now).toISOString(),
      lastUsedAt: null,
      lastAddress: address,
    };
    this.decks.push(deck);
    this.save();
    return { ok: true, token, deck: publicInfo(deck) };
  }

  // The deck a token belongs to, or null; records when and from where it was last used
  verify(token: string, address: string | null, now = Date.now()): DeckInfo | null {
    if (!DECK_TOKEN.test(token)) return null;
    const hash = sha256(token);
    const deck = this.decks.find((d) => sameHex(d.tokenHash, hash));
    if (!deck) return null;
    deck.lastUsedAt = new Date(now).toISOString();
    deck.lastAddress = address;
    if (now - this.lastSave > TOUCH_SAVE_MS) this.save();
    return publicInfo(deck);
  }

  remove(id: string): boolean {
    const before = this.decks.length;
    this.decks = this.decks.filter((d) => d.id !== id);
    if (this.decks.length === before) return false;
    this.save();
    return true;
  }
}
