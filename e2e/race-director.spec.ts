// AI Race Director in a real browser: npm run test:e2e (playwright.config.ts has the database it needs)
//
// A simulated race (scripts/lib/simulatedRace.mjs) goes up through the collector's own routes, as a collector sends
// it, then its driver looks round it. RACE_DIRECTOR_SCREENSHOTS=<folder> also saves pictures of the pages.

import { expect, test, type Browser, type Page } from '@playwright/test';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import pg from 'pg';
import { POLICY_VERSIONS } from '../src/lib/policyVersions';
import { pctAt } from '../src/lib/raceDirector/graphics';
import { contextOf, read, simulate } from '../scripts/lib/simulatedRace.mjs';

let db: pg.Client;
test.beforeAll(async () => {
  db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
});
test.afterAll(async () => {
  await db?.end();
});

async function signUp(browser: Browser, role: 'Admin' | 'User', viewport = { width: 1440, height: 1000 }) {
  const email = `director-${randomUUID()}@example.test`;
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  await page.goto('/cookies');
  await page.getByRole('button', { name: 'Reject All' }).first().click();
  await expect(page.getByRole('button', { name: 'Reject All' })).toHaveCount(0);
  const response = await page.request.post('/api/auth/signup', { data: { userName: 'Test Driver', emailAddress: email, password: 'correct-horse-9', preferredLanguage: 'en', acceptedPolicies: POLICY_VERSIONS } });
  expect(response.status()).toBe(201);
  await db.query('UPDATE racingcoach."Users" SET role = $2, email_verified_at = now() WHERE email_address = $1', [email, role]);
  return { context, page };
}

const CARS = Array.from({ length: 16 }, (_, idx) => ({ idx, grid: 0.002 + ((idx + 7) % 16) * 0.0025, lap: 88 + ((idx * 7) % 16) * 0.35, does: idx === 5 ? [{ from: 210, to: 222, surface: 0, pace: 0.4 }] : idx === 0 ? [{ from: 430, pit: 8 }] : [] }));

async function uploadRace(page: Page, track: string) {
  const { key } = await (await page.request.post('/api/collector/key')).json();
  const headers = { Authorization: `Bearer ${key}` };
  const { drivers } = contextOf(CARS);
  const meta = {
    raceKey: `local-${randomUUID()}`, subSessionId: 4242, sessionNum: 2, startedAt: '2026-12-01T18:00:00+00:00', track, trackKey: 'e2e test', car: 'Test GT3', trackLengthM: 5000, playerCarIdx: 0,
    drivers: drivers.map((d: { carIdx: number }) => ({ ...d, car: 'Test GT3', iRating: 1500 + d.carIdx * 90 })),
  };
  const begun = await page.request.post('/api/collector/race-director/races', { headers, data: meta });
  expect(begun.status(), await begun.text()).toBe(200);
  const { raceId } = await begun.json();
  const race = { cars: CARS, laps: 9, incidents: [{ t: 211, add: 1 }], player: 0 };
  const chunks = [simulate({ ...race, until: 400 }), simulate({ ...race, from: 400 })].map((c) => gzipSync(c));
  for (const [i, body] of chunks.entries()) {
    const sent = await page.request.put(`/api/collector/race-director/races/${raceId}/chunks/${i + 1}?sha256=${createHash('sha256').update(body).digest('hex')}`, { headers: { ...headers, 'Content-Type': 'application/octet-stream' }, data: body });
    expect(sent.status(), await sent.text()).toBe(200);
  }
  const done = await page.request.post(`/api/collector/race-director/races/${raceId}/finalize`, { headers, data: { chunks: chunks.length, sawFinish: true } });
  expect(done.status(), await done.text()).toBe(200);
  return raceId as string;
}

