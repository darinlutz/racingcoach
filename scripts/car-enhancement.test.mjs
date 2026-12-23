// node --experimental-transform-types --no-warnings --test scripts/car-enhancement.test.mjs
// Like car-models-db.test.mjs, use CAR_MODELS_TEST_DATABASE_URL for a disposable local Postgres.
// Run these suites sequentially. Object storage is always in memory.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { register } from 'node:module';
import { after, before, beforeEach, describe, test } from 'node:test';
import pg from 'pg';
import { testCarGlb } from './testCarGlb.mjs';
import { checkGlb } from '../src/lib/carModels/glb.ts';
import { DEFAULT_SETTINGS } from '../src/lib/carEnhancement/contracts.ts';
import { commandSchema, stages, StudioError } from '../src/lib/carEnhancement/rules.ts';

const settings = { ...DEFAULT_SETTINGS, rig: false, lod: false };
test('refinement rebuilds prerequisites once, in pipeline order, and ends with validation', () => {
  assert.deepEqual(stages(['refine', 'vision', 'refine'], DEFAULT_SETTINGS),
    ['inspect', 'geometry', 'rig', 'tires', 'paint', 'glass', 'lights', 'lod', 'render', 'vision', 'refine', 'validate']);
  assert.deepEqual(stages(['validate'], settings), ['inspect', 'geometry', 'tires', 'paint', 'glass', 'lights', 'validate']);
  assert.deepEqual(stages(['paint'], settings), ['inspect', 'paint']);
});

test('rejects unknown agents, unbounded iteration counts and invalid pivot coordinates', () => {
  const run = { action: 'run', modelId: 1, settings, agents: ['validate'] };
  assert.ok(commandSchema.safeParse(run).success);
  for (const change of [{ agents: [] }, { agents: ['unknown'] }, { settings: { ...settings, maxIterations: 6 } },
    { settings: { ...settings, pivots: { LF: [0, 0, 100] } } }]) {
    assert.equal(commandSchema.safeParse({ ...run, ...change }).success, false);
  }
});

const url = process.env.CAR_MODELS_TEST_DATABASE_URL;
const local = url && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname) && !new URL(url).search;
const skip = !url ? 'CAR_MODELS_TEST_DATABASE_URL is not set' : !local ? 'requires a localhost URL without overrides' : false;
const bytes = Buffer.from(testCarGlb());
const artifact = { name: 'ultra.glb', data: bytes.toString('base64') };
const report = { inspection: { rigged: false }, validation: { passed: true, errors: [], warnings: [] } };
let client, storage, memory, models, studio, workerAction, admin, modelId;
const query = async (sql, values) => (await client.query(sql, values)).rows;
const command = (action, revisionId, publication) => studio.command({ action, revisionId, publication }, admin);
const enqueue = (action = 'run') => studio.command({ action, modelId, settings, agents: ['validate'] }, admin);
const state = () => studio.studioState(modelId);
const revision = async id => (await state()).revisions.find(r => r.id === id);
// Apply the driver visibility predicate to the requested revision, including superseded URLs.
const driverFiles = id => query(`SELECT a.name FROM racingcoach."CarEnhancementArtifacts" a
  JOIN racingcoach."CarEnhancements" r ON r.id=a.revision JOIN racingcoach."CarModelAssets" m ON m.id=r.model_id
  WHERE r.id=$1 AND ${studio.liveCondition}`, [id]);
const claim = async workerId => (await workerAction({ workerId, action: 'claim' })).job;
const act = ({ jobId, token }, action, extra = {}) => workerAction({ workerId: 'worker-a', jobId, token, action, ...extra });

async function start() {
  const id = await enqueue();
  const job = await claim('worker-a');
  assert.equal(job.jobId, id);
  return job;
}

async function validate() {
  const job = await start();
  await act(job, 'artifact', artifact);
  await act(job, 'finish', { report });
  assert.equal((await revision(job.jobId)).status, 'validated');
  return job.jobId;
}

