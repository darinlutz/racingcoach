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
import { CREDITS_PER_MODEL, GENERATION_CARS, generationCar, progressStage, type GenerationCar } from './cars';

const table = 'racingcoach."VehicleGenerationPilot"';
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const budget = () => Number(process.env.MESHY_PILOT_CREDIT_LIMIT || 0);
export class PilotError extends Error {}

const JOB_COLUMNS = `car_key AS "carKey", state, progress, credits, message, model_id AS "modelId", task_id AS "taskId",
  prepare_status AS "prepareStatus", prepare_error AS "prepareError", prepared_model_id AS "preparedModelId"`;
type Job = { carKey: string; state: string; progress: number; credits: number | null; message: string; modelId: number | null; taskId: string | null;
  prepareStatus: string | null; prepareError: string | null; preparedModelId: number | null };

// Credits every generation has reserved: what Meshy charged, else a model's price for one not finished or declined
async function reservedCredits() {
  const [row] = await query<{ total: number }>(`SELECT COALESCE(sum(COALESCE(credits, $1)), 0)::int AS total FROM ${table}
    WHERE state NOT IN ('Submission declined', 'Existing approved model')`, [CREDITS_PER_MODEL]);
  return row.total;
}

// Every car offered, with its generation, its own versions and whether an enhancement is published on its active one
export async function pilotState() {
  await ensureStudio();
  const jobs = await query<Job>(`SELECT ${JOB_COLUMNS} FROM ${table}`);
  const names = GENERATION_CARS.map(c => c.carName);
  const models = await query<{ car_name: string; car_id: number; own: { id: number; version: number; active: boolean; status: string } | null;
    shared_from: string | null; enhanced: boolean }>(
    `SELECT c.car_name, c.id AS car_id,
       (SELECT json_build_object('id', m.id, 'version', m.version, 'active', m.active, 'status', m.status) FROM racingcoach."CarModelAssets" m
         WHERE m.car_id = c.id AND cardinality(m.shared_car_ids) = 0 ORDER BY m.active DESC, m.version DESC LIMIT 1) AS own,
       (SELECT m.file_name FROM racingcoach."CarModelAssets" m
         WHERE m.active AND (c.id = ANY(m.shared_car_ids) OR (m.car_id = c.id AND cardinality(m.shared_car_ids) > 0)) LIMIT 1) AS shared_from,
       EXISTS (SELECT 1 FROM racingcoach."CarModelAssets" m JOIN racingcoach."CarEnhancementPublications" p ON p.model_id = m.id
         WHERE m.car_id = c.id AND m.active AND cardinality(m.shared_car_ids) = 0) AS enhanced
     FROM racingcoach."Cars" c WHERE c.car_name = ANY($1::text[])`, [names]);
  const reserved = await reservedCredits();
  const cars = GENERATION_CARS.map(car => {
    const job = jobs.find(j => j.carKey === car.carKey) ?? null;
    const rows = models.filter(m => m.car_name === car.carName);
    const model = rows.length === 1 ? rows[0] : null;
    const progress = { job, ownModel: model?.own ?? null, sharedFrom: model?.shared_from ?? null, enhanced: !!model?.enhanced };
    return { ...car, carId: model?.car_id ?? null, ...progress, stage: progressStage(progress) };
  });
  const configuration = !process.env.MESHY_API_KEY?.trim() ? 'Configure MESHY_API_KEY'
    : !carModelStore() ? 'Configure car model storage'
    : !(budget() >= CREDITS_PER_MODEL && Number.isSafeInteger(budget())) ? `Set MESHY_PILOT_CREDIT_LIMIT to at least ${CREDITS_PER_MODEL}` : '';
  return { cars, configuration, credits: { reserved, limit: budget() } };
}

function carFor(carKey: unknown): GenerationCar {
  const car = generationCar(carKey);
  if (!car) throw new PilotError('Choose one of the listed cars');
  return car;
}

