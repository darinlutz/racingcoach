// Visual Coaching in a real browser: npm run test:e2e (playwright.config.ts has the database it needs)
//
// Real accounts and the real page and routes; the two lesson routes' answers are built here from the engine itself
// (src/lib/visualCoaching/) over synthetic laps, as a local database has no uploaded laps or expert references and
// their CSVs live in R2. That tests the page and the player, never the telemetry: scripts/visual-coaching.test.mjs
// tests the engine, and real lessons are checked on the live site against real laps.

import { expect, test, type Browser } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { POLICY_VERSIONS } from '../src/lib/policyVersions';
import { visualCoachingEn } from '../src/lib/i18n/dictionaries/visualCoachingText';
import { steeringEvidence } from '../src/lib/visualCoaching/evidence';
import { lessonChannels, validateLesson } from '../src/lib/visualCoaching/lessonSchema';
import { packSegment, type LessonPayload, type RecommendedResponse } from '../src/lib/visualCoaching/payload';
import { buildSteeringLesson } from '../src/lib/visualCoaching/pocLesson';
import { originOf, segmentFromLap } from '../src/lib/visualCoaching/segment';
import type { LapSamples } from '../src/lib/lapData';

let db: pg.Client;
test.beforeAll(async () => {
  db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
});
test.afterAll(async () => {
  await db?.end();
});

async function signUp(browser: Browser, role: 'Admin' | 'User') {
  const email = `visual-${randomUUID()}@example.test`;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  await page.goto('/cookies');
  await page.getByRole('button', { name: 'Reject All' }).first().click();
  const response = await page.request.post('/api/auth/signup', {
    data: { userName: 'Visual Driver', emailAddress: email, password: 'correct-horse-9', preferredLanguage: 'en', acceptedPolicies: POLICY_VERSIONS },
  });
  expect(response.status()).toBe(201);
  await db.query('UPDATE racingcoach."Users" SET role = $2, email_verified_at = now() WHERE email_address = $1', [email, role]);
  return { context, page };
}

// A lap round a 1000 m track with one corner (40-60%), the driver's with steering corrections in it
function lap(wobble: number): LapSamples {
  const n = 3000;
  const s = { pcts: [] as number[], brakes: [] as number[], speeds: [] as number[], throttles: [] as number[], steerings: [] as number[], lats: [] as number[], lons: [] as number[], gears: [] as number[] };
  for (let i = 0; i < n; i++) {
    const p = i / n;
    const inCorner = p > 0.4 && p < 0.6;
    const phase = inCorner ? (p - 0.4) / 0.2 : 0;
    const arc = inCorner ? Math.sin(Math.PI * phase) : 0;
    s.pcts.push(p);
    s.steerings.push(((60 * arc + (inCorner ? wobble * Math.sin(12 * Math.PI * phase) : 0)) * Math.PI) / 180);
    s.speeds.push(40 - 15 * arc);
    s.brakes.push(p > 0.35 && p < 0.42 ? 0.8 : 0);
    s.throttles.push(inCorner && phase < 0.5 ? 0.2 : 1);
    s.gears.push(inCorner ? 3 : 5);
    s.lats.push(43.25 + 0.0014 * Math.sin(2 * Math.PI * p));
    s.lons.push(5.79 + 0.0019 * Math.cos(2 * Math.PI * p));
  }
  return s as unknown as LapSamples;
}

function fixtures(): { recommended: RecommendedResponse; lesson: LessonPayload } {
  const [d, r] = [lap(8), lap(0)];
  const range = { startPct: 0.3, endPct: 0.7, lengthM: 1000, origin: originOf(d, 0.3, 0.7) };
  const driver = segmentFromLap(d, 50, { source: 'driver', ...range })!;
  const reference = segmentFromLap(r, 49, { source: 'reference', ...range })!;
  const area = { name: 'T1-2', fromM: 100, toM: 300 };
  const evidence = steeringEvidence(driver, reference, area.fromM, area.toM);
  const definition = buildSteeringLesson({
    driver, reference, evidence, area,
    track: { key: 'paulricard gp', name: 'Circuit Paul Ricard' },
    car: 'Test car', driverLapId: 1, referenceId: 'test-reference', text: visualCoachingEn.lesson, units: 'metric', locale: 'en-US',
  });
  const validation = validateLesson(definition, {
    evidenceIds: new Set(evidence.map((e) => e.id)),
    channels: { driver: lessonChannels(driver), reference: lessonChannels(reference) },
    maxSeconds: Math.max(driver.seconds, reference.seconds),
  });
  const meta = {
    driverLap: { id: 1, lapSeconds: 125.4, completedAt: new Date().toISOString(), lapNumber: 4 },
    reference: { id: 'test-reference', driver: 'Test Expert', lapSeconds: 122.3, provider: 'vrs', resampled: true },
    comparability: 'moderatelyComparable' as const,
    conditionFacts: [],
  };
  const line = (seg: typeof driver) => seg.x.map((x, i) => [x, seg.y[i]] as [number, number]).filter((_, i) => i % 40 === 0);
  return {
    recommended: {
      track: { key: 'paulricard gp', name: 'Circuit Paul Ricard' },
      cars: ['Test car'],
      car: 'Test car',
      cards: [{ areaIndex: 1, title: definition.title, areaName: area.name, priority: definition.priority, difficulty: definition.difficulty, durationMs: definition.durationMs, finding: definition.finding, deltaSeconds: 0.21, thumbnail: { driver: line(driver), reference: line(reference) } }],
      meta,
      reason: null,
    },
    lesson: { definition, evidence, segments: { driver: packSegment(driver), reference: packSegment(reference) }, meta, validation },
  };
}

