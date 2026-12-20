// Layouts built once from Track Studio's Build Track: a starting VirtualCircuitConfig and its landscape source.
// Built-in VIRTUAL_CIRCUITS stay in code. Catalog rows are not published until Track Studio publishes a revision.

import { query } from '../db.ts';
import { circuitIdFromKey, type UnbuiltStudioTrack } from './circuitId.ts';
import { coveringLandscape } from './landscapeBox.ts';
import { landscapes, registerLandscape, type LandscapeSource } from './landscape.ts';
import { installCatalog, VIRTUAL_CIRCUITS } from './registry.ts';
import { withPitRoad } from './pitRoad.ts';
import type { VirtualCircuitConfig } from './types.ts';

export type { UnbuiltStudioTrack };

export type CatalogRow = {
  circuit: string;
  trackKey: string;
  name: string;
  config: VirtualCircuitConfig;
  landscape: LandscapeSource;
  landscapeSharedFrom: string | null;
};

let schema: Promise<void> | undefined;
export function ensureCatalog() {
  return schema ??= query(`CREATE TABLE IF NOT EXISTS racingcoach."VirtualCircuitCatalog" (
    circuit TEXT PRIMARY KEY,
    track_key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    config JSONB NOT NULL,
    landscape JSONB NOT NULL,
    landscape_shared_from TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL
  )`).then(async () => {
    await hydrateCatalog();
  }).catch(error => { schema = undefined; throw error; });
}

export async function listCatalog(): Promise<CatalogRow[]> {
  await ensureCatalog();
  const rows = await query<{
    circuit: string; track_key: string; name: string; config: VirtualCircuitConfig;
    landscape: LandscapeSource; landscape_shared_from: string | null;
  }>(`SELECT circuit, track_key, name, config, landscape, landscape_shared_from FROM racingcoach."VirtualCircuitCatalog" ORDER BY name`);
  return rows.map(row => ({
    circuit: row.circuit,
    trackKey: row.track_key,
    name: row.name,
    config: withPitRoad(row.config),
    landscape: row.landscape,
    landscapeSharedFrom: row.landscape_shared_from,
  }));
}

export async function catalogByCircuit(id: string): Promise<CatalogRow | null> {
  await ensureCatalog();
  const [row] = await query<{
    circuit: string; track_key: string; name: string; config: VirtualCircuitConfig;
    landscape: LandscapeSource; landscape_shared_from: string | null;
  }>(`SELECT circuit, track_key, name, config, landscape, landscape_shared_from FROM racingcoach."VirtualCircuitCatalog" WHERE circuit = $1`, [id]);
  return row ? {
    circuit: row.circuit, trackKey: row.track_key, name: row.name, config: withPitRoad(row.config),
    landscape: row.landscape, landscapeSharedFrom: row.landscape_shared_from,
  } : null;
}

export async function catalogByTrackKey(key: string): Promise<CatalogRow | null> {
  await ensureCatalog();
  const [row] = await query<{
    circuit: string; track_key: string; name: string; config: VirtualCircuitConfig;
    landscape: LandscapeSource; landscape_shared_from: string | null;
  }>(`SELECT circuit, track_key, name, config, landscape, landscape_shared_from FROM racingcoach."VirtualCircuitCatalog" WHERE lower(track_key) = lower($1)`, [key]);
  return row ? {
    circuit: row.circuit, trackKey: row.track_key, name: row.name, config: withPitRoad(row.config),
    landscape: row.landscape, landscapeSharedFrom: row.landscape_shared_from,
  } : null;
}

export async function saveCatalog(row: CatalogRow, userId: number) {
  await ensureCatalog();
  await query(
    `INSERT INTO racingcoach."VirtualCircuitCatalog"
      (circuit, track_key, name, config, landscape, landscape_shared_from, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (circuit) DO NOTHING`,
    [row.circuit, row.trackKey, row.name, row.config, row.landscape, row.landscapeSharedFrom, userId],
  );
  registerCatalogCircuit(row);
}

function registerCatalogCircuit(row: CatalogRow) {
  registerLandscape(row.circuit, row.landscape);
  installCatalog([row.config]);
}

export async function hydrateCatalog() {
  const rows = await query<{
    circuit: string; config: VirtualCircuitConfig; landscape: LandscapeSource;
  }>(`SELECT circuit, config, landscape FROM racingcoach."VirtualCircuitCatalog"`);
  installCatalog(rows.map(row => withPitRoad(row.config)), true);
  for (const row of rows) registerLandscape(row.circuit, row.landscape);
}

// Track Data layouts with an approved racing line (Track Map Manager verified) that are not yet a Virtual Circuit
export async function listUnbuiltTracks(): Promise<UnbuiltStudioTrack[]> {
  await ensureCatalog();
  const keys = VIRTUAL_CIRCUITS.flatMap(c => c.trackKeys);
  const rows = await query<{ track_key: string; track_name: string; track_category: string | null }>(
    `SELECT t.track_key, t.track_name, t.track_category
     FROM racingcoach."Tracks" t
     WHERE t.track_key IS NOT NULL
       AND t.track_outline IS NOT NULL
       AND t.track_outline->>'kind' = 'latlon'
       AND jsonb_typeof(t.track_outline->'points') = 'array'
       AND jsonb_array_length(t.track_outline->'points') >= 10
       AND jsonb_typeof(t.track_outline->'alts') = 'array'
       AND jsonb_array_length(t.track_outline->'alts') = jsonb_array_length(t.track_outline->'points')
       AND NOT (lower(t.track_key) = ANY($1::text[]))
       AND NOT EXISTS (
         SELECT 1 FROM racingcoach."VirtualCircuitCatalog" c WHERE lower(c.track_key) = lower(t.track_key)
       )
       AND (
         EXISTS (
           SELECT 1 FROM racingcoach."TrackMapConfigurations" m
           WHERE m.track_id = t.id AND m.is_verified AND m.disabled_at IS NULL
         )
         OR EXISTS (
           SELECT 1 FROM racingcoach."TrackCameraConfigurations" cam WHERE cam.track_id = t.id
         )
       )
     ORDER BY lower(t.track_name)`,
    [keys.map(k => k.toLowerCase())],
  );
  return rows.map(row => ({
    id: circuitIdFromKey(row.track_key),
    name: row.track_name,
    key: row.track_key,
    category: row.track_category ?? 'Road Course',
  }));
}

export function sharedLandscapeFor(points: [number, number][]) {
  return coveringLandscape(points, landscapes);
}