export async function generatePilot(userId: number, carKey: unknown) {
  const car = carFor(carKey);
  const { configuration } = await pilotState();
  if (configuration) throw new PilotError(configuration);
  const [job] = await query<Job>(`SELECT ${JOB_COLUMNS} FROM ${table} WHERE car_key=$1`, [car.carKey]);
  if (job && job.state !== 'Submission declined') return;
  const rows = await query<{id: number}>('SELECT id FROM racingcoach."Cars" WHERE car_name=$1', [car.carName]);
  if (rows.length !== 1) throw new PilotError(`Expected one exact ${car.carName} car record`);
  const carId = rows[0].id;
  if ((await reservedCredits()) + CREDITS_PER_MODEL > budget()) {
    throw new PilotError(`MESHY_PILOT_CREDIT_LIMIT (${budget()}) is used up: raise it by ${CREDITS_PER_MODEL} for another model`);
  }
  const ref = await readFile(path.join(process.cwd(), 'public', car.photo));
  // A car with its own active model is never generated again. A model shared by several cars (e.g. a touring car
  // template) doesn't count, even for the car that holds it
  const [existing] = await query<{id: number}>(`SELECT id FROM racingcoach."CarModelAssets"
    WHERE active AND status='approved' AND car_id=$1 AND cardinality(shared_car_ids)=0 LIMIT 1`, [carId]);
  // The budget is checked again under the lock that serializes reservations, so two cars can't both take the last 30
  const reserved = await withClient(async client => {
    await client.query('BEGIN');
    try {
      await client.query('SELECT pg_advisory_xact_lock(55184212)');
      const { rows: [{ total }] } = await client.query(`SELECT COALESCE(sum(COALESCE(credits, $1)), 0)::int AS total FROM ${table}
        WHERE state NOT IN ('Submission declined', 'Existing approved model') AND car_key<>$2`, [CREDITS_PER_MODEL, car.carKey]);
      if (!existing && total + CREDITS_PER_MODEL > budget()) {
        await client.query('ROLLBACK');
        return false;
      }
      const result = await client.query(`INSERT INTO ${table}(car_key,car_id,requested_by,reference_sha,state,model_id)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (car_key) DO UPDATE SET
          car_id=excluded.car_id, state=excluded.state, requested_by=excluded.requested_by, model_id=excluded.model_id,
          reference_sha=excluded.reference_sha, message='', task_id=NULL, raw_key=NULL, progress=0, credits=NULL
        WHERE "VehicleGenerationPilot".state='Submission declined' AND "VehicleGenerationPilot".next_poll<=now()
        RETURNING car_key`,
        [car.carKey,carId,userId,hash(ref),existing ? 'Existing approved model' : 'Submitting',existing?.id ?? null]);
      await client.query('COMMIT');
      return result.rowCount === 1;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  });
  if (!reserved || existing) return;
  try {
    const id = await submitMeshy(ref);
    await query(`UPDATE ${table} SET task_id=$1,state='Processing',next_poll=now()+interval '10 seconds' WHERE car_key=$2 AND task_id IS NULL`, [id, car.carKey]);
  } catch (error) {
    // An interrupted create can have been charged. Never automatically repeat it.
    const declined = error instanceof MeshyError && [400, 401, 402, 403, 422, 429].includes(error.status);
    const delay = error instanceof MeshyError && error.status === 429 ? error.retrySeconds : 0;
    await query(`UPDATE ${table} SET state=$1, message=$2, next_poll=now()+$3*interval '1 second'
      WHERE car_key=$4 AND task_id IS NULL`, [
      declined ? 'Submission declined' : 'Check submission',
      error instanceof MeshyError ? error.message : 'Check the Meshy task list before retrying.',
      delay, car.carKey,
    ]);
  }
}

export async function recoverPilot(carKey: unknown, taskId: string) {
  const car = carFor(carKey);
  await ensureStudio();
  const [row] = await query<{ reference_sha: string }>(`SELECT reference_sha FROM ${table}
    WHERE car_key=$1 AND state IN ('Check submission','Submitting') AND task_id IS NULL`, [car.carKey]);
  if (!row) throw new PilotError('No interrupted submission to recover');
  const ref = await recoverMeshyReference(taskId);
  if (hash(ref) !== row.reference_sha) throw new PilotError(`Task reference does not match the ${car.carName} photograph`);
  await query(`UPDATE ${table} SET task_id=$1,state='Processing',message='',next_poll=now()
    WHERE car_key=$2 AND task_id IS NULL`, [taskId, car.carKey]);
}

interface PilotRow {
  car_key: string; car_id: number; requested_by: number | null; task_id: string; raw_key: string | null;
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
      next_poll=now()+$5*interval '1 second' WHERE car_key=$6`, [result.progress,result.consumed_credits ?? null,
      terminal ? result.status : 'Processing',result.task_error?.code ?? '',retrySeconds,job.car_key]);
    if (result.status !== 'SUCCEEDED') return;
    const link = result.output?.model_urls?.glb;
    if (!link) throw new Error('Missing GLB');
    bytes = await downloadMeshy(link);
    const key = 'vehicle-generation/' + job.car_key + '/' + job.task_id + '/' + hash(bytes) + '.glb';
    await store.put(key, bytes);
    await query(`UPDATE ${table} SET raw_key=$1 WHERE car_key=$2`, [key, job.car_key]);
  }
  const checked = checkGlb(bytes);
  if (!checked.ok || !job.requested_by) {
    await query(`UPDATE ${table} SET state='Needs review',message=$1 WHERE car_key=$2`,
      [checked.ok ? 'Requesting administrator no longer exists' : checked.problems.map(p=>p.code).join(', '), job.car_key]);
    return;
  }
  const [existing] = await query<{ id: number }>('SELECT id FROM racingcoach."CarModelAssets" WHERE car_id=$1 AND sha256=$2', [job.car_id,hash(bytes)]);
  const car = carFor(job.car_key);
  const model = existing ?? await createCarModel({
    carId: job.car_id, sharedCarIds: [], carKeys: [car.carKey], fileName: car.carName + '.glb',
    bytes, info: checked.info, source: 'Meshy task ' + job.task_id, license: '', attribution: '',
    notes: 'Reference: ' + car.photo + '. Verify identity and dimensions before approval; the Mac prepares it automatically.',
  }, job.requested_by);
  // The Mac's car-enhancement worker prepares it next (prepareQueue.ts)
  await query(`UPDATE ${table} SET state='Ready to inspect',model_id=$1,message='',prepare_status='pending',prepare_attempts=0,prepare_swap=false,
    prepare_error=NULL,prepared_model_id=NULL WHERE car_key=$2`, [model.id, job.car_key]);
}

export async function tickPilot() {
  await ensureStudio();
  await withClient(async client => {
    const { rows: [lock] } = await client.query('SELECT pg_try_advisory_lock(55184211) AS acquired');
    if (!lock.acquired) return;
    try {
      const jobs = await query<PilotRow>(`SELECT * FROM ${table} WHERE state='Processing' AND next_poll<=now() ORDER BY next_poll`);
      for (const job of jobs) try {
        await processJob(job);
      } catch (error) {
        if (error instanceof BodyTooLargeError || (error instanceof MeshyError && [404,410].includes(error.status))) {
          await query(`UPDATE ${table} SET state='Needs review',message=$1 WHERE car_key=$2`, [error.message, job.car_key]);
          continue;
        }
        await query(`UPDATE ${table} SET message=$1,next_poll=now()+$2*interval '1 second' WHERE car_key=$3`,
          [error instanceof MeshyError ? error.message : 'Could not read or archive the provider result. Retrying.',
            error instanceof MeshyError ? Math.max(60,error.retrySeconds) : 60, job.car_key]);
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
