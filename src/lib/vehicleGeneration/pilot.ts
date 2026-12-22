import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { query, withClient } from '../db';
import { ensureStudio } from '../carEnhancement/schema';
import { carModelStore } from '../carModels/carModelStorage';
import { createCarModel } from '../carModels/carModelStore';
import { checkGlb } from '../carModels/glb';
import { BodyTooLargeError, readBodyLimited } from '../requestBody';
import { downloadMeshy, MeshyError, pollMeshy, recoverMeshyReference, submitMeshy } from './meshy';

const table = 'racingcoach."VehicleGenerationPilot"';
const car = 'Lamborghini Temerario GT3';
const photo = 'assets/carPics/lamborghini-temerario-gt3.jpg';
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const budget = () => Number(process.env.MESHY_PILOT_CREDIT_LIMIT || 0);
export class PilotError extends Error {}

export async function pilotState() {
  await ensureStudio();
  const [job] = await query(`SELECT state, progress, credits, message, model_id AS "modelId", task_id AS "taskId" FROM ${table}`);
  const configuration = !process.env.MESHY_API_KEY?.trim() ? 'Configure MESHY_API_KEY'
    : !carModelStore() ? 'Configure car model storage'
    : !(budget() >= 30 && Number.isSafeInteger(budget())) ? 'Set MESHY_PILOT_CREDIT_LIMIT to at least 30' : '';
  return { job: job ?? null, configuration };
}

export async function generatePilot(userId: number) {
  const { job, configuration } = await pilotState();
  if (job && job.state !== 'Submission declined') return;
  if (configuration) throw new PilotError(configuration);
  const rows = await query<{id: number}>('SELECT id FROM racingcoach."Cars" WHERE car_name=$1', [car]);
  if (rows.length !== 1) throw new PilotError('Expected one exact Temerario GT3 car record');
  const carId = rows[0].id;
  const ref = await readFile(path.join(process.cwd(), 'public', photo));
  const [existing] = await query<{id: number}>(`SELECT id FROM racingcoach."CarModelAssets"
    WHERE active AND status='approved' AND (car_id=$1 OR $1=ANY(shared_car_ids)) LIMIT 1`, [carId]);
  const reserved = await query(`INSERT INTO ${table}(car_id,requested_by,reference_sha,state,model_id)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT (singleton) DO UPDATE SET
      state=excluded.state, requested_by=excluded.requested_by, model_id=excluded.model_id, reference_sha=excluded.reference_sha, message=''
    WHERE "VehicleGenerationPilot".state='Submission declined' AND "VehicleGenerationPilot".next_poll<=now()
    RETURNING singleton`,
    [carId,userId,hash(ref),existing ? 'Existing approved model' : 'Submitting',existing?.id ?? null]);
  if (!reserved.length || existing) return;
  try {
    const id = await submitMeshy(ref);
    await query(`UPDATE ${table} SET task_id=$1,state='Processing',next_poll=now()+interval '10 seconds' WHERE task_id IS NULL`, [id]);
  } catch (error) {
    // An interrupted create can have been charged. Never automatically repeat it.
    const declined = error instanceof MeshyError && [400, 401, 402, 403, 422, 429].includes(error.status);
    const delay = error instanceof MeshyError && error.status === 429 ? error.retrySeconds : 0;
    await query(`UPDATE ${table} SET state=$1, message=$2, next_poll=now()+$3*interval '1 second'
      WHERE task_id IS NULL`, [
      declined ? 'Submission declined' : 'Check submission',
      error instanceof MeshyError ? error.message : 'Check the Meshy task list before retrying.',
      delay,
    ]);
  }
}

export async function recoverPilot(taskId: string) {
  await ensureStudio();
  const [row] = await query<{ reference_sha: string }>(`SELECT reference_sha FROM ${table}
    WHERE state IN ('Check submission','Submitting') AND task_id IS NULL`);
  if (!row) throw new PilotError('No interrupted submission to recover');
  const ref = await recoverMeshyReference(taskId);
  if (hash(ref) !== row.reference_sha) throw new PilotError('Task reference does not match the Temerario photograph');
  await query(`UPDATE ${table} SET task_id=$1,state='Processing',message='',next_poll=now()
    WHERE task_id IS NULL`, [taskId]);
}

