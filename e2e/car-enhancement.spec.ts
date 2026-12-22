// Disposable Playwright DB only. E2E_CAR_WORKER=1 runs Blender twice on the synthetic
// separate-wheel fixture (local-ai/car-enhancement/tests/rig_fixture.py, "separate")
// and records a WebM and the measured browser benchmark in the test output folder.
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { promisify } from 'node:util';
import pg from 'pg';
import { path as workerPath, sign } from '../src/lib/carEnhancement/auth';
import { POLICY_VERSIONS } from '../src/lib/policyVersions';
import { DEFAULT_SETTINGS, LODS, type StudioCommand, type StudioState } from '../src/lib/carEnhancement/contracts';

const realWorker = process.env.E2E_CAR_WORKER === '1';
const studio = '/admin/car-enhancement-studio';
const api = '/api/admin/car-enhancement';
const source = readFileSync(new URL('fixtures/car-enhancement/separate.glb', import.meta.url));
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

async function signup(request: APIRequestContext, db: pg.Client, role: 'Admin' | 'User') {
  const email = `car-studio-${randomUUID()}@example.test`;
  const response = await request.post('/api/auth/signup', { data: {
    userName: `${role} Driver`, emailAddress: email, password: 'correct-horse-9',
    preferredLanguage: 'en', acceptedPolicies: POLICY_VERSIONS,
  } });
  expect(response.status(), await response.text()).toBe(201);
  await db.query('UPDATE racingcoach."Users" SET role = $1, email_verified_at = now() WHERE email_address = $2', [role, email]);
}

async function activateFixture(admin: APIRequestContext, db: pg.Client, key: string) {
  const { rows: [car] } = await db.query('INSERT INTO racingcoach."Cars" (car_name) VALUES ($1) RETURNING id', [`Studio Fixture ${key}`]);
  const upload = await admin.post('/api/admin/car-models', { multipart: {
    carId: String(car.id), carKeys: key, source: 'RacingCoach Blender test fixture', license: 'CC0',
    file: { name: 'separate.glb', mimeType: 'model/gltf-binary', buffer: source },
  } });
  expect(upload.status(), await upload.text()).toBe(201);
  const { id } = await upload.json();
  const corner = (x: number, y: number) => ({ x, y, z: 0.34, verified: true });
  const settings = {
    normalization: { up: '+y', forward: '+x', scale: 1, yaw: 0, offset: [0, 0, 0] },
    wheelAnchors: {
      LF: corner(1.35, 0.82), RF: corner(1.35, -0.82),
      LR: corner(-1.35, 0.82), RR: corner(-1.35, -0.82),
    },
  };
  for (const data of [{ settings }, { action: 'submit' }, { action: 'approve' }, { action: 'activate' }]) {
    const result = await admin.put(`/api/admin/car-models/${id}`, { data });
    expect(result.status(), await result.text()).toBe(200);
  }
  return Number(id);
}

async function processJob(request: APIRequestContext, revisionId: number, site: string) {
  const workerId = `e2e-${revisionId}`;
  if (realWorker) {
    const result = await promisify(execFile)(process.execPath, ['local-ai/car-enhancement/worker.ts', '--once'], {
      env: { ...process.env, CAR_ENHANCEMENT_SITE_URL: site, CAR_WORKER_ID: workerId },
      timeout: 3_600_000,
    });
    writeFileSync(test.info().outputPath(`${workerId}.log`), result.stdout + result.stderr);
    return;
  }
  const post = async (body: object) => {
    const data = Buffer.from(JSON.stringify({ workerId, ...body }));
    const headers = { 'content-type': 'application/json', ...sign(data, process.env.CAR_ENHANCEMENT_SECRET ?? '') };
    const response = await request.post(workerPath, { data, headers });
    await expect(response).toBeOK();
    return response.json();
  };
  const { job } = await post({ action: 'claim' });
  expect(job.jobId).toBe(revisionId);
  const lease = { jobId: job.jobId, token: job.token };
  // Keep the test artifact distinct from the immutable source without changing GLB chunk lengths.
  const original = await post({ action: 'source', ...lease });
  const candidate = Buffer.from(original.data, 'base64');
  expect(digest(candidate)).toBe(digest(source));
  const offset = candidate.indexOf('Khronos glTF Blender');
  expect(offset).toBeGreaterThan(0);
  candidate.write(`Studio test ${revisionId}`, offset, 20);
  await post({ action: 'artifact', ...lease, name: 'ultra.glb', data: candidate.toString('base64') });
  await post({ action: 'finish', ...lease, report: {
    inspection: { rigged: false }, validation: { passed: true, errors: [], warnings: [] },
  } });
}

