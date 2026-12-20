import type { PoolClient } from 'pg';
import { query, transaction } from '../db.ts';
import { catalogCircuits, circuitForTrackKey, VIRTUAL_CIRCUITS } from './registry';
import { ensureCatalog, listCatalog, listUnbuiltTracks } from './catalog';
import { roadVenueId } from './roadVenue';
import { withPitRoad } from './pitRoad';
import type { VirtualCircuitConfig } from './types';

let ready: Promise<unknown> | undefined;
function ensureStudio() {
  return ready ??= query(`CREATE TABLE IF NOT EXISTS racingcoach."VirtualCircuitVersions" (
    circuit TEXT NOT NULL, revision INTEGER NOT NULL, config JSONB NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('draft','validated','published')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by INTEGER REFERENCES racingcoach."Users"(id) ON DELETE SET NULL,
    PRIMARY KEY (circuit, revision)
  )`).catch(error => { ready = undefined; throw error; });
}

export async function readVersion(circuit: string, published = false, revision?: number) {
  await ensureStudio();
  const [row] = await query<{ config: VirtualCircuitConfig }>(`SELECT config FROM racingcoach."VirtualCircuitVersions"
    WHERE circuit = $1 AND (NOT $2 OR status = 'published') AND ($3::integer IS NULL OR revision = $3)
    ORDER BY revision DESC LIMIT 1`, [circuit, published, revision ?? null]);
  // Layouts saved before pit road and pit lane were told apart have a single pitLane
  return row?.config ? withPitRoad(row.config) : null;
}

// A draft saved after publication leaves the previous publication live.
export async function studioFilters() {
  await ensureStudio();
  await ensureCatalog();
  const [published, tracks, unbuilt, catalog] = await Promise.all([
    query<{ circuit: string }>(`SELECT DISTINCT circuit FROM racingcoach."VirtualCircuitVersions" WHERE status = 'published'`),
    query<{ track_key: string; track_category: string; track_name: string }>(`SELECT track_key, track_category, track_name
      FROM racingcoach."Tracks" WHERE track_key IS NOT NULL AND track_category IS NOT NULL
      AND (track_key = ANY($1::text[]) OR track_category = 'Road Course') ORDER BY track_name`,
      [[...VIRTUAL_CIRCUITS, ...catalogCircuits()].map(c => c.trackKeys[0])]),
    listUnbuiltTracks(),
    listCatalog(),
  ]);
  const claimed = new Set([
    ...VIRTUAL_CIRCUITS.flatMap(c => c.trackKeys.map(k => k.toLowerCase())),
    ...catalog.map(row => row.trackKey.toLowerCase()),
    ...unbuilt.map(row => row.key.toLowerCase()),
  ]);
  return {
    catalog: catalog.map(row => ({ config: row.config, landscape: row.landscape })),
    unbuilt,
    references: tracks.flatMap(row => {
      if (row.track_category !== 'Road Course' || claimed.has(row.track_key.toLowerCase()) || circuitForTrackKey(row.track_key)) return [];
      const id = roadVenueId(row.track_key);
      return id ? [{ id, name: row.track_name, key: row.track_key }] : [];
    }),
    publishedIds: published.map(row => row.circuit),
    categories: Object.fromEntries(tracks.map(row => [row.track_key, row.track_category])),
  };
}

export async function studioHistory(circuit: string) {
  await ensureStudio();
  return query(`SELECT revision, status, created_at, config->>'factorySummary' AS factory FROM racingcoach."VirtualCircuitVersions"
    WHERE circuit = $1 ORDER BY revision DESC LIMIT 100`, [circuit]);
}

export async function appendVersion(config: VirtualCircuitConfig, expected: number, userId: number,
  onSave?: (client: PoolClient, revision: number) => Promise<void>) {
  await ensureStudio();
  return transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`studio:${config.id}`]);
    const { rows } = await client.query(`SELECT max(revision) AS latest FROM racingcoach."VirtualCircuitVersions" WHERE circuit = $1`, [config.id]);
    if ((rows[0].latest ?? 0) !== expected) return null;
    const saved = { ...config, version: expected + 1 };
    await client.query(`INSERT INTO racingcoach."VirtualCircuitVersions" (circuit, revision, config, status, created_by)
      VALUES ($1, $2, $3, $4, $5)`, [config.id, saved.version, saved, saved.status, userId]);
    await onSave?.(client, saved.version);
    return saved;
  });
}