describe('car enhancement jobs and publication', { skip }, () => {
  before(async () => {
    process.env.DATABASE_URL = url;
    client = new pg.Client({ connectionString: url });
    await client.connect();
    register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
    storage = await import('../src/lib/carModels/carModelStorage.ts');
    memory = storage.memoryCarModelStore();
    storage.setCarModelStoreForTests(memory);
    models = await import('../src/lib/carModels/carModelStore.ts');
    studio = await import('../src/lib/carEnhancement/store.ts');
    ({ workerAction } = await import('../src/lib/carEnhancement/worker.ts'));
    await (await import('../src/lib/carEnhancement/schema.ts')).ensureStudio();
    const [user] = await query(`INSERT INTO racingcoach."Users" (user_name,email_address,password,role)
      VALUES ('Admin',$1,'x','Admin') RETURNING id`, [randomUUID() + '@example.test']);
    admin = Number(user.id);
  });

  after(async () => {
    storage?.setCarModelStoreForTests(null);
    await client?.end();
    await globalThis.pgPool?.end();
  });

  beforeEach(async () => {
    const [car] = await query('INSERT INTO racingcoach."Cars" (car_name,wheelbase_in) VALUES ($1,104.1) RETURNING id',
      ['Enhancement ' + randomUUID()]);
    const check = checkGlb(bytes);
    assert.ok(check.ok);
    const model = await models.createCarModel({
      carId: Number(car.id), carKeys: ['enhancement' + car.id], fileName: 'original.glb', bytes, info: check.info,
      source: 'Own work', license: 'CC-BY-4.0', attribution: 'Test', notes: '',
    }, admin);
    modelId = model.id;
    for (const action of ['submit', 'approve', 'activate']) await models.applyCarModelAction(modelId, action, admin);
  });

  test('a generated car\'s versions replaced by the Mac\'s prepare are hidden and refused', async () => {
    const [car] = await query('INSERT INTO racingcoach."Cars" (car_name) VALUES ($1) RETURNING id', ['Generated ' + randomUUID()]);
    const version = async fileName => (await models.createCarModel({
      carId: Number(car.id), carKeys: [], fileName, bytes, info: checkGlb(bytes).info,
      source: 'Meshy', license: 'CC-BY-4.0', attribution: 'Test', notes: '',
    }, admin)).id;
    const raw = await version('raw.glb');
    // The test has one GLB, and a car's versions must differ
    await query(`UPDATE racingcoach."CarModelAssets" SET storage_key=storage_key||'.raw' WHERE id=$1`, [raw]);
    const prepared = await version('prepared.glb');
    await query(`INSERT INTO racingcoach."VehicleGenerationPilot" (car_key,car_id,reference_sha,state,model_id,prepare_status,prepared_model_id)
      VALUES ($1,$2,'x','Ready to inspect',$3,'done',$4)`, ['generated' + car.id, car.id, raw, prepared]);
    const shown = await studio.studioState(raw);
    assert.equal(shown.modelId, prepared);
    assert.ok(!shown.models.some(m => m.id === raw));
    assert.ok(shown.models.some(m => m.id === modelId), 'other cars stay listed');
    await assert.rejects(studio.command({ action: 'run', modelId: raw, settings, agents: ['validate'] }, admin), /Enhance version 2/);
    assert.ok(await studio.command({ action: 'draft', modelId: prepared, settings, agents: ['validate'] }, admin));
  });

  test('pause blocks claims, drafts stay private and cancellation invalidates an active lease', async () => {
    const draft = await enqueue('draft');
    const queued = await enqueue();
    await command('cancel', queued);
    const id = await enqueue();
    await studio.command({ action: 'pause', paused: true }, admin);
    try {
      assert.equal(await claim('worker-a'), null);
    } finally {
      await studio.command({ action: 'pause', paused: false }, admin);
    }
    const job = await claim('worker-a');
    assert.equal(job.jobId, id);
    assert.equal(await claim('worker-b'), null);
    assert.equal((await revision(draft)).status, 'draft');
    await assert.rejects(command('approve', draft), /Validate/);
    await command('cancel', id);
    await assert.rejects(act(job, 'artifact', artifact), StudioError);
    await assert.rejects(act(job, 'finish', { report }), StudioError);
    assert.equal((await revision(id)).status, 'canceled');
    assert.equal(await studio.publishedEnhancement(modelId), null);
  });

  test('expired job gets a fresh lease and only its new owner can read the original', async () => {
    const job = await start();
    assert.equal((await act(job, 'source')).data, artifact.data);
    await assert.rejects(act(job, 'source', { workerId: 'worker-b' }), StudioError);
    assert.deepEqual(await act(job, 'pulse'), { canceled: false });
    const progress = { agent: 'inspect', status: 'running', progress: 33, message: 'Inspecting' };
    await act(job, 'progress', progress);
    await assert.rejects(act(job, 'progress', { ...progress, agent: 'rig' }), /Stage not requested/);
    await act(job, 'artifact', artifact);
    const partial = await revision(job.jobId);
    assert.equal(partial.executions[0].progress, 33);
    assert.equal(partial.artifacts.length, 1);
    assert.deepEqual(await driverFiles(job.jobId), []);
    await query(`UPDATE racingcoach."CarEnhancementJobs" SET expires=now()-interval '1 minute' WHERE id=$1`, [job.jobId]);
    const next = await claim('worker-b');
    assert.equal(next.jobId, job.jobId);
    assert.notEqual(next.token, job.token);
    const recovered = await revision(job.jobId);
    assert.deepEqual(recovered.executions, []);
    assert.deepEqual(recovered.artifacts, []);
    await assert.rejects(act(job, 'source'), StudioError);
    await assert.rejects(act(next, 'source', { workerId: 'worker-b', token: job.token }), StudioError);
    assert.equal((await act(next, 'source', { workerId: 'worker-b' })).data, artifact.data);
    await act(next, 'fail', { workerId: 'worker-b', message: 'Fixture failure' });
    assert.equal((await revision(job.jobId)).status, 'failed');
  });

  test('concurrent claims are exclusive and three interrupted attempts exhaust retries', async () => {
    const id = await enqueue();
    const claims = await Promise.all([claim('worker-a'), claim('worker-b')]);
    assert.deepEqual(claims.filter(Boolean).map(job => job.jobId), [id]);
    for (let attempt = 1; attempt <= 3; attempt++) {
      await query(`UPDATE racingcoach."CarEnhancementJobs" SET expires=now()-interval '1 minute' WHERE id=$1`, [id]);
      const retry = await claim('worker-a');
      if (attempt < 3) assert.equal(retry.jobId, id);
      else assert.equal(retry, null);
    }
    assert.equal((await revision(id)).status, 'failed');
  });

  test('server checks the source fingerprint, wheel metadata and required LODs', async () => {
    const id = await studio.command({ action: 'run', modelId, settings: DEFAULT_SETTINGS, agents: ['validate'] }, admin);
    const job = await claim('worker-a');
    assert.equal(job.jobId, id);
    await act(job, 'artifact', artifact);
    await act(job, 'finish', { report: { ...report, sourceHash: '0'.repeat(64), inspection: { rigged: true, wheels: {} } } });
    const failed = await revision(id);
    assert.equal(failed.status, 'validation_failed');
    const errors = failed.report.validation.errors;
    assert.ok(errors.includes('Source mismatch'));
    assert.ok(errors.includes('Incomplete wheel metadata'));
    for (const lod of ['high', 'medium', 'low', 'minimal']) assert.ok(errors.includes('Missing ' + lod + ' model'));
    await assert.rejects(command('approve', id), /Validate/);
  });

  test('invalid artifacts leave no objects and a passing worker report cannot bypass server validation', async () => {
    const job = await start();
    const count = memory.objects.size;
    await assert.rejects(act(job, 'artifact', { ...artifact, data: Buffer.from('bad').toString('base64') }), /Invalid.*GLB/);
    await assert.rejects(act(job, 'artifact', { ...artifact, name: '../ultra.glb' }), { name: 'ZodError' });
    assert.equal(memory.objects.size, count);
    await act(job, 'finish', { report });
    const failed = await revision(job.jobId);
    assert.equal(failed.status, 'validation_failed');
    assert.ok(failed.report.validation.errors.includes('Missing ultra model'));
    await assert.rejects(command('approve', job.jobId), /Validate/);
    await assert.rejects(command('publish', job.jobId, 0), /Missing validated/);
  });

  test('only one concurrent publication wins, and restore preserves publication history', async () => {
    const first = await validate();
    assert.equal(await studio.publishedEnhancement(modelId), null);
    await assert.rejects(command('publish', first, 0), /approve this revision/);
    const second = await validate();
    for (const id of [first, second]) await command('approve', id);
    assert.equal(await studio.publishedEnhancement(modelId), null);
    assert.deepEqual(await driverFiles(first), []);
    const results = await Promise.allSettled([first, second].map(id => command('publish', id, 0)));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    assert.match(results.find(r => r.status === 'rejected').reason.message, /Publication changed/);
    const { publication, publishedId: winner } = await state();
    assert.equal(winner, results[0].status === 'fulfilled' ? first : second);
    const loser = winner === first ? second : first;
    assert.equal((await studio.publishedEnhancement(modelId)).revisionId, winner);
    await assert.rejects(command('publish', loser, publication), /newer publication/);
    await assert.rejects(command('restore', loser, publication), /previously published/);
    await assert.rejects(command('archive', winner), /locked/);

    const replacement = await validate();
    await command('approve', replacement);
    await command('publish', replacement, publication);
    await assert.rejects(command('restore', winner, publication), /Publication changed/);
    await command('restore', winner, (await state()).publication);
    assert.equal((await studio.publishedEnhancement(modelId)).revisionId, winner);
    assert.deepEqual(await driverFiles(winner), [{ name: 'ultra.glb' }]);
    assert.deepEqual(await driverFiles(replacement), []);
    assert.deepEqual(await query(`SELECT revision,previous FROM racingcoach."CarEnhancementPublications"
      WHERE model_id=$1 ORDER BY id`, [modelId]), [
      { revision: winner, previous: null }, { revision: replacement, previous: winner }, { revision: winner, previous: replacement },
    ]);
  });

  test('corrupted output and stale source configuration block release while the original stays intact', async () => {
    const id = await validate();
    await command('approve', id);
    const [file] = await query('SELECT storage_key FROM racingcoach."CarEnhancementArtifacts" WHERE revision=$1', [id]);
    memory.objects.set(file.storage_key, Buffer.from('corrupted'));
    await assert.rejects(command('publish', id, 0), /hash mismatch/);
    memory.objects.set(file.storage_key, Buffer.from(bytes));
    await query(`UPDATE racingcoach."CarModelAssets" SET normalization=normalization || '{"yaw":17}'::jsonb WHERE id=$1`, [modelId]);
    await assert.rejects(command('publish', id, 0), /current source/);
    assert.equal(await studio.publishedEnhancement(modelId), null);
    const [original] = await query('SELECT storage_key FROM racingcoach."CarModelAssets" WHERE id=$1', [modelId]);
    assert.deepEqual(memory.objects.get(original.storage_key), bytes);
  });
});