async function checkComparison(page: Page) {
  const canvas = page.getByTestId('comparison-canvas');
  await expect(canvas).toHaveAttribute('data-ready', 'true', { timeout: 120_000 });
  const camera = (side: string) => canvas.getAttribute(`data-camera-${side}`);
  const drag = async () => {
    const left = page.getByTestId('comparison-left');
    await left.scrollIntoViewIfNeeded();
    const box = (await left.boundingBox())!;
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    const before = await camera('left');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 65, y + 15, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => camera('left')).not.toBe(before);
  };
  await canvas.screenshot({ path: test.info().outputPath('fixture-comparison.png') });
  const sync = page.getByRole('checkbox', { name: 'Synchronize cameras' });
  await expect(sync).toBeChecked();
  await drag();
  await expect.poll(async () => (await camera('left')) === (await camera('right'))).toBe(true);
  await sync.uncheck();
  const right = await camera('right');
  await drag();
  expect(await camera('right')).toBe(right);
  await sync.check();
  await page.getByRole('button', { name: 'Reset camera' }).click();
  await expect.poll(async () => (await camera('left')) === (await camera('right'))).toBe(true);
  await page.getByRole('button', { name: 'Slider', exact: true }).click();
  const divider = page.getByRole('slider', { name: 'Comparison divider' });
  await divider.press('ArrowRight');
  await expect(divider).toHaveValue('51');
  await expect(sync).toBeDisabled();
  await page.getByRole('button', { name: 'Side by side', exact: true }).click();
  await expect(sync).toBeEnabled();
  await page.getByRole('combobox', { name: 'Camera preset', exact: true }).selectOption({ label: 'Front wheel close-up' });
  await page.getByRole('combobox', { name: 'Environment', exact: true }).selectOption({ label: 'Outdoor daylight' });
  for (const name of ['Headlights', 'Brake lights']) {
    const toggle = page.getByRole('checkbox', { name, exact: true });
    await toggle.check();
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
  }
  const speed = page.getByRole('slider', { name: /^Speed/ });
  await expect(canvas).toHaveAttribute('data-phase', '0');
  await speed.press('ArrowRight');
  await expect(speed).not.toHaveValue('0');
  if (realWorker) await expect(canvas).not.toHaveAttribute('data-phase', '0');
  const steering = page.getByRole('slider', { name: 'Steering' });
  await steering.press('ArrowRight');
  await expect(steering).toHaveValue('1');
  if (realWorker) await recordEvidence(page);
}

async function recordEvidence(page: Page) {
  const canvas = page.getByTestId('comparison-canvas');
  await canvas.scrollIntoViewIfNeeded();
  await canvas.screenshot({ path: test.info().outputPath('fixture-wheel.png') });
  const encoded = await canvas.evaluate(async (element: HTMLCanvasElement) => {
    const stream = element.captureStream(30);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' });
    const chunks: Blob[] = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise<void>((resolve, reject) => {
      recorder.onstop = () => resolve();
      recorder.onerror = () => reject(new Error('Canvas recording failed'));
    });
    recorder.start();
    setTimeout(() => recorder.stop(), 5000);
    await stopped;
    stream.getTracks().forEach(track => track.stop());
    const reader = new FileReader();
    return new Promise<string>((resolve, reject) => {
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(new Blob(chunks));
    });
  });
  const video = Buffer.from(encoded, 'base64');
  expect(video.length).toBeGreaterThan(1000);
  writeFileSync(test.info().outputPath('fixture-wheel.webm'), video);
  await page.getByRole('combobox', { name: 'Camera preset', exact: true }).selectOption({ label: 'Front three-quarter' });
  await page.getByRole('combobox', { name: 'Benchmark cars', exact: true }).selectOption('all');
  await page.getByRole('button', { name: 'Run benchmark' }).click();
  const results = page.getByTestId('benchmark-results');
  await expect(results.locator('tbody tr')).toHaveCount(6, { timeout: 600_000 });
  const measurements = JSON.parse((await results.getAttribute('data-results'))!);
  writeFileSync(test.info().outputPath('fixture-benchmark.json'), JSON.stringify(measurements, null, 2));
  expect(measurements.map((row: { cars: number }) => row.cars)).toEqual([1, 5, 10, 20, 40, 60]);
  for (const row of measurements) {
    expect(row.fps).toBeGreaterThan(0);
    expect(row.triangles).toBeGreaterThan(0);
  }
}

