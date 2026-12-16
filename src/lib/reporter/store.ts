import { query } from '@/lib/db';
import { AI_MODELS } from '@/lib/aiModelList';
import { ensureUserSchema } from '@/lib/users';
import { isAdmin } from '@/lib/roles';
import { parseReporterSettings, reporterFor, type ReporterSettings } from './settings';
import { isVocabCategory, SEED_VERSION, seedReporterVocabulary, type ReporterPhrase } from './vocabulary';

// The Trackside & Pit Lane Reporter's storage: its settings ("SiteSettings" key broadcast_reporter) and its vocabulary
// library (racingcoach."ReporterVocabulary", no personal data: NON_PERSONAL_TABLES in personalDataInventory.ts).
// Created on first use, additive only, not part of ensureUserSchema, so a problem here never stops the rest of the site.
// The live broadcast reads 30-second (settings) and 5-minute (vocabulary) caches, and the defaults or the seed when the
// database fails, so commentary never waits on or fails with it.

const SETTINGS_KEY = 'broadcast_reporter';
const SEED_KEY = 'reporter_vocabulary_seed';
const SETTINGS_CACHE_MS = 30_000;
const VOCAB_CACHE_MS = 5 * 60_000;

export const REPORTER_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS racingcoach."ReporterVocabulary" (
     id TEXT PRIMARY KEY,
     category TEXT NOT NULL,
     phrase TEXT NOT NULL,
     enabled BOOLEAN NOT NULL DEFAULT true,
     source TEXT NOT NULL DEFAULT 'seed',
     usage_count BIGINT NOT NULL DEFAULT 0,
     last_used_at TIMESTAMPTZ,
     created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
   )`,
  `CREATE INDEX IF NOT EXISTS reporter_vocabulary_category ON racingcoach."ReporterVocabulary" (category) WHERE enabled`,
];

type Row = { id: string; category: string; phrase: string; enabled: boolean; source: string; usage_count: string; last_used_at: Date | null };

const store = globalThis as unknown as {
  reporterStore?: {
    ready: Promise<void> | null;
    settings: { at: number; value: ReporterSettings } | null;
    vocab: { at: number; entries: ReporterPhrase[] } | null;
    // When each phrase was last offered, across every broadcast (the phrase cooldown), and offers not yet counted
    offered: Map<string, number>;
    usage: Map<string, number>;
    flushedAt: number;
  };
};
const s = (store.reporterStore ??= { ready: null, settings: null, vocab: null, offered: new Map(), usage: new Map(), flushedAt: Date.now() });

const fromRow = (r: Row): ReporterPhrase => ({
  id: r.id,
  category: isVocabCategory(r.category) ? r.category : 'transition',
  phrase: r.phrase,
  enabled: r.enabled,
  source: (['seed', 'admin', 'import', 'generated'] as const).find((x) => x === r.source) ?? 'admin',
  usageCount: Number(r.usage_count),
  lastUsedAt: r.last_used_at ? r.last_used_at.toISOString() : null,
});

export function ensureReporterSchema(): Promise<void> {
  s.ready ??= (async () => {
    await ensureUserSchema();
    for (const sql of REPORTER_SCHEMA) await query(sql);
    const rows = await query<{ value: string }>('SELECT value FROM racingcoach."SiteSettings" WHERE key = $1', [SEED_KEY]);
    if (Number(rows[0]?.value ?? 0) < SEED_VERSION) {
      // seed rows only: an Admin's phrases, and seed phrases an Admin turned off, are kept as they are
      const seed = seedReporterVocabulary();
      await query(
        `INSERT INTO racingcoach."ReporterVocabulary" (id, category, phrase, enabled, source)
         SELECT id, category, phrase, enabled, source FROM jsonb_to_recordset($1::jsonb) AS x(id TEXT, category TEXT, phrase TEXT, enabled BOOLEAN, source TEXT)
         ON CONFLICT (id) DO UPDATE SET category = EXCLUDED.category, phrase = EXCLUDED.phrase, updated_at = now()
         WHERE "ReporterVocabulary".source = 'seed'`,
        [JSON.stringify(seed)]
      );
      await query(
        `INSERT INTO racingcoach."SiteSettings" (key, value) VALUES ($1, $2)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
        [SEED_KEY, String(SEED_VERSION)]
      );
    }
  })().catch((error) => {
    s.ready = null;
    throw error;
  });
  return s.ready;
}

// ---- Settings ----

export async function getReporterSettings(): Promise<ReporterSettings> {
  const now = Date.now();
  if (s.settings && now - s.settings.at < SETTINGS_CACHE_MS) return s.settings.value;
  try {
    await ensureUserSchema();
    const rows = await query<{ value: string }>('SELECT value FROM racingcoach."SiteSettings" WHERE key = $1', [SETTINGS_KEY]);
    s.settings = { at: now, value: parseReporterSettings(rows[0] ? JSON.parse(rows[0].value) : {}, AI_MODELS) };
  } catch (error) {
    console.error('Trackside Reporter settings unavailable, using the defaults:', error);
    s.settings = { at: now, value: s.settings?.value ?? parseReporterSettings({}, AI_MODELS) };
  }
  return s.settings.value;
}

export async function setReporterSettings(raw: unknown, userId: number): Promise<ReporterSettings> {
  const value = parseReporterSettings(raw, AI_MODELS);
  await ensureUserSchema();
  await query(
    `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by) VALUES ($1, $2, $3)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now(), updated_by = EXCLUDED.updated_by`,
    [SETTINGS_KEY, JSON.stringify(value), userId]
  );
  s.settings = { at: Date.now(), value };
  return value;
}

