// Use CAR_MODELS_TEST_DATABASE_URL, an owner login to a local Postgres. Each run creates and removes its own randomly named database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { register } from 'node:module';
import { test } from 'node:test';
import pg from 'pg';
import { testCarGlb } from './testCarGlb.mjs';

register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
const adminUrl = process.env.CAR_MODELS_TEST_DATABASE_URL;

test('a template is shared with the cars assigned to it, and a car with its own model is generated again only on request', {
  skip: !adminUrl && 'Set CAR_MODELS_TEST_DATABASE_URL to a local Postgres login with CREATEDB',
}, async t => {
  const url = new URL(adminUrl);
  assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && !url.search);
  const maintenance = new pg.Client({ connectionString: url.href });
  await maintenance.connect();
  const name = 'rc_vehicle_test_' + randomUUID().replaceAll('-', '');
  await maintenance.query('CREATE DATABASE ' + name);
  url.pathname = '/' + name;
  process.env.DATABASE_URL = url.href;
  process.env.MESHY_API_KEY = 'offline-test';
  process.env.MESHY_PILOT_CREDIT_LIMIT = '90';
  const { pilotState, generatePilot, tickPilot, assignTemplate } = await import('../src/lib/vehicleGeneration/pilot.ts');
  const { carPathForName } = await import('../src/lib/carModels/carPathByName.ts');
  const { query } = await import('../src/lib/db.ts');
  const { memoryCarModelStore, setCarModelStoreForTests } = await import('../src/lib/carModels/carModelStorage.ts');
  setCarModelStoreForTests(memoryCarModelStore());
  t.after(async () => {
    setCarModelStoreForTests(null);
    await globalThis.pgPool?.end();
    await maintenance.query('DROP DATABASE ' + name);
    await maintenance.end();
  });
  const ids = [randomUUID(), randomUUID()];
  let submissions = 0;
  const bytes = testCarGlb();
  t.mock.method(globalThis, 'fetch', async (target) => {
    const url = new URL(target);
    if (url.pathname === '/openapi/v2/image-to-3d') return Response.json({ id: ids[submissions++] });
    const id = ids.find(i => url.pathname === '/openapi/v2/tasks/' + i);
    if (id) return Response.json({ id, status: 'SUCCEEDED', progress: 100, consumed_credits: 30,
      output: { model_urls: { glb: 'https://assets.meshy.ai/' + id + '.glb' } } });
    return new Response(bytes);
  });
  await pilotState();
  const [admin] = await query(`INSERT INTO racingcoach."Users"(user_name,email_address,password,role)
    VALUES('Test','template@example.test','x','Admin') RETURNING id`);
  const idOf = async (car) => (await query('SELECT id FROM racingcoach."Cars" WHERE car_name=$1', [car]))[0]?.id
    ?? (await query('INSERT INTO racingcoach."Cars"(car_name) VALUES($1) RETURNING id', [car]))[0].id;
  const [holder, kia, other] = [await idOf('McLaren 720S GT3 EVO'), await idOf('Kia Optima'), await idOf('A car with no path')];
  const of = async (key) => (await pilotState()).cars.find(c => c.carKey === key);
  const template = 'mclaren_gt_template';
  assert.equal((await of(template)).label, 'McLaren_GT_Template');
  await assert.rejects(() => assignTemplate(admin.id, 'kiaoptima', [holder]), /Only a template/);
  // Assigned before it's generated: no credits held, still Not generated
  await assignTemplate(admin.id, template, [kia, other, holder]);
  let state = await of(template);
  assert.deepEqual(state.assigned.sort(), [kia, other].sort());
  assert.equal(state.stage, 'none');
  assert.equal((await pilotState()).credits.reserved, 0);
  await generatePilot(admin.id, template);
  await query(`UPDATE racingcoach."VehicleGenerationPilot" SET next_poll=now()`);
  await tickPilot();
  state = await of(template);
  assert.equal(state.job.state, 'Ready to inspect');
  const [model] = await query('SELECT car_id, shared_car_ids, car_keys, file_name FROM racingcoach."CarModelAssets" WHERE id=$1', [state.job.modelId]);
  assert.equal(model.car_id, holder);
  assert.deepEqual(model.shared_car_ids.sort(), [kia, other].sort());
  assert.deepEqual(model.car_keys, ['mclaren720sgt3', carPathForName('Kia Optima')]);
  assert.equal(model.file_name, 'McLaren_GT_Template.glb');
  assert.equal(state.ownModel.id, state.job.modelId);
  // Reassigned once generated: its model follows
  await assignTemplate(admin.id, template, [other]);
  const [changed] = await query('SELECT shared_car_ids, car_keys FROM racingcoach."CarModelAssets" WHERE id=$1', [state.job.modelId]);
  assert.deepEqual(changed, { shared_car_ids: [other], car_keys: ['mclaren720sgt3'] });

  // The Kia has its own active model: Generate leaves it, Generate a new model makes one
  await query(`INSERT INTO racingcoach."CarModelAssets"(car_id, version, file_name, storage_key, sha256, bytes, status, active, car_keys,
      source, uploaded_by) VALUES($1, 1, 'old.glb', 'k', 's', 1, 'approved', true, '{kiaoptima}', 'x', $2)`, [kia, admin.id])
    .catch(() => null);
  const own = (await query('SELECT count(*)::int AS n FROM racingcoach."CarModelAssets" WHERE car_id=$1 AND active', [kia]))[0].n;
  if (own) {
    await generatePilot(admin.id, 'kiaoptima');
    assert.equal(submissions, 1, 'a car with its own active model is not generated unasked');
    await query(`DELETE FROM racingcoach."VehicleGenerationPilot" WHERE car_key='kiaoptima'`);
  }
  await generatePilot(admin.id, 'kiaoptima', true);
  assert.equal(submissions, 2);

  // A retired generation is cleared with the model it made, and holds no credits
  const audi = await idOf('Audi RS 3 LMS TCR');
  const [made] = await query(`INSERT INTO racingcoach."CarModelAssets"(car_id, version, file_name, storage_key, sha256, bytes, status, active,
      car_keys, source, raw_bounds, stats, normalization, wheel_anchors)
    VALUES($1, 1, 'audi.glb', 'audi-key', $2, 1, 'approved', true, '{audirs3lms}', 'x', '{}', '{}', '{}', '{}') RETURNING id`, [audi, 'a'.repeat(64)]);
  await query(`INSERT INTO racingcoach."VehicleGenerationPilot"(car_key, car_id, requested_by, reference_sha, state, credits, prepared_model_id)
    VALUES('audirs3lms', $1, $2, '', 'Ready to inspect', 30, $3)`, [audi, admin.id, made.id]);
  const cleared = await pilotState();
  assert.equal((await query(`SELECT count(*)::int AS n FROM racingcoach."VehicleGenerationPilot" WHERE car_key='audirs3lms'`))[0].n, 0);
  assert.equal((await query('SELECT count(*)::int AS n FROM racingcoach."CarModelAssets" WHERE id=$1', [made.id]))[0].n, 0);
  assert.equal(cleared.cars.find(c => c.carKey === 'audirs3_template').stage, 'none');
});
