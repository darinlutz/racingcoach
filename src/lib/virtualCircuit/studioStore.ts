import { query, transaction } from '@/lib/db';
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

export async function studioHistory(circuit: string) {
  await ensureStudio();
  return query(`SELECT revision, status, created_at FROM racingcoach."VirtualCircuitVersions"
    WHERE circuit = $1 ORDER BY revision DESC LIMIT 100`, [circuit]);
}

export async function appendVersion(config: VirtualCircuitConfig, expected: number, userId: number) {
  await ensureStudio();
  return transaction(async client => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`studio:${config.id}`]);
    const { rows } = await client.query(`SELECT max(revision) AS latest FROM racingcoach."VirtualCircuitVersions" WHERE circuit = $1`, [config.id]);
    if ((rows[0].latest ?? 0) !== expected) return null;
    const saved = { ...config, version: expected + 1 };
    await client.query(`INSERT INTO racingcoach."VirtualCircuitVersions" (circuit, revision, config, status, created_by)
      VALUES ($1, $2, $3, $4, $5)`, [config.id, saved.version, saved, saved.status, userId]);
    return saved;
  });
}
