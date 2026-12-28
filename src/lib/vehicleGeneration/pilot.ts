import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { query, withClient } from '../db';
import { ensureStudio } from '../carEnhancement/schema';
import { carModelStore } from '../carModels/carModelStorage';
import { CarModelError, createCarModel, deleteCarModel, updateCarModelSharing } from '../carModels/carModelStore';
import { carPathForName } from '../carModels/carPathByName';
import { checkGlb } from '../carModels/glb';
import { BodyTooLargeError, readBodyLimited } from '../requestBody';
import { downloadMeshy, MeshyError, pollMeshy, recoverMeshyReference, submitMeshy } from './meshy';
import { CREDITS_PER_MODEL, GENERATION_CARS, IDLE_STATES, RETIRED_GENERATIONS, generationCar, generationLabel, isIdle, progressStage, type CarProgress, type GenerationCar } from './cars';

const table = 'racingcoach."VehicleGenerationPilot"';
const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const budget = () => Number(process.env.MESHY_PILOT_CREDIT_LIMIT || 0);
export class PilotError extends Error {}

const JOB_COLUMNS = `car_key AS "carKey", state, progress, credits, message, model_id AS "modelId", task_id AS "taskId",
  prepare_status AS "prepareStatus", prepare_error AS "prepareError", prepared_model_id AS "preparedModelId",
  shared_car_ids AS "sharedCarIds", car_keys AS "carKeys"`;
type Job = { carKey: string; state: string; progress: number; credits: number | null; message: string; modelId: number | null; taskId: string | null;
  prepareStatus: string | null; prepareError: string | null; preparedModelId: number | null; sharedCarIds: number[]; carKeys: string[] | null };
const IDLE = IDLE_STATES.map(s => `'${s}'`).join(',');

// Credits every generation has reserved: what Meshy charged, else a model's price for one not finished or declined
async function reservedCredits() {
  const [row] = await query<{ total: number }>(`SELECT COALESCE(sum(COALESCE(credits, $1)), 0)::int AS total FROM ${table}
    WHERE state NOT IN (${IDLE}, 'Existing approved model')`, [CREDITS_PER_MODEL]);
  return row.total;
}

// A retired generation is cleared once: its row (and so the credits it reserved) and the models it made, active or not,
// with their files. Its car then has no generated model until its template is generated
async function clearRetiredGenerations() {
  const rows = await query<{ ids: (number | null)[] }>(`DELETE FROM ${table} WHERE car_key = ANY($1::text[])
    RETURNING ARRAY[model_id, prepared_model_id] AS ids`, [RETIRED_GENERATIONS]);
  for (const id of new Set(rows.flatMap(r => r.ids).filter((n): n is number => !!n))) {
    await deleteCarModel(id).catch(e => { if (!(e instanceof CarModelError)) throw e; });
  }
}

// Every car offered, with its generation, its own versions and whether an enhancement is published on its active one
export async function pilotState() {
  await ensureStudio();
  await clearRetiredGenerations();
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
  // A template's own model is the newest version its generation made, never its GT3 car's other versions
  const templateModelIds = jobs.filter(j => generationCar(j.carKey)?.template).map(j => j.preparedModelId ?? j.modelId).filter((id): id is number => !!id);
  const templateModels = await query<{ id: number; version: number; active: boolean; status: string; file_name: string; enhanced: boolean }>(
    `SELECT m.id, m.version, m.active, m.status, m.file_name,
       m.active AND EXISTS (SELECT 1 FROM racingcoach."CarEnhancementPublications" p WHERE p.model_id = m.id) AS enhanced
     FROM racingcoach."CarModelAssets" m WHERE m.id = ANY($1::int[])`, [templateModelIds]);
  // Every car, and whether the active model it uses (its own or one shared with it) has a published enhancement
  const allCars = await query<{ id: number; name: string; enhanced: boolean }>(
    `SELECT c.id, c.car_name AS name,
       EXISTS (SELECT 1 FROM racingcoach."CarModelAssets" m JOIN racingcoach."CarEnhancementPublications" p ON p.model_id = m.id
         WHERE m.active AND (m.car_id = c.id OR c.id = ANY(m.shared_car_ids))) AS enhanced
     FROM racingcoach."Cars" c ORDER BY lower(c.car_name)`);
  const reserved = await reservedCredits();
  const cars = GENERATION_CARS.map(car => {
    const job = jobs.find(j => j.carKey === car.carKey) ?? null;
    const rows = models.filter(m => m.car_name === car.carName);
    const model = rows.length === 1 ? rows[0] : null;
    let progress: CarProgress & { ownModel: { id: number; version: number; active: boolean; status: string } | null; job: Job | null };
    if (car.template) {
      const own = templateModels.find(m => m.id === (job?.preparedModelId ?? job?.modelId)) ?? null;
      progress = { job, ownModel: own && { id: own.id, version: own.version, active: own.active, status: own.status },
        sharedFrom: own?.active ? null : model?.shared_from ?? null, enhanced: !!own?.enhanced };
    } else {
      progress = { job, ownModel: model?.own ?? null, sharedFrom: model?.shared_from ?? null, enhanced: !!model?.enhanced };
    }
    return { ...car, label: generationLabel(car), carId: model?.car_id ?? null, assigned: job?.sharedCarIds ?? [], ...progress, stage: progressStage(progress) };
  });
  const configuration = !process.env.MESHY_API_KEY?.trim() ? 'Configure MESHY_API_KEY'
    : !carModelStore() ? 'Configure car model storage'
    : !(budget() >= CREDITS_PER_MODEL && Number.isSafeInteger(budget())) ? `Set MESHY_PILOT_CREDIT_LIMIT to at least ${CREDITS_PER_MODEL}` : '';
  return { cars, allCars, configuration, credits: { reserved, limit: budget() } };
}

