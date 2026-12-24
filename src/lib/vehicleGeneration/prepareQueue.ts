// The automatic cleanup of each generated car model (docs/vehicle-asset-studio.md, Automatic preparation): when a
// Meshy model arrives (pilot.ts) its row is marked pending; the Mac's car-enhancement worker claims it over the signed
// worker API (carEnhancement/worker.ts' prepare actions), downloads the model, runs blender/prepare_generated.py
// (scale from Car Data, orientation, separate wheels, materials) and sends the result back, which is saved here as the
// car's next version, Uploaded, with the normalization and wheel anchors the cleanup measured: ready for the agents.
import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { query, transaction } from '../db';
import { createCarModel } from '../carModels/carModelStore';
import { checkGlb } from '../carModels/glb';
import { parseNormalization, parseWheelAnchors } from '../carModels/modelRules';
import { readChecked } from '../carEnhancement/storage';
import { requireStudio } from '../carEnhancement/rules';
import { generationCar, generationLabel } from './cars';

const table = 'racingcoach."VehicleGenerationPilot"';
const INCH = 0.0254;
// A worker that stops pulsing loses the claim after this long; after three claims the model needs an Admin
const LEASE = "now()+interval '15 minutes'";
export const PREPARE_ATTEMPTS = 3;

const leaseSchema = z.object({ carKey: z.string().min(1).max(100), token: z.string().length(64) });
const reportSchema = z.object({
  normalization: z.unknown(),
  anchors: z.unknown(),
  scale: z.record(z.string(), z.unknown()).optional(),
  warnings: z.array(z.string().max(500)).max(50).default([]),
}).passthrough();

// The next model waiting for its cleanup, claimed by this worker, with what sets its scale
export async function claimPrepare(workerId: string) {
  return transaction(async (c) => {
    await c.query(`UPDATE ${table} SET prepare_status='failed', prepare_token=NULL,
        prepare_error='The Mac worker stopped ${PREPARE_ATTEMPTS} times while preparing this model'
      WHERE prepare_status='processing' AND prepare_expires<now() AND prepare_attempts>=$1`, [PREPARE_ATTEMPTS]);
    const { rows: [row] } = await c.query<{ car_key: string; model_id: number; sha256: string; wheelbase_in: number | null; length_in: number | null; prepare_swap: boolean }>(
      `SELECT g.car_key, g.model_id, m.sha256, g.prepare_swap, c.wheelbase_in, c.length_in FROM ${table} g
         JOIN racingcoach."CarModelAssets" m ON m.id = g.model_id JOIN racingcoach."Cars" c ON c.id = g.car_id
       WHERE g.prepare_status='pending' OR (g.prepare_status='processing' AND g.prepare_expires<now())
       ORDER BY g.created_at LIMIT 1 FOR UPDATE OF g SKIP LOCKED`);
    if (!row) return { prepare: null };
    const token = randomBytes(32).toString('hex');
    await c.query(`UPDATE ${table} SET prepare_status='processing', prepare_token=$2, prepare_worker=$3, prepare_expires=${LEASE},
        prepare_attempts=prepare_attempts+1, prepare_error=NULL WHERE car_key=$1`, [row.car_key, token, workerId]);
    const scale = row.wheelbase_in ? { wheelbase: row.wheelbase_in * INCH } : row.length_in ? { length: row.length_in * INCH } : {};
    return { prepare: { carKey: row.car_key, token, modelId: row.model_id, sha256: row.sha256, scale, swapFront: row.prepare_swap } };
  });
}

async function leased(raw: unknown, workerId: string) {
  const { carKey, token } = leaseSchema.parse(raw);
  const [row] = await query<{ car_key: string; car_id: number; requested_by: number | null; model_id: number; storage_key: string;
    sha256: string; car_keys: string[]; shared_car_ids: number[]; source: string; notes: string; version: number }>(
    `SELECT g.car_key, g.car_id, g.requested_by, g.model_id, m.storage_key, m.sha256, m.car_keys, m.shared_car_ids, m.source, m.notes, m.version
       FROM ${table} g JOIN racingcoach."CarModelAssets" m ON m.id = g.model_id
     WHERE g.car_key=$1 AND g.prepare_token=$2 AND g.prepare_worker=$3 AND g.prepare_status='processing' AND g.prepare_expires>now()`,
    [carKey, token, workerId]);
  requireStudio(row, 'Invalid preparation lease');
  return row;
}

