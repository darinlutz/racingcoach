// Circuit Factory's Circuit Publisher: for an improvement loop started with Save Draft, Validate, and Publish, once
// every job of the loop has finished (approved, rejected, failed or canceled), it takes the circuit's latest Track
// Studio draft, the approved steps' saved revision, and does what an Admin's Validate and Publish buttons do
// (src/app/api/admin/track-studio/route.ts): the same layout checks and the same build at every graphics quality,
// then a validated revision and a published one. Nothing is published when a check fails; the loop records why.
// Run from the worker's heartbeat (every few seconds), claimed per loop in one statement so it runs once.

import { query } from '../db';
import { readLiveTrack } from '../trackOutlines';
import { ensureCatalog } from '../virtualCircuit/catalog';
import { circuitById } from '../virtualCircuit/registry';
import { checkStudioBuild, studioConfig } from '../virtualCircuit/studio';
import { appendVersion, readVersion } from '../virtualCircuit/studioStore';
import { roadAtlantaLandscape } from './landscapeDraft';
import { ensureAgentPlatformSchema } from './store';

export const CIRCUIT_PUBLISHER = 'Circuit Publisher';
const UNFINISHED = ['queued', 'claimed', 'running', 'paused', 'awaiting_approval'];

export type PublishOutcome = { status: 'published' | 'skipped' | 'failed'; note: string; revision: number | null };

export async function publishCircuit(circuit: string, userId: number): Promise<PublishOutcome> {
  await ensureCatalog();
  const base = circuitById(circuit);
  if (!base) return { status: 'failed', note: `Unknown circuit ${circuit}.`, revision: null };
  const current = await readVersion(base.id);
  if (!current) return { status: 'skipped', note: 'No step of the loop saved a Track Studio draft, so there is nothing to publish.', revision: null };
  if (current.status === 'published') return { status: 'skipped', note: `Revision ${current.version} is already published.`, revision: current.version };
  const track = await readLiveTrack(base.trackKeys[0]);
  if (track?.outline?.kind !== 'latlon') return { status: 'failed', note: 'An exact track outline is required to validate.', revision: null };
  const landscape = base.id === 'road-atlanta-full' ? await roadAtlantaLandscape().catch(() => null) : null;
  if (base.id === 'road-atlanta-full' && !landscape) return { status: 'failed', note: 'Road Atlanta landscape is unavailable.', revision: null };
  const steps = [`Saved draft r${current.version}`];
  let latest = current;
  if (current.status !== 'validated') {
    const config = studioConfig(base, current);
    if (!config) return { status: 'failed', note: `Draft r${current.version} failed the layout checks (ranges, unique IDs, profile spacing).`, revision: null };
    const problem = checkStudioBuild(config, { ...track.outline, landscape });
    if (problem) return { status: 'failed', note: `Draft r${current.version} failed validation: ${problem}`, revision: null };
    config.status = 'validated';
    const validated = await appendVersion(config, current.version, userId);
    if (!validated) return { status: 'failed', note: 'Track Studio changed while validating. Publish it from Track Studio.', revision: null };
    steps.push(`validated r${validated.version}`);
    latest = validated;
  }
  const publish = studioConfig(base, latest);
  if (!publish) return { status: 'failed', note: `Validated r${latest.version} failed the layout checks.`, revision: null };
  publish.status = 'published';
  const published = await appendVersion(publish, latest.version, userId);
  if (!published) return { status: 'failed', note: 'Track Studio changed while publishing. Publish it from Track Studio.', revision: null };
  steps.push(`published r${published.version} to Live Racing`);
  return { status: 'published', note: `${steps.join(', ')}.`, revision: published.version };
}

// Every loop waiting to be published whose jobs have all finished, each claimed once
export async function publishFinishedLoops(): Promise<void> {
  await ensureAgentPlatformSchema();
  const loops = await query<{ id: string; circuit: string; user_id: number | null }>(
    `UPDATE racingcoach."CircuitImprovementLoops" l SET publish_status = 'running', publish_at = now()
      WHERE l.publish AND l.publish_status IS NULL
        AND NOT EXISTS (SELECT 1 FROM racingcoach."AgentJobs" j WHERE j.payload->>'loopId' = l.id::text AND j.status = ANY($1::text[]))
      RETURNING l.id, l.circuit,
        (SELECT created_by FROM racingcoach."AgentJobs" j WHERE j.payload->>'loopId' = l.id::text AND j.created_by IS NOT NULL ORDER BY j.created_at LIMIT 1) AS user_id`,
    [UNFINISHED]
  );
  for (const loop of loops) {
    let outcome: PublishOutcome;
    try {
      outcome = loop.user_id == null
        ? { status: 'failed', note: 'The Admin who started this loop no longer has an account.', revision: null }
        : await publishCircuit(loop.circuit, loop.user_id);
    } catch (error) {
      outcome = { status: 'failed', note: error instanceof Error ? error.message.slice(0, 500) : 'Publishing failed', revision: null };
    }
    await query(
      `UPDATE racingcoach."CircuitImprovementLoops" SET publish_status = $2, publish_note = $3, published_revision = $4, publish_at = now() WHERE id = $1`,
      [loop.id, outcome.status, outcome.note.slice(0, 1000), outcome.revision]
    );
    console.log(`${CIRCUIT_PUBLISHER}: loop ${loop.id} (${loop.circuit}) ${outcome.status}: ${outcome.note}`);
  }
}