test('only approved car revisions reach drivers and an earlier publication can be restored', async ({
  page, request: driver, playwright, baseURL,
}) => {
  test.setTimeout(realWorker ? 8_400_000 : 480_000);
  await page.setViewportSize({ width: 1500, height: 1000 });
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  const worker = await playwright.request.newContext({ baseURL });
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && /shader|WebGLProgram/i.test(message.text())) errors.push(message.text());
  });
  await db.connect();
  try {
    await page.goto('/cookies');
    await page.getByRole('button', { name: 'Reject All' }).first().click();
    const admin = page.request;
    await signup(driver, db, 'User');
    await signup(admin, db, 'Admin');
    const key = `fixture-${randomUUID()}`;
    const modelId = await activateFixture(admin, db, key);
    const endpoint = `${api}?modelId=${modelId}`;
    const url = `${studio}?modelId=${modelId}`;
    const lookup = `/api/car-models?carKey=${key}`;
    const live = async () => (await (await driver.get(`${lookup}&enhanced=1`)).json()).model;
    const read = async (): Promise<StudioState> => {
      const result = await admin.get(endpoint);
      expect(result.status(), await result.text()).toBe(200);
      return result.json();
    };
    const command = (data: StudioCommand) => admin.post(endpoint, { data });
    const run: StudioCommand = {
      action: 'run', modelId, agents: ['validate'],
      settings: { ...DEFAULT_SETTINGS, rig: realWorker, lod: realWorker, vision: false, refine: false },
    };
    expect((await driver.get(endpoint)).status()).toBe(404);
    expect((await worker.get(endpoint)).status()).toBe(404);
    expect((await driver.get('/api/admin/vehicle-generation')).status()).toBe(404);
    expect((await worker.get('/api/admin/vehicle-generation')).status()).toBe(404);
    const pilot = await admin.get('/api/admin/vehicle-generation');
    expect(pilot.status(), await pilot.text()).toBe(200);
    expect((await pilot.json()).configuration).toMatch(/MESHY/);
    expect((await driver.post(endpoint, { data: run })).status()).toBe(404);
    expect([401, 403, 404]).toContain((await worker.post(workerPath, { data: { action: 'claim', workerId: 'unsigned' } })).status());
    expect(await live()).toMatchObject({ id: modelId });
    expect((await live()).enhanced).toBeUndefined();

    // A canceled job must never be claimed or approved.
    await expect(await command(run)).toBeOK();
    const [queued] = (await read()).revisions;
    expect(queued.status).toBe('queued');
    expect(queued.agents).toContain('inspect');
    await expect(await command({ action: 'cancel', revisionId: queued.id })).toBeOK();
    expect((await read()).revisions[0].status).toBe('canceled');
    expect([400, 409]).toContain((await command({ action: 'approve', revisionId: queued.id })).status());

    await page.goto(url);
    await expect(page.getByTestId('vehicle-generation-pilot')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Generate a 3D vehicle' })).toBeVisible();
    await expect(page.getByTestId('studio-model')).toHaveValue(String(modelId));
    if (!realWorker) {
      await page.getByTestId('studio-rig').uncheck();
      await page.getByTestId('studio-lod').uncheck();
    }
    const submitted = page.waitForResponse(r => r.url().includes(api) && r.request().method() === 'POST');
    await page.getByTestId('studio-enhance').click();
    expect((await submitted).ok()).toBeTruthy();

    const selectRevision = async (id: number) => {
      await page.getByTestId('studio-revision').selectOption(String(id));
      await expect(page.getByTestId('studio-revision')).toHaveValue(String(id));
    };
    const confirm = async (action: 'publish' | 'restore') => {
      await page.getByTestId(`studio-${action}`).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Confirm', exact: true }).click();
    };
    const reviewAndPublish = async (previous: number | null) => {
      const state = await read();
      const [revision] = state.revisions;
      expect(revision.status).toBe('queued');
      expect(revision.sourceHash).toBe(digest(source));
      expect(revision.settings).toMatchObject({ rig: realWorker, lod: realWorker });
      await processJob(worker, revision.id, baseURL!);
      const candidate = (await read()).revisions.find(r => r.id === revision.id)!;
      if (realWorker) writeFileSync(test.info().outputPath(`fixture-revision-${revision.id}.json`), JSON.stringify(candidate, null, 2));
      expect(candidate.status, candidate.error || JSON.stringify(candidate.report.validation)).toBe('validated');
      expect(candidate.report.validation?.passed).toBe(true);
      expect(candidate.approval).toBe('pending');
      const artifact = candidate.artifacts.find(a => a.name === 'ultra.glb')!;
      expect(artifact.sha256).not.toBe(digest(source));
      expect((await driver.get(artifact.url)).status()).toBe(404);
      if (realWorker) {
        if (previous === null) {
          const renders = candidate.artifacts.filter(a => /^(original|enhanced)-[\w-]+\.png$/.test(a.name));
          for (const prefix of ['original-', 'enhanced-']) expect(renders.some(a => a.name.startsWith(prefix))).toBe(true);
          for (const render of renders) {
            const file = await admin.get(render.url);
            await expect(file).toBeOK();
            const bytes = await file.body();
            expect(digest(bytes)).toBe(render.sha256);
            writeFileSync(test.info().outputPath('fixture-' + render.name), bytes);
          }
        }
        expect(candidate.asset?.rigged).toBe(true);
        for (const lod of LODS) expect(candidate.asset?.urls[lod]).toBeTruthy();
      }
      const publish: StudioCommand = { action: 'publish', revisionId: revision.id, publication: state.publication };
      expect([400, 409]).toContain((await command(publish)).status());
      expect((await live()).enhanced?.revisionId ?? null).toBe(previous);
      await page.reload();
      await selectRevision(revision.id);
      await expect(page.getByTestId('studio-publish')).toBeDisabled();
      if (previous === null) await checkComparison(page);
      await page.getByTestId('studio-approve').click();
      await expect(page.getByTestId('studio-publish')).toBeEnabled();
      expect((await live()).enhanced?.revisionId ?? null).toBe(previous);
      await confirm('publish');
      await expect.poll(async () => (await live()).enhanced?.revisionId).toBe(revision.id);
      const published = await live();
      const file = await driver.get(published.enhanced.urls.ultra);
      await expect(file).toBeOK();
      expect(digest(await file.body())).toBe(artifact.sha256);
      expect((await worker.get(published.enhanced.urls.ultra)).status()).toBe(404);
      expect([400, 409]).toContain((await command(publish)).status());
      return revision.id;
    };
    const first = await reviewAndPublish(null);
    await expect(await command(run)).toBeOK();
    const second = await reviewAndPublish(first);
    const latest = await read();
    const oldArtifact = latest.revisions.find(r => r.id === first)!.artifacts.find(a => a.name === 'ultra.glb')!;
    expect((await driver.get(oldArtifact.url)).status()).toBe(404);
    expect([400, 409]).toContain((await command({ action: 'restore', revisionId: first, publication: latest.publication - 1 })).status());
    expect((await live()).enhanced.revisionId).toBe(second);
    await selectRevision(first);
    await confirm('restore');
    await expect.poll(async () => (await live()).enhanced?.revisionId).toBe(first);
    const restored = await read();
    expect(restored.publishedId).toBe(first);
    await expect(await driver.get(oldArtifact.url)).toBeOK();
    expect(restored.revisions.find(r => r.id === second)?.published).toBe(false);
    const original = (await (await driver.get(lookup)).json()).model;
    expect(original.enhanced).toBeUndefined();
    expect(digest(await (await driver.get(original.url)).body())).toBe(digest(source));
    expect(errors).toEqual([]);
  } finally {
    await worker.dispose();
    await db.end();
  }
});