function carFor(carKey: unknown): GenerationCar {
  const car = generationCar(carKey);
  if (!car) throw new PilotError('Choose one of the listed cars');
  return car;
}

// The car paths a template answers to: its GT3 car's, then each assigned car's known iRacing path (a car with none
// is still shared, as the Admin page's Also used by does, but drivers find a model only by car path)
function templateKeys(car: GenerationCar, names: string[]) {
  const keys = [car.holderKey!, ...names.map(n => carPathForName(n)).filter((k): k is string => !!k)];
  return [...new Set(keys)].slice(0, 64);
}

// The cars a template is shared with, saved on its generation and, once it has a model, on its newest version
// (updateCarModelSharing: an active one takes over those cars' active models at once)
export async function assignTemplate(userId: number, carKey: unknown, raw: unknown) {
  const car = carFor(carKey);
  if (!car.template) throw new PilotError('Only a template is shared with other cars');
  await ensureStudio();
  const ids = Array.isArray(raw) ? [...new Set(raw.filter((n): n is number => Number.isSafeInteger(n) && n > 0))] : null;
  if (!ids || ids.length > 64) throw new PilotError('Pick at most 64 cars');
  const [holder] = await query<{ id: number }>('SELECT id FROM racingcoach."Cars" WHERE car_name=$1', [car.carName]);
  if (!holder) throw new PilotError(`No Car Data record named ${car.carName}`);
  const cars = await query<{ id: number; name: string }>('SELECT id, car_name AS name FROM racingcoach."Cars" WHERE id = ANY($1::int[]) AND id<>$2',
    [ids, holder.id]);
  const sharedCarIds = cars.map(c => c.id);
  const carKeys = templateKeys(car, cars.map(c => c.name));
  const [job] = await query<{ model: number | null }>(`INSERT INTO ${table}(car_key,car_id,requested_by,reference_sha,state,shared_car_ids,car_keys)
    VALUES($1,$2,$3,'','Not generated',$4,$5) ON CONFLICT (car_key) DO UPDATE SET shared_car_ids=excluded.shared_car_ids, car_keys=excluded.car_keys
    RETURNING COALESCE(prepared_model_id, model_id) AS model`, [car.carKey, holder.id, userId, sharedCarIds, carKeys]);
  if (job.model) await updateCarModelSharing(job.model, { sharedCarIds, carKeys }, userId);
}

// Generate a car's model with Meshy. A car that already has its own active model (e.g. one that didn't enhance well)
// is generated only when the Admin asks for a new one (replace); a template always gets its own new model
export async function generatePilot(userId: number, carKey: unknown, replace = false) {
  const car = carFor(carKey);
  const { configuration } = await pilotState();
  if (configuration) throw new PilotError(configuration);
  const [job] = await query<Job>(`SELECT ${JOB_COLUMNS} FROM ${table} WHERE car_key=$1`, [car.carKey]);
  if (job && !isIdle(job.state)) return;
  const rows = await query<{id: number}>('SELECT id FROM racingcoach."Cars" WHERE car_name=$1', [car.carName]);
  if (rows.length !== 1) throw new PilotError(`Expected one exact ${car.carName} car record`);
  const carId = rows[0].id;
  if ((await reservedCredits()) + CREDITS_PER_MODEL > budget()) {
    throw new PilotError(`MESHY_PILOT_CREDIT_LIMIT (${budget()}) is used up: raise it by ${CREDITS_PER_MODEL} for another model`);
  }
  const ref = await readFile(path.join(process.cwd(), 'public', car.photo));
  // A car with its own active model is never generated again. A model shared by several cars (e.g. a touring car
  // template) doesn't count, even for the car that holds it
  const [existing] = car.template || replace ? [] : await query<{id: number}>(`SELECT id FROM racingcoach."CarModelAssets"
    WHERE active AND status='approved' AND car_id=$1 AND cardinality(shared_car_ids)=0 LIMIT 1`, [carId]);
  // The budget is checked again under the lock that serializes reservations, so two cars can't both take the last 30
  const reserved = await withClient(async client => {
    await client.query('BEGIN');
    try {
      await client.query('SELECT pg_advisory_xact_lock(55184212)');
      const { rows: [{ total }] } = await client.query(`SELECT COALESCE(sum(COALESCE(credits, $1)), 0)::int AS total FROM ${table}
        WHERE state NOT IN (${IDLE}, 'Existing approved model') AND car_key<>$2`, [CREDITS_PER_MODEL, car.carKey]);
      if (!existing && total + CREDITS_PER_MODEL > budget()) {
        await client.query('ROLLBACK');
        return false;
      }
      const result = await client.query(`INSERT INTO ${table}(car_key,car_id,requested_by,reference_sha,state,model_id)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (car_key) DO UPDATE SET
          car_id=excluded.car_id, state=excluded.state, requested_by=excluded.requested_by, model_id=excluded.model_id,
          reference_sha=excluded.reference_sha, message='', task_id=NULL, raw_key=NULL, progress=0, credits=NULL
        WHERE "VehicleGenerationPilot".state IN (${IDLE}) AND "VehicleGenerationPilot".next_poll<=now()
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
  shared_car_ids: number[]; car_keys: string[] | null;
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
    carId: job.car_id, sharedCarIds: car.template ? job.shared_car_ids : [],
    carKeys: car.template ? job.car_keys ?? [car.holderKey!] : [car.carKey], fileName: generationLabel(car) + '.glb',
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