// The generated model's bytes, checked against its version's checksum
export async function prepareSource(raw: unknown, workerId: string) {
  const row = await leased(raw, workerId);
  await query(`UPDATE ${table} SET prepare_expires=${LEASE} WHERE car_key=$1`, [row.car_key]);
  return { data: (await readChecked(row.storage_key, row.sha256)).toString('base64') };
}

// The prepared GLB and the cleanup's report: saved as the car's next version, Uploaded
export async function finishPrepare(raw: unknown, workerId: string) {
  const row = await leased(raw, workerId);
  const { data, report } = z.object({ data: z.string().min(1), report: reportSchema }).parse(raw);
  const bytes = Buffer.from(data, 'base64');
  const checked = checkGlb(bytes);
  const normalization = parseNormalization(report.normalization);
  const wheelAnchors = parseWheelAnchors(report.anchors);
  const problem = !checked.ok ? 'The prepared model failed the 3D Car Models check: ' + checked.problems.map((p) => p.code).join(', ')
    : !normalization ? 'The cleanup reported no usable normalization'
    : !wheelAnchors ? 'The cleanup reported no usable wheel anchors'
    : !row.requested_by ? 'The requesting administrator no longer exists' : '';
  if (problem || !checked.ok) {
    await query(`UPDATE ${table} SET prepare_status='failed', prepare_token=NULL, prepare_error=$2 WHERE car_key=$1`, [row.car_key, problem]);
    return { ok: false, error: problem };
  }
  const car = generationCar(row.car_key);
  const [existing] = await query<{ id: number }>('SELECT id FROM racingcoach."CarModelAssets" WHERE car_id=$1 AND sha256=$2',
    [row.car_id, createHash('sha256').update(bytes).digest('hex')]);
  const note = `Prepared automatically on the Mac from version ${row.version} (blender/prepare_generated.py): ${JSON.stringify(report.scale ?? {})}.`
    + (report.warnings.length ? ` Warnings: ${report.warnings.join('; ')}` : '');
  const model = existing ?? await createCarModel({
    carId: row.car_id, sharedCarIds: row.shared_car_ids, carKeys: row.car_keys, fileName: `${car ? generationLabel(car) : row.car_key}-prepared.glb`,
    bytes, info: checked.info, source: row.source, license: '', attribution: '',
    notes: `${note}\n\n${row.notes}`.slice(0, 4000), normalization: normalization!, wheelAnchors: wheelAnchors!,
  }, row.requested_by!);
  await query(`UPDATE ${table} SET prepare_status='done', prepare_token=NULL, prepared_model_id=$2, prepare_error=NULL
    WHERE car_key=$1`, [row.car_key, model.id]);
  return { ok: true, modelId: model.id };
}

export async function failPrepare(raw: unknown, workerId: string) {
  const row = await leased(raw, workerId);
  const { message } = z.object({ message: z.string().max(2000) }).parse(raw);
  await query(`UPDATE ${table} SET prepare_status='failed', prepare_token=NULL, prepare_error=$2 WHERE car_key=$1`, [row.car_key, message]);
  return { ok: true };
}

// An Admin asks for the cleanup again (after a failure, or for a model generated before it was automatic). With swap,
// the prepared car came out backwards: prepare it again turned the other way round, saved as the next version
export async function requeuePrepare(carKey: string, swap = false) {
  const rows = await query(`UPDATE ${table} SET prepare_status='pending', prepare_attempts=0, prepare_error=NULL, prepare_token=NULL,
      prepare_swap = prepare_swap <> $2
    WHERE car_key=$1 AND model_id IS NOT NULL AND COALESCE(prepare_status, '') <> 'processing'
      AND (NOT $2 OR prepare_status='done') RETURNING car_key`, [carKey, swap]);
  requireStudio(rows.length, swap ? 'Only a prepared model can be swapped, and not while the Mac is preparing it'
    : 'This car has no generated model to prepare');
}
