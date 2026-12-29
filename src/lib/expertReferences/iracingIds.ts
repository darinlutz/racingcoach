import { query } from '../db';
import { iracingId, type IdMapping } from './iracingIdRules';

// iRacing's numeric car and track IDs (iracingIdRules.ts): racingcoach."IRacingIds", one row per kind and ID, with the
// car's folder or the layout's track key collectors saw beside it in iRacing's session info (DriverInfo.Drivers[].CarID
// and CarPath, WeekendInfo.TrackID and TrackName), and the Car Data car or Track Data track an Admin picked for it when
// importing an expert lap. No user is kept: the IDs are iRacing's, the same for everyone (NON_PERSONAL_TABLES).
// Created on first use.

let schema: Promise<void> | null = null;

function ensureSchema(): Promise<void> {
  schema ??= query(`CREATE TABLE IF NOT EXISTS racingcoach."IRacingIds" (
      kind TEXT NOT NULL CHECK (kind IN ('car', 'track')),
      iracing_id INTEGER NOT NULL CHECK (iracing_id > 0),
      native_key TEXT,
      site_id INTEGER,
      native_seen_at TIMESTAMPTZ,
      site_set_at TIMESTAMPTZ,
      PRIMARY KEY (kind, iracing_id)
    )`)
    .then(() => undefined)
    .catch((error) => {
      schema = null;
      throw error;
    });
  return schema;
}

const cleanKey = (value: unknown) => (typeof value === 'string' && value.trim() && value.trim().length <= 200 ? value.trim().toLowerCase() : null);

// What a collector saw in iRacing's session info: each car's ID and folder, and the layout's ID and track key. Kept
// in memory per server so an unchanged session isn't written again
const remembered = new Map<string, string>();

export async function recordNativeIds(entries: { kind: 'car' | 'track'; id: unknown; key: unknown }[]): Promise<void> {
  // One entry per kind and ID: a field has a row per driver, so cars of one model repeat its ID, and Postgres refuses
  // an INSERT ... ON CONFLICT DO UPDATE that meets the same row twice
  const byId = new Map<string, { kind: 'car' | 'track'; id: number; key: string }>();
  for (const e of entries) {
    const id = iracingId(e.id);
    const key = cleanKey(e.key);
    if (id !== null && key !== null) byId.set(`${e.kind}:${id}`, { kind: e.kind, id, key });
  }
  const fresh = [...byId].filter(([at, e]) => remembered.get(at) !== e.key).map(([, e]) => e);
  if (!fresh.length) return;
  await ensureSchema();
  await query(
    `INSERT INTO racingcoach."IRacingIds" (kind, iracing_id, native_key, native_seen_at)
     SELECT * , now() FROM unnest($1::text[], $2::int[], $3::text[])
     ON CONFLICT (kind, iracing_id) DO UPDATE SET native_key = EXCLUDED.native_key, native_seen_at = now()`,
    [fresh.map((e) => e.kind), fresh.map((e) => e.id), fresh.map((e) => e.key)]
  );
  if (remembered.size > 5000) remembered.clear();
  for (const e of fresh) remembered.set(`${e.kind}:${e.id}`, e.key);
}

// The Car Data car or Track Data track an Admin picked for an iRacing ID, which later imports then start from
export async function recordSiteId(kind: 'car' | 'track', id: unknown, siteId: number): Promise<void> {
  const valid = iracingId(id);
  if (valid === null || !Number.isInteger(siteId) || siteId <= 0) return;
  await ensureSchema();
  await query(
    `INSERT INTO racingcoach."IRacingIds" (kind, iracing_id, site_id, site_set_at) VALUES ($1, $2, $3, now())
     ON CONFLICT (kind, iracing_id) DO UPDATE SET site_id = EXCLUDED.site_id, site_set_at = now()`,
    [kind, valid, siteId]
  );
}

export async function readIdMappings(): Promise<IdMapping[]> {
  await ensureSchema();
  const rows = await query<{ kind: 'car' | 'track'; iracing_id: number; native_key: string | null; site_id: number | null }>(
    'SELECT kind, iracing_id, native_key, site_id FROM racingcoach."IRacingIds"'
  );
  return rows.map((r) => ({ kind: r.kind, iracingId: r.iracing_id, nativeKey: r.native_key, siteId: r.site_id }));
}
