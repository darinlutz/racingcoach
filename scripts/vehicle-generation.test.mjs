// Use CAR_MODELS_TEST_DATABASE_URL, an owner login to a local Postgres. Each run creates and removes its own randomly named database.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { register } from 'node:module';
import { test } from 'node:test';
import pg from 'pg';
import { testCarGlb } from './testCarGlb.mjs';

register(new URL('./ts-resolve-hooks.mjs', import.meta.url));
import { downloadMeshy } from '../src/lib/vehicleGeneration/meshy.ts';

test('Meshy downloads refuse a different host', async () => {
  await assert.rejects(
    () => downloadMeshy('https://example.com/car.glb'),
    /Unexpected Meshy download host/,
  );
});

const adminUrl = process.env.CAR_MODELS_TEST_DATABASE_URL;
test('two concurrent Generate requests reserve one task and resume to one unapproved version', {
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
  process.env.MESHY_PILOT_CREDIT_LIMIT = '30';
  const { pilotState, generatePilot, tickPilot, recoverPilot } = await import('../src/lib/vehicleGeneration/pilot.ts');
  const { query } = await import('../src/lib/db.ts');
  const { memoryCarModelStore, setCarModelStoreForTests } = await import('../src/lib/carModels/carModelStorage.ts');
  const store = memoryCarModelStore();
  setCarModelStoreForTests(store);
  t.after(async () => {
    setCarModelStoreForTests(null);
    await globalThis.pgPool?.end();
    await maintenance.query('DROP DATABASE ' + name);
    await maintenance.end();
  });
  const id = randomUUID();
  let submissions = 0;
  let image;
  const bytes = testCarGlb();
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    const url = new URL(target);
    if (url.pathname === '/openapi/v2/image-to-3d') {
      submissions++;
      image = Buffer.from(JSON.parse(options.body).image_url.split(',')[1], 'base64');
      throw new Error('connection lost after submission');
    }
    if (url.pathname === '/openapi/v2/tasks/' + id) return Response.json({
      id, type: 'image-to-3d', input: { image_url: 'https://assets.meshy.ai/ref.jpg' },
      status: 'SUCCEEDED', progress: 100, consumed_credits: 30,
      output: { model_urls: { glb: 'https://assets.meshy.ai/car.glb' } },
    });
    assert.equal(url.origin, 'https://assets.meshy.ai');
    assert.equal(options.headers, undefined);
    if (url.pathname === '/ref.jpg') return new Response(image);
    assert.equal(url.pathname, '/car.glb');
    return new Response(bytes);
  });
  await pilotState();
  const [admin] = await query(`INSERT INTO racingcoach."Users"(user_name,email_address,password,role)
    VALUES('Test','pilot@example.test','x','Admin') RETURNING id`);
  const temerario = 'lamborghinitemerariogt3';
  const jobOf = async (carKey) => (await pilotState()).cars.find(c => c.carKey === carKey);
  assert.equal(await generatePilot(admin.id, 'notalistedcar').catch(e => e.message), 'Choose one of the listed cars');
  assert.equal((await jobOf(temerario)).stage, 'none');
  await Promise.all([generatePilot(admin.id, temerario), generatePilot(admin.id, temerario)]);
  assert.equal(submissions, 1);
  assert.equal((await jobOf(temerario)).job.state, 'Check submission');
  await recoverPilot(temerario, id);
  await Promise.all([tickPilot(), tickPilot()]);
  const { job, stage } = await jobOf(temerario);
  assert.equal(job.state, 'Ready to inspect');
  assert.equal(stage, 'generated');
  assert.equal(job.credits, 30);
  const [model] = await query('SELECT active,status FROM racingcoach."CarModelAssets" WHERE id=$1', [job.modelId]);
  assert.deepEqual(model, { active: false, status: 'uploaded' });
  assert.equal(store.objects.size, 2);
  for (const copy of store.objects.values()) assert.deepEqual(copy, Buffer.from(bytes));
  await generatePilot(admin.id, temerario);
  assert.equal(submissions, 1);
  // The credit cap covers every car: with 30, the Temerario used them all
  await query(`INSERT INTO racingcoach."Cars"(car_name) VALUES('Kia Optima')`);
  assert.match(await generatePilot(admin.id, 'kiaoptima').catch(e => e.message), /MESHY_PILOT_CREDIT_LIMIT \(30\) is used up/);
  assert.equal(submissions, 1);
  assert.equal((await pilotState()).credits.reserved, 30);
});
