import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { POLICY_VERSIONS } from '../src/lib/policyVersions';
import { readFileSync } from 'node:fs';

const outline = JSON.parse(readFileSync('scripts/fixtures/road-atlanta-outline.json', 'utf8'));

test('only admins edit layouts and only validated snapshots reach Live Racing', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 900, height: 620 });
  const db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
  const email = `studio-${randomUUID()}@example.test`;
  const admin = '/api/admin/track-studio';
  const id = 'road-atlanta-full';
  const live = `/api/live/virtual-circuit?id=${id}`;
  const key = 'roadatlanta full';
  let original;
  try {
    await page.goto('/cookies');
    await page.getByRole('button', { name: 'Reject All' }).first().click();
    const signup = await page.request.post('/api/auth/signup', { data: {
      userName: 'Studio Driver', emailAddress: email, password: 'correct-horse-9', preferredLanguage: 'en', acceptedPolicies: POLICY_VERSIONS,
    } });
    expect(signup.status()).toBe(201);
    expect((await page.request.get(`${admin}?id=${id}`)).status()).toBe(404);
    expect((await page.request.put(admin, { data: {} })).status()).toBe(404);
    expect((await page.request.post(`${admin}/propose`, { data: {} })).status()).toBe(404);
    expect((await page.request.post(`${admin}/build`, { data: {} })).status()).toBe(404);
    await db.query(`UPDATE racingcoach."Users" SET role = 'Admin' WHERE email_address = $1`, [email]);
    original = (await db.query('SELECT track_outline FROM racingcoach."Tracks" WHERE track_key = $1', [key])).rows[0];
    await db.query('UPDATE racingcoach."Tracks" SET track_outline = $1 WHERE track_key = $2', [{ ...outline, kind: 'latlon' }, key]);
    await page.goto('/admin/track-studio');
    await expect(page.getByRole('button', { name: 'Validate & save' })).toBeEnabled();
    const circuit = page.locator('select').filter({ has: page.locator('option[value="road-atlanta-full"]') }).first();
    await expect(circuit.locator('option[value="oran-gp"]')).toHaveCount(1);
    const references = page.locator('details').filter({ hasText: 'Road course venue references' }).first();
    await references.locator('summary').click();
    await references.getByLabel('Venue and layout').selectOption('california competition');
    await expect(references.getByRole('img')).toBeVisible();
    await expect(references.locator('figcaption')).toContainText(/\d+\.\d m · USGS 3DEP/);
    await references.locator('summary').click();
    await page.getByRole('radio', { name: 'Oval' }).check();
    await expect(references).toHaveCount(0);
    await expect(page.locator('option[value="road-atlanta-full"]')).toHaveCount(0);
    await page.getByRole('radio', { name: 'Road Course' }).check();
    await page.getByRole('checkbox', { name: 'Published', exact: true }).uncheck();
    await expect(circuit).toHaveValue(id);
    await page.getByText('AI Track Builder', { exact: true }).click();
    await page.getByRole('button', { name: 'Use geometry rules' }).click();
    await page.getByRole('button', { name: 'Apply to draft' }).click();
    await expect(page.getByLabel('Field of view (°)').first()).toBeVisible();
    expect(await (await page.request.get(live)).json()).toBeNull();
    await page.getByLabel('Editing').selectOption('Road');
    await page.getByLabel('Width (m)').fill('13');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Revision 1 · draft' })).toBeVisible();
    expect(await (await page.request.get(live)).json()).toBeNull();
    expect((await page.request.put(admin, { data: { id, expected: 1, action: 'publish' } })).status()).toBe(400);
    await page.getByRole('button', { name: 'Validate & save' }).click();
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled();
    expect((await page.request.put(admin, { data: { id, expected: 1, action: 'publish' } })).status()).toBe(409);
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Revision 3 · published' })).toBeVisible();
    expect(await (await page.request.get(live)).json()).toMatchObject({ version: 3, status: 'published', width: [{ width: 13 }] });
    await page.getByRole('checkbox', { name: 'Unpublished', exact: true }).uncheck();
    await expect(circuit).toHaveValue(id);
    await expect(circuit.locator('option')).toHaveCount(1);
    await page.getByLabel('Restore revision').selectOption('0');
    await expect(page.getByLabel('Width (m)')).toHaveValue('12');
    const shaderErrors: string[] = [];
    page.on('console', message => {
      if (message.type() === 'error' && /shader|WebGLProgram/i.test(message.text())) shaderErrors.push(message.text());
    });
    // Studio opens at High quality to match the Circuit Factory change report.
    const aerial = page.waitForResponse(response => response.url().endsWith('/road-atlanta/v2/aerial-3780.webp'), { timeout: 60_000 });
    await page.getByRole('button', { name: '3D preview' }).click();
    await expect(page.getByRole('heading', { name: '3D Virtual Circuit' })).toBeVisible();
    await expect(page.locator('option[value="cam4"]')).toHaveCount(1);
    expect((await aerial).ok()).toBeTruthy();
    await expect(page.getByText(/Esri, Vantor/)).toBeVisible();
    const camera = page.locator('select').filter({ has: page.locator('option[value="director"]') });
    await camera.selectOption('director');
    await expect(page.getByText('RACINGCOACH TV', { exact: true })).toBeVisible({ timeout: 30000 });
    const replay = page.getByRole('button', { name: 'Instant replay' });
    await expect(replay).toBeEnabled({ timeout: 30000 });
    await replay.click();
    await expect(page.getByText('Instant replay · 0.5×')).toBeVisible();
    await page.getByRole('button', { name: 'End replay' }).click();
    await expect(page.getByText('RACINGCOACH TV', { exact: true })).toBeVisible();
    await camera.selectOption('chase');
    await expect(camera).toHaveValue('chase');
    await camera.selectOption('orbit');
    await expect(camera).toHaveValue('orbit');
    await camera.selectOption('overview');
    await expect(page.getByText('RACINGCOACH TV', { exact: true })).toHaveCount(0);
    expect(shaderErrors).toEqual([]);
  } finally {
    if (original) {
      await db.query('UPDATE racingcoach."Tracks" SET track_outline = $1 WHERE track_key = $2', [original.track_outline, key]);
      await db.query(`DELETE FROM racingcoach."VirtualCircuitVersions" WHERE created_by IN (SELECT id FROM racingcoach."Users" WHERE email_address = $1)`, [email]);
    }
    await db.end();
  }
});