test('a visitor is sent to log in, and anyone but an Admin gets 404', async ({ browser, page }) => {
  await page.goto('/visual-coaching');
  await expect(page).toHaveURL(/\/login\?next=%2Fvisual-coaching/);
  const user = await signUp(browser, 'User');
  const response = await user.page.goto('/visual-coaching');
  expect(response?.status()).toBe(404);
  expect((await user.page.request.get('/api/visual-coaching/recommended')).status()).toBe(404);
  expect((await user.page.request.get('/api/visual-coaching/lesson?area=0')).status()).toBe(404);
  await user.context.close();
});

test('an Admin plays a steering lesson in the Visual Lesson Player', async ({ browser }) => {
  const { recommended, lesson } = fixtures();
  expect(lesson.validation).toEqual([]);
  const { context, page } = await signUp(browser, 'Admin');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.route('**/api/visual-coaching/recommended**', (route) => route.fulfill({ json: recommended }));
  await page.route('**/api/visual-coaching/lesson**', (route) => route.fulfill({ json: lesson }));

  await page.goto('/visual-coaching');
  await expect(page.getByRole('heading', { name: 'Visual Coaching', level: 1 })).toBeVisible();
  const card = page.getByTestId('lesson-card');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('T1-2');
  await page.getByRole('tab', { name: 'Lesson Library' }).click();
  await expect(page.getByText(visualCoachingEn.laterPhase)).toBeVisible();
  await page.getByRole('tab', { name: 'Recommended Lessons' }).click();

  await card.getByRole('button', { name: 'Play' }).click();
  const timeline = page.getByRole('slider', { name: visualCoachingEn.player.timeline });
  await expect(timeline).toBeVisible();
  const chapters = lesson.definition.chapters;
  await expect(page.getByText(chapters[0].title).first()).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('overview.png') });

  // Playing moves the clock on; pausing holds it
  await page.getByRole('button', { name: visualCoachingEn.player.play, exact: true }).click();
  await expect.poll(async () => Number(await timeline.inputValue())).toBeGreaterThan(300);
  await page.getByRole('button', { name: visualCoachingEn.player.pause, exact: true }).click();
  await page.waitForTimeout(100); // the frame after the pause
  const held = Number(await timeline.inputValue());
  await page.waitForTimeout(400);
  expect(Number(await timeline.inputValue())).toBe(held);

  // Each chapter by its button: the critical moment shows the wheels and the measurement
  const chapterButton = (scene: string) => {
    const index = chapters.findIndex((c) => c.scene === scene);
    return { chapter: chapters[index], button: page.getByRole('button', { name: `${index + 1}. ${chapters[index].title}` }) };
  };
  const { chapter: critical, button: criticalButton } = chapterButton('critical-moment');
  await criticalButton.click();
  await expect.poll(async () => Number(await timeline.inputValue())).toBeGreaterThanOrEqual(critical.startMs);
  // The held frame says so while the lesson plays on through it
  await page.getByRole('button', { name: visualCoachingEn.player.play, exact: true }).click();
  await expect(page.getByText(visualCoachingEn.player.holding)).toBeVisible();
  await page.getByRole('button', { name: visualCoachingEn.player.pause, exact: true }).click();
  await page.screenshot({ path: test.info().outputPath('critical.png') });
  const { chapter: detail, button: detailButton } = chapterButton('technique-detail');
  await detailButton.click();
  await expect.poll(async () => Number(await timeline.inputValue())).toBeGreaterThanOrEqual(detail.startMs);
  await expect(page.getByText(visualCoachingEn.player.steeringChart)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('detail.png') });

  // Keyboard: [ goes back a chapter
  await page.keyboard.press('[');
  await expect.poll(async () => Number(await timeline.inputValue())).toBeLessThan(detail.startMs);

  await page.getByRole('button', { name: visualCoachingEn.player.close }).click();
  await expect(card).toBeVisible();
  expect(errors).toEqual([]);
  await context.close();
});