// The reporter's name for a listener the Admin's rollout gives it to, else null (the Live Racing page and the TV show its
// checkbox only then)
export async function reporterNameFor(user: { role: string }): Promise<string | null> {
  const settings = await getReporterSettings();
  return reporterFor(settings.rollout, isAdmin(user.role)) ? settings.displayName : null;
}

// ---- Vocabulary ----

export async function loadReporterVocabulary(): Promise<ReporterPhrase[]> {
  const now = Date.now();
  if (s.vocab && now - s.vocab.at < VOCAB_CACHE_MS) return s.vocab.entries;
  try {
    await ensureReporterSchema();
    const rows = await query<Row>('SELECT * FROM racingcoach."ReporterVocabulary"');
    s.vocab = { at: now, entries: rows.map(fromRow) };
  } catch (error) {
    console.error('Trackside Reporter vocabulary unavailable, using the seed:', error);
    s.vocab = { at: now - VOCAB_CACHE_MS + 30_000, entries: s.vocab?.entries ?? seedReporterVocabulary() };
  }
  return s.vocab.entries;
}

// When each phrase was last offered, for the phrase cooldown
export const recentOffers = () => s.offered;

// Counts phrases offered to the reporter; written to the database at most once a minute
export function recordOffers(ids: string[], at = Date.now()): void {
  for (const id of ids) {
    s.offered.set(id, at);
    s.usage.set(id, (s.usage.get(id) ?? 0) + 1);
  }
  for (const [id, when] of s.offered) if (at - when > 6 * 60 * 60_000) s.offered.delete(id);
  if (at - s.flushedAt >= 60_000 && s.usage.size > 0) void flushOffers();
}

async function flushOffers(): Promise<void> {
  const batch = [...s.usage.entries()];
  s.usage.clear();
  s.flushedAt = Date.now();
  try {
    await ensureReporterSchema();
    await query(
      `UPDATE racingcoach."ReporterVocabulary" v SET usage_count = v.usage_count + u.n, last_used_at = now()
         FROM unnest($1::text[], $2::int[]) AS u(id, n) WHERE v.id = u.id`,
      [batch.map(([id]) => id), batch.map(([, n]) => n)]
    );
  } catch (error) {
    console.error('Failed to record Trackside Reporter vocabulary usage:', error);
  }
}

const invalidate = () => {
  s.vocab = null;
};

export async function searchReporterVocabulary(f: { search?: string; category?: string; enabled?: boolean }): Promise<ReporterPhrase[]> {
  await ensureReporterSchema();
  const rows = await query<Row>(
    `SELECT * FROM racingcoach."ReporterVocabulary"
      WHERE ($1::text IS NULL OR phrase ILIKE '%' || $1 || '%')
        AND ($2::text IS NULL OR category = $2)
        AND ($3::boolean IS NULL OR enabled = $3)
      ORDER BY category, phrase LIMIT 1000`,
    [f.search?.trim() || null, f.category || null, f.enabled ?? null]
  );
  return rows.map(fromRow);
}

export const MAX_PHRASE = 200;

// A phrase from the Admin page or an import, checked
export function validatePhrase(raw: unknown): { category: ReporterPhrase['category']; phrase: string; enabled: boolean } | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const phrase = typeof r.phrase === 'string' ? r.phrase.trim().replace(/\s+/g, ' ') : '';
  if (!phrase || phrase.length > MAX_PHRASE || !isVocabCategory(r.category)) return null;
  return { category: r.category, phrase, enabled: typeof r.enabled === 'boolean' ? r.enabled : true };
}

const newId = (category: string, phrase: string) =>
  `${category}.${phrase.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'phrase'}-${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;

// Adds phrases (an Admin's, an import or the AI's), skipping any the library already has in that category
export async function addPhrases(list: { category: ReporterPhrase['category']; phrase: string; enabled: boolean }[], source: ReporterPhrase['source']): Promise<number> {
  await ensureReporterSchema();
  let added = 0;
  for (const p of list) {
    const rows = await query<{ id: string }>(
      `INSERT INTO racingcoach."ReporterVocabulary" (id, category, phrase, enabled, source)
       SELECT $1, $2, $3, $4, $5
        WHERE NOT EXISTS (SELECT 1 FROM racingcoach."ReporterVocabulary" WHERE category = $2 AND lower(phrase) = lower($3))
       RETURNING id`,
      [newId(p.category, p.phrase), p.category, p.phrase, p.enabled, source]
    );
    added += rows.length;
  }
  invalidate();
  return added;
}

export async function updatePhrase(id: string, patch: { category?: ReporterPhrase['category']; phrase?: string; enabled?: boolean }): Promise<boolean> {
  await ensureReporterSchema();
  const rows = await query<{ id: string }>(
    `UPDATE racingcoach."ReporterVocabulary"
        SET category = COALESCE($2, category), phrase = COALESCE($3, phrase), enabled = COALESCE($4, enabled),
            source = CASE WHEN $2::text IS NULL AND $3::text IS NULL THEN source ELSE 'admin' END, updated_at = now()
      WHERE id = $1 RETURNING id`,
    [id, patch.category ?? null, patch.phrase ?? null, patch.enabled ?? null]
  );
  invalidate();
  return rows.length > 0;
}

export async function deletePhrase(id: string): Promise<boolean> {
  await ensureReporterSchema();
  const rows = await query<{ id: string }>('DELETE FROM racingcoach."ReporterVocabulary" WHERE id = $1 RETURNING id', [id]);
  invalidate();
  return rows.length > 0;
}