interface PilotRow {
  car_id: number; requested_by: number | null; task_id: string; raw_key: string | null;
}

async function processJob(job: PilotRow) {
  const store = carModelStore();
  if (!store) throw new Error('Storage unavailable');
  let bytes: Buffer;
  if (job.raw_key) {
    const object = await store.stream(job.raw_key);
    bytes = await readBodyLimited(new Response(object.body), 128 * 1024 * 1024);
  } else {
    const { result, retrySeconds } = await pollMeshy(job.task_id);
    const terminal = result.status === 'FAILED' || result.status === 'CANCELED';
    await query(`UPDATE ${table} SET progress=$1,credits=$2,state=$3,message=$4,
      next_poll=now()+$5*interval '1 second'`, [result.progress,result.consumed_credits ?? null,
      terminal ? result.status : 'Processing',result.task_error?.code ?? '',retrySeconds]);
    if (result.status !== 'SUCCEEDED') return;
    const link = result.output?.model_urls?.glb;
    if (!link) throw new Error('Missing GLB');
    bytes = await downloadMeshy(link);
    const key = 'vehicle-generation/temerario-gt3/' + job.task_id + '/' + hash(bytes) + '.glb';
    await store.put(key, bytes);
    await query(`UPDATE ${table} SET raw_key=$1`, [key]);
  }
  const checked = checkGlb(bytes);
  if (!checked.ok || !job.requested_by) {
    await query(`UPDATE ${table} SET state='Needs review',message=$1`,
      [checked.ok ? 'Requesting administrator no longer exists' : checked.problems.map(p=>p.code).join(', ')]);
    return;
  }
  const [existing] = await query<{ id: number }>('SELECT id FROM racingcoach."CarModelAssets" WHERE car_id=$1 AND sha256=$2', [job.car_id,hash(bytes)]);
  const model = existing ?? await createCarModel({
    carId: job.car_id, sharedCarIds: [], carKeys: ['lamborghinitemerariogt3'], fileName: 'Lamborghini Temerario GT3.glb',
    bytes, info: checked.info, source: 'Meshy task ' + job.task_id, license: '', attribution: '',
    notes: 'Reference: ' + photo + '. Verify identity, dimensions and license before approval.',
  }, job.requested_by);
  await query(`UPDATE ${table} SET state='Ready to inspect',model_id=$1,message=''`, [model.id]);
}

export async function tickPilot() {
  await ensureStudio();
  await withClient(async client => {
    const { rows: [lock] } = await client.query('SELECT pg_try_advisory_lock(55184211) AS acquired');
    if (!lock.acquired) return;
    try {
      const [job] = await query<PilotRow>(`SELECT * FROM ${table} WHERE state='Processing' AND next_poll<=now()`);
      if (!job) return;
      try {
        await processJob(job);
      } catch (error) {
        if (error instanceof BodyTooLargeError || (error instanceof MeshyError && [404,410].includes(error.status))) {
          await query(`UPDATE ${table} SET state='Needs review',message=$1`, [error.message]);
          return;
        }
        await query(`UPDATE ${table} SET message=$1,next_poll=now()+$2*interval '1 second'`,
          [error instanceof MeshyError ? error.message : 'Could not read or archive the provider result. Retrying.',
            error instanceof MeshyError ? Math.max(60,error.retrySeconds) : 60]);
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock(55184211)');
    }
  });
}

export function startPilotPolling() {
  if (!process.env.MESHY_API_KEY?.trim()) return;
  const tick = () => tickPilot().catch(() => console.error('Vehicle generation polling unavailable'));
  void tick();
  setInterval(tick, 10_000).unref();
}