const shot = async (page: Page, name: string) => {
  const folder = process.env.RACE_DIRECTOR_SCREENSHOTS;
  if (!folder) return;
  // A tall window rather than fullPage, whose resizing sets the sidebar's opening off
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: await page.evaluate(() => document.documentElement.scrollHeight) });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${folder}/${name}.png` });
  await page.setViewportSize(size);
};

test('a race recorded by the collector is listed, explored, edited and planned', async ({ browser }) => {
  const { context, page } = await signUp(browser, 'Admin');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/race-director');
  await expect(page.getByText('No races yet.')).toBeVisible();
  const raceId = await uploadRace(page, 'E2E Test Track');
  await page.reload();
  await expect(page.getByRole('link', { name: 'Open E2E Test Track' })).toBeVisible();
  await shot(page, 'list');
  await page.getByRole('link', { name: 'Open E2E Test Track' }).click();
  await expect(page).toHaveURL(new RegExp(`/race-director/${raceId}`));
  await expect(page.getByRole('region', { name: 'Race summary' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Timeline' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Race start/ }).first()).toBeVisible();
  await page.getByRole('button', { name: /Overtake/ }).last().click();
  await expect(page.getByRole('button', { name: 'Bookmark', exact: true })).toBeVisible();
  await shot(page, 'race');

  await page.getByRole('button', { name: 'Bookmark', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Bookmarked', exact: true })).toBeVisible();
  await page.reload();
  const { rows } = await db.query('SELECT 1 FROM racingcoach."RaceDirectorEvents" WHERE race_id = $1 AND edits IS NOT NULL AND edits::text LIKE \'%bookmarked%\'', [raceId]);
  expect(rows).toHaveLength(1);

  await page.getByRole('tab', { name: 'Highlights' }).click();
  await page.getByRole('button', { name: 'Plan highlights' }).click();
  await expect(page.getByText(/Scene 1/).first()).toBeVisible();
  await expect(page.getByText(/press Make video in the collector/)).toBeVisible();
  await shot(page, 'highlights');

  // Until it's saved, the page says what commentary needs
  await expect(page.getByRole('region', { name: 'Commentary' }).getByText(/Save this storyboard, or open a saved one/)).toBeVisible();

  // Its commentary, written by hand: this server has no AI, and says so rather than losing anything
  await page.getByLabel('Name', { exact: true }).fill('My race');
  await page.getByRole('button', { name: 'Save storyboard' }).click();
  const commentary = page.getByRole('region', { name: 'Commentary' });
  await commentary.getByRole('button', { name: 'Add a line: Scene 1' }).click();
  await commentary.getByLabel(/^Line: Lead Announcer/).fill('Here we go, sixteen cars into turn one.');
  await commentary.getByRole('button', { name: 'Save changes' }).click();
  await expect(commentary.getByText('Saved.')).toBeVisible();
  await expect(commentary.getByText(/1 line has no voice yet/)).toBeVisible();
  await commentary.getByRole('button', { name: 'Write this scene: Scene 2', exact: true }).click();
  await expect(commentary.getByRole('alert')).toBeVisible();
  await expect(commentary.getByLabel(/^Line: Lead Announcer/)).toHaveValue('Here we go, sixteen cars into turn one.');
  await commentary.getByText('Commentary in the video').click();
  await commentary.getByRole('button', { name: 'Save changes' }).click();
  await expect(commentary.getByText('Saved.')).toBeVisible();
  const { rows: scripts } = await db.query('SELECT enabled, jsonb_array_length(segments) AS lines, production_id FROM racingcoach."RaceDirectorScripts" s JOIN racingcoach."RaceDirectorProductions" p ON p.id = s.production_id WHERE p.race_id = $1', [raceId]);
  expect(scripts).toMatchObject([{ enabled: false, lines: 1 }]);
  await shot(page, 'commentary');
  await page.getByRole('tab', { name: 'Detection check' }).click();
  await expect(page.getByText('Your incident points')).toBeVisible();
  await shot(page, 'review');
  await page.goto('/admin/race-director');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/AI Race Director/i);
  await shot(page, 'admin');
  expect(errors).toEqual([]);

  // Nobody else reaches it: another Admin, a member, or a visitor
  const other = await signUp(browser, 'Admin');
  expect((await other.page.request.get(`/api/race-director/races/${raceId}`)).status()).toBe(404);
  expect((await other.page.request.get(`/api/race-director/races/${raceId}/productions/${scripts[0].production_id}/commentary`)).status()).toBe(404);
  await other.context.close();
  const member = await signUp(browser, 'User');
  expect((await member.page.goto('/race-director'))?.status()).toBe(404);
  expect((await member.page.request.get('/api/race-director/races')).status()).toBe(404);
  await member.page.goto('/racing');
  await member.page.locator('nav').first().hover();
  await expect(member.page.locator('nav').first().getByRole('link', { name: 'AI Race Director' })).toHaveCount(0);
  await member.context.close();
  await context.close();
});

test('the race page fits a phone', async ({ browser }) => {
  const { context, page } = await signUp(browser, 'Admin', { width: 390, height: 844 });
  const raceId = await uploadRace(page, 'Phone Track');
  await page.goto(`/race-director/${raceId}`);
  await expect(page.getByRole('region', { name: 'Race summary' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'phone');
  await context.close();
});

test('an incident is reviewed: replayed, saved as a storyboard, and never ruled on', async ({ browser }) => {
  const { context, page } = await signUp(browser, 'Admin');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const raceId = await uploadRace(page, 'E2E Test Track');
  const { points } = JSON.parse(readFileSync('scripts/fixtures/road-atlanta-outline.json', 'utf8'));
  await db.query(`INSERT INTO racingcoach."Tracks" (track_name, track_key, track_length_feet, track_outline) SELECT 'E2E Test Track', 'e2e test', 16404, $1::jsonb WHERE NOT EXISTS (SELECT 1 FROM racingcoach."Tracks" WHERE track_key = 'e2e test')`, [JSON.stringify({ kind: 'latlon', points })]);
  // The driver's own lap round it, where the timeline has them
  const own = read(simulate({ cars: CARS, laps: 9, incidents: [{ t: 211, add: 1 }], player: 0, until: 400 })).cars.get(0)!;
  const rows = Array.from({ length: 90 * 60 }, (_, i) => 150 + i / 60).map((t) => {
    const wave = Math.sin((t - 204) / 2.2);
    return [pctAt(own, t * 1000), Math.max(0, -wave), Math.max(0, wave), 50, wave, 7000, 4, t].join(',');
  });
  const csv = gzipSync(['LapDistPct,Brake,Throttle,Speed,SteeringWheelAngle,RPM,Gear,SessionTime', ...rows].join('\n'));
  await db.query(
    `INSERT INTO racingcoach."CollectorLaps" (user_id, client_lap_id, track, car, driver, iracing_session_id, iracing_subsession_id, session_num, session_type, lap_number, lap_time_seconds, sample_count, missing_samples, incidents, pit_road, off_track, recorded_at, completed_at, expires_at, csv_bytes, csv_gzip)
     SELECT user_id, gen_random_uuid(), 'E2E Test Track', 'x', 'x', 1, 4242, 2, 'Race', n, 90, 5400, 0, 0, false, false, now(), now(), now() + interval '1 day', 1000, $2 FROM racingcoach."RaceDirectorRaces", generate_series(2, 2) n WHERE id = $1`,
    [raceId, csv]
  );
  await page.goto(`/race-director/${raceId}`);
  await page.getByRole('button', { name: /Incident points/ }).first().click();
  await page.getByRole('link', { name: 'Review this incident' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Incident review/);
  await expect(page.getByText(/doesn’t say who was at fault/).first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Track reconstruction' }).locator('svg')).toBeVisible();
  await expect(page.getByText('Whether the cars touched: contact is never recorded.')).toBeVisible();
  await page.getByRole('button', { name: 'The incident', exact: true }).click();
  await expect(page.locator('output')).toHaveText('0.0 s');
  await expect(page.getByRole('slider', { name: 'Brake' })).toBeVisible();
  await shot(page, 'incident');
  await page.getByRole('slider', { name: 'Brake' }).press('ArrowRight');
  await expect(page.locator('output')).toHaveText('+0.2 s');
  await page.getByRole('button', { name: 'Play' }).click();
  await page.getByRole('button', { name: 'Pause' }).click();
  await expect(page.locator('output')).not.toHaveText('+0.2 s');
  await page.getByLabel('Slow motion').uncheck();
  await page.getByRole('button', { name: 'Save as a storyboard' }).click();
  await expect(page.getByText(/^Saved\. In the collector/)).toBeVisible();
  const { rows: saved } = await db.query('SELECT preset, scenes FROM racingcoach."RaceDirectorProductions" WHERE race_id = $1', [raceId]);
  expect(saved).toHaveLength(1);
  expect(saved[0].preset).toBe('incidentReview');
  expect(saved[0].scenes.map((s: { id: string }) => s.id)).not.toContain('slowMotion');
  // No AI on this server: it says so, and nothing is kept
  await page.getByRole('button', { name: 'Assess this incident' }).click();
  await expect(page.getByRole('region', { name: 'AI assessment' }).getByRole('alert')).toBeVisible();
  const address = page.url();
  const review = `/api${new URL(address).pathname.replace('/race-director/', '/race-director/races/').replace('/incidents/', '/events/')}/review`;
  expect((await page.request.get(review)).status()).toBe(200);
  // It opens as a storyboard, which can't be planned again there
  await page.goto(`/race-director/${raceId}`);
  await page.getByRole('tab', { name: 'Highlights' }).click();
  await page.getByRole('listitem').filter({ hasText: 'Incident review, ' }).getByRole('button', { name: 'Open' }).click();
  await expect(page.getByText(/Scene 1/).first()).toBeVisible();
  await shot(page, 'incident-storyboard');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(address);
  await expect(page.getByRole('region', { name: 'Track reconstruction' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'incident-phone');
  expect(errors).toEqual([]);
  const other = await signUp(browser, 'Admin');
  expect((await other.page.request.get(review)).status()).toBe(404);
  expect((await other.page.request.post(review, { data: {} })).status()).toBe(404);
  await other.context.close();
  await context.close();
});

test('the driver\'s videos: named, shared by a link anyone can open, stopped, and deleted', async ({ browser }) => {
  const { context, page } = await signUp(browser, 'Admin');
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/race-director');
  await page.getByRole('link', { name: 'Videos', exact: true }).click();
  await expect(page.getByText('No videos yet.')).toBeVisible();
  await expect(page.getByText(/Video storage isn’t set up/)).toBeVisible(); // as this server's isn't
  const { rows: [{ id }] } = await db.query(
    `INSERT INTO racingcoach."RaceDirectorVideos" (user_id, name, target, bytes, sha256, seconds, width, height, fps, track, car, storage_bucket, storage_key, status, uploaded_at)
     SELECT id, 'My race', 'shorts', 250000000, $1, 95, 1080, 1920, 60, 'E2E Test Track', 'Test GT3', 'none', 'race-videos/u' || id || '/' || $1, 'ready', now()
     FROM racingcoach."Users" ORDER BY id DESC LIMIT 1 RETURNING id`, [createHash('sha256').update(randomUUID()).digest('hex')]);
  await page.reload();
  const card = page.getByRole('listitem', { name: 'My race' });
  await expect(card.getByText(/1:35 · 1080 × 1920 · 250 MB · Made for YouTube Shorts/)).toBeVisible();
  await expect(page.getByText('0.3 of 10 GB used')).toBeVisible();

  await card.getByRole('button', { name: 'Rename' }).click();
  await page.getByRole('textbox').fill('The last lap');
  await page.getByRole('textbox').press('Enter');
  const renamed = page.getByRole('listitem', { name: 'The last lap' });
  await expect(renamed).toBeVisible();

  await renamed.getByRole('button', { name: 'Share' }).click();
  await renamed.getByRole('button', { name: 'Make a link' }).click();
  const link = await renamed.getByLabel('Link', { exact: true }).inputValue();
  expect(new URL(link).pathname).toMatch(/^\/watch\/[\w-]{43}$/);
  await expect(renamed.getByText('Shared', { exact: true })).toBeVisible();
  await shot(page, 'videos');

  // Someone without an account: the video, not whose it is, and no download as its driver didn't allow it
  const visitor = await browser.newContext();
  const outside = await visitor.newPage();
  const opened = await outside.goto(link);
  expect(opened?.status()).toBe(200);
  await expect(outside.getByRole('heading', { name: 'The last lap' })).toBeVisible();
  await expect(outside.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await expect(outside.getByText('Test Driver')).toHaveCount(0);
  await expect(outside.getByRole('link', { name: 'Download' })).toHaveCount(0);
  await expect(outside).toHaveTitle(/^Shared video/);
  await expect(outside.getByRole('alert').filter({ hasText: 'couldn’t be played' })).toBeVisible();
  await outside.setViewportSize({ width: 390, height: 844 });
  expect(await outside.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await shot(outside, 'watch-phone');

  await renamed.getByLabel('Let people download it').check();
  await renamed.getByRole('button', { name: 'Save changes' }).click();
  await expect(renamed.getByText(/Opened 1 time/)).toBeVisible();
  expect(await renamed.getByLabel('Link', { exact: true }).inputValue()).toBe(link);
  await outside.reload();
  await expect(outside.getByRole('link', { name: 'Download' })).toBeVisible();
  await renamed.getByRole('button', { name: 'Stop sharing' }).click();
  await expect(renamed.getByRole('button', { name: 'Make a link' })).toBeVisible();
  expect((await outside.goto(link))?.status()).toBe(404);
  expect((await visitor.request.get(`${new URL(link).origin}/api${new URL(link).pathname}/file`)).status()).toBe(404);
  expect((await visitor.request.get('/api/race-director/videos')).status()).toBe(404);
  await visitor.close();

  // Another Admin's page has none of it
  const other = await signUp(browser, 'Admin');
  for (const [method, path] of [['GET', '/file'], ['PUT', ''], ['PUT', '/share'], ['DELETE', '']]) {
    const response = await other.page.request.fetch(`/api/race-director/videos/${id}${path}`, { method, data: method === 'PUT' ? { name: 'Mine', days: 7, download: true } : undefined });
    expect(response.status(), `${method} ${path}`).toBe(404);
  }
  await other.context.close();

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'videos-phone');
  await renamed.getByRole('button', { name: 'Delete' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByText('No videos yet.')).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/admin/race-director');
  await expect(page.getByLabel('Video space for each driver (GB)')).toHaveValue('10');
  await page.getByLabel('Largest video (MB)').fill('5');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Largest video (MB): Enter a whole number from 50 to 10000.')).toBeVisible();
  await page.getByLabel('Largest video (MB)').fill('2000');
  // Everything else an Admin controls, and what it did lately. Saved with a change no other test minds
  await expect(page.getByLabel('Record races as they’re driven')).toBeChecked();
  for (const name of ['Write commentary', 'Assess incidents']) await expect(page.getByLabel(name)).toBeChecked();
  await expect(page.getByLabel('Longest video (minutes)')).toHaveValue('30');
  await expect(page.getByLabel('Largest picture')).toHaveValue('1080');
  await expect(page.getByLabel('None')).toBeChecked();
  await page.getByLabel('Detailed collector logs').check();
  await page.getByLabel('Videos each driver can make in 30 days').fill('1000');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Saved.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Detailed collector logs')).toBeChecked();
  await expect(page.getByLabel('Videos each driver can make in 30 days')).toHaveValue('1000');
  const lately = page.getByRole('region', { name: 'The last 30 days' });
  await expect(lately.getByText('Videos uploaded')).toBeVisible();
  await expect(lately.getByRole('row', { name: /^Commentary/ })).toBeVisible();
  await shot(page, 'admin-videos');
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  await shot(page, 'admin-phone');
  expect(errors).toEqual([]);
  await context.close();
});
