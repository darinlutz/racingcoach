// The AI Coach's avatar panel in a real browser: npm run test:e2e (playwright.config.ts has the database it needs)
//
// Real accounts, page and routes; only the requests that would reach Runway or ElevenLabs are answered here, with
// refusals, so this tests the page without an avatar: layout, permissions, the driver's switch and the voice carrying
// on. The room protocol is scripts/avatars.test.mjs's, and live sessions are checked against Runway itself.

import { expect, test, type Browser } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { POLICY_VERSIONS } from '../src/lib/policyVersions';

let db: pg.Client;
test.beforeAll(async () => {
  db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
});
test.afterAll(async () => {
  await db?.end();
});

async function signUp(browser: Browser, membership: 'Bronze' | 'Gold') {
  const email = `avatar-${randomUUID()}@example.test`;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  await page.goto('/cookies');
  await page.getByRole('button', { name: 'Reject All' }).first().click();
  const response = await page.request.post('/api/auth/signup', {
    data: { userName: 'Avatar Driver', emailAddress: email, password: 'correct-horse-9', preferredLanguage: 'en', acceptedPolicies: POLICY_VERSIONS },
  });
  expect(response.status()).toBe(201);
  await db.query('UPDATE racingcoach."Users" SET membership_level = $2, email_verified_at = now() WHERE email_address = $1', [email, membership]);
  let asked = 0;
  await page.route('**/api/avatars/session', (route) => {
    asked++;
    return route.fulfill({ status: 429, json: { reason: 'budget' } });
  });
  // Dictation that never opens keeps the conversation listening
  await page.route('**/api/ai-coach/voice', () => undefined);
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
  });
  return { context, page, asked: () => asked };
}

test('the panel: nothing starts by itself, a refusal leaves the voice on, and the switch is kept', async ({ browser }) => {
  const { context, page, asked } = await signUp(browser, 'Gold');
  await page.goto('/ai-coach');
  const panel = page.getByTestId('avatar-panel');
  await expect(panel.getByRole('heading', { name: 'AI Race Coach' })).toBeVisible();
  await expect(page.getByTestId('avatar-connection')).toHaveAttribute('data-state', 'disconnected');
  const [chat, side] = [await page.getByRole('button', { name: 'Talk to Coach' }).boundingBox(), await panel.boundingBox()];
  expect(side!.x).toBeGreaterThan(chat!.x);
  await page.waitForTimeout(1000);
  expect(asked()).toBe(0);

  await page.getByRole('button', { name: 'Talk to Coach' }).click();
  await expect(page.getByTestId('avatar-notice')).toContainText('continues by voice');
  await expect(page.getByTestId('avatar-state')).toHaveAttribute('data-state', 'listening');
  expect(asked()).toBe(1);
  await panel.getByRole('button', { name: 'Mute microphone' }).click();
  await expect(page.getByTestId('avatar-state')).toHaveAttribute('data-state', 'muted');
  await panel.getByRole('button', { name: 'Unmute microphone' }).click();
  await expect(page.getByTestId('avatar-state')).toHaveAttribute('data-state', 'listening');
  await panel.getByRole('button', { name: 'Reconnect' }).click();
  await expect.poll(asked).toBe(2);
  await page.getByRole('button', { name: 'End conversation' }).click();
  await expect(page.getByTestId('avatar-state')).toHaveAttribute('data-state', 'disconnected');

  const saved = page.waitForResponse('**/api/avatars/preference');
  await page.getByRole('switch', { name: /Enable Visual AI Coach/ }).click();
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(page.getByRole('switch', { name: /Enable Visual AI Coach/ })).not.toBeChecked();
  await page.getByRole('button', { name: 'Talk to Coach' }).click();
  await expect(page.getByTestId('avatar-state')).toHaveAttribute('data-state', 'listening');
  expect(asked()).toBe(2);
  await context.close();
});

test('on a small screen it’s above the chat and folds away', async ({ browser }) => {
  const { context, page } = await signUp(browser, 'Gold');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/ai-coach');
  const [panel, talk] = [page.getByTestId('avatar-panel'), page.getByRole('button', { name: 'Talk to Coach' })];
  expect((await panel.boundingBox())!.y).toBeLessThan((await talk.boundingBox())!.y);
  await panel.getByRole('button', { name: 'Hide avatar' }).click();
  await expect(page.getByTestId('avatar-state')).toBeHidden();
  await panel.getByRole('button', { name: 'Show avatar' }).click();
  await expect(page.getByTestId('avatar-state')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await context.close();
});

test('the server refuses a Bronze member, a visitor, an unknown character and the Admin area', async ({ browser, request }) => {
  const { context, page } = await signUp(browser, 'Bronze');
  // Not through the page's routes above
  const start = (character: string) => context.request.post('/api/avatars/session', { data: { character } });
  expect((await start('raceCoach')).status()).toBe(403);
  expect((await start('../admin')).status()).toBe(400);
  expect((await context.request.get('/api/admin/avatars')).status()).toBe(404);
  expect((await page.goto('/admin/ai-avatars'))?.status()).toBe(404);
  expect((await request.post('/api/avatars/session', { data: { character: 'raceCoach' } })).status()).toBe(401);
  await context.close();
});
