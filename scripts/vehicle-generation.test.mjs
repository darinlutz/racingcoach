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

  // The Mac prepares the generated model next: claimed once, leased by token, saved as the next version
  const { claimPrepare, prepareSource, finishPrepare, failPrepare, requeuePrepare } = await import('../src/lib/vehicleGeneration/prepareQueue.ts');
  assert.equal(job.prepareStatus, 'pending');
  const { prepare } = await claimPrepare('mac');
  assert.equal(prepare.carKey, temerario);
  assert.equal(prepare.modelId, job.modelId);
  assert.equal(prepare.swapFront, false);
  await assert.rejects(() => requeuePrepare(temerario, true), /Only a prepared model can be swapped/);
  assert.equal((await claimPrepare('mac')).prepare, null, 'a claimed model is not handed out twice');
  await assert.rejects(() => prepareSource({ carKey: temerario, token: 'f'.repeat(64) }, 'mac'), /Invalid preparation lease/);
  await assert.rejects(() => prepareSource({ carKey: temerario, token: prepare.token }, 'another-mac'), /Invalid preparation lease/);
  const source = await prepareSource({ carKey: temerario, token: prepare.token }, 'mac');
  assert.deepEqual(Buffer.from(source.data, 'base64'), Buffer.from(bytes));
  // A different file, as the cleanup's output would be (same length, one material colour changed)
  const prepared = Buffer.from(bytes);
  const at = prepared.indexOf('0.85');
  assert.ok(at > 0);
  prepared.write('0.84', at);
  const anchors = { LF: { x: 1.3, y: 0.8, z: 0.33, verified: true }, RF: { x: 1.3, y: -0.8, z: 0.33, verified: true },
    LR: { x: -1.3, y: 0.8, z: 0.33, verified: true }, RR: { x: -1.3, y: -0.8, z: 0.33, verified: true } };
  const normalization = { up: '+z', forward: '+x', scale: 1, yaw: 0, offset: [0, 0, 0] };
  const refused = await finishPrepare({ carKey: temerario, token: prepare.token, data: prepared.toString('base64'),
    report: { normalization: { up: 'sideways' }, anchors } }, 'mac');
  assert.match(refused.error, /normalization/);
  assert.equal((await jobOf(temerario)).job.prepareStatus, 'failed');
  await requeuePrepare(temerario);
  const again = (await claimPrepare('mac')).prepare;
  await failPrepare({ carKey: temerario, token: again.token, message: 'Blender crashed' }, 'mac');
  assert.equal((await jobOf(temerario)).job.prepareError, 'Blender crashed');
  await requeuePrepare(temerario);
  const third = (await claimPrepare('mac')).prepare;
  const done = await finishPrepare({ carKey: temerario, token: third.token, data: prepared.toString('base64'),
    report: { normalization, anchors, scale: { wheelbase: 2.7 }, warnings: ['tyres estimated'] } }, 'mac');
  assert.equal(done.ok, true);
  const after = await jobOf(temerario);
  assert.equal(after.job.prepareStatus, 'done');
  assert.equal(after.job.preparedModelId, done.modelId);
  assert.equal(after.ownModel.id, done.modelId, 'the prepared version is the car\'s latest');
  // Swap front/back: prepared again turned round, then a second swap turns it back
  await requeuePrepare(temerario, true);
  const swapped = (await claimPrepare('mac')).prepare;
  assert.equal(swapped.swapFront, true);
  await failPrepare({ carKey: temerario, token: swapped.token, message: 'stop' }, 'mac');
  await requeuePrepare(temerario);
  const retried = (await claimPrepare('mac')).prepare;
  assert.equal(retried.swapFront, true, 'a retry keeps the swap');
  await finishPrepare({ carKey: temerario, token: retried.token, data: prepared.toString('base64'),
    report: { normalization, anchors, scale: { wheelbase: 2.7 }, warnings: [] } }, 'mac');
  await requeuePrepare(temerario, true);
  const back = (await claimPrepare('mac')).prepare;
  assert.equal(back.swapFront, false);
  await finishPrepare({ carKey: temerario, token: back.token, data: prepared.toString('base64'),
    report: { normalization, anchors, scale: { wheelbase: 2.7 }, warnings: [] } }, 'mac');
  const [version] = await query('SELECT status, active, normalization, wheel_anchors, car_keys, notes FROM racingcoach."CarModelAssets" WHERE id=$1', [done.modelId]);
  assert.equal(version.status, 'uploaded');
  assert.equal(version.active, false);
  assert.deepEqual(version.normalization, normalization);
  assert.deepEqual(version.wheel_anchors, anchors);
  assert.deepEqual(version.car_keys, [temerario]);
  assert.match(version.notes, /Prepared automatically.*tyres estimated/s);
  await assert.rejects(() => finishPrepare({ carKey: temerario, token: third.token, data: prepared.toString('base64'),
    report: { normalization, anchors } }, 'mac'), /Invalid preparation lease/, 'a finished lease is spent');
});
