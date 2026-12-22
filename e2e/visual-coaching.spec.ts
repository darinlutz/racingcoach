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
import { lessonEvidence } from '../src/lib/visualCoaching/evidence';
import { lessonChannels, validateLesson, type LessonTemplate } from '../src/lib/visualCoaching/lessonSchema';
import { packSegment, type LessonCard, type LessonPayload, type RecommendedResponse } from '../src/lib/visualCoaching/payload';
import { assessTemplates, templateById } from '../src/lib/visualCoaching/templates';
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

// A lap round a 1000 m track with one corner (40-60%), the driver's with steering corrections in it and braking
// earlier (brakeFrom)
function lap(wobble: number, brakeFrom = 0.35): LapSamples {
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
    s.brakes.push(p > brakeFrom && p < 0.42 ? 0.8 : 0);
    s.throttles.push(inCorner && phase < 0.5 ? 0.2 : 1);
    s.gears.push(inCorner ? 3 : 5);
    s.lats.push(43.25 + 0.0014 * Math.sin(2 * Math.PI * p));
    s.lons.push(5.79 + 0.0019 * Math.cos(2 * Math.PI * p));
  }
  return s as unknown as LapSamples;
}

function fixtures(): { recommended: RecommendedResponse; lessons: Map<LessonTemplate, LessonPayload> } {
  const [d, r] = [lap(8, 0.33), lap(0)];
  const range = { startPct: 0.3, endPct: 0.7, lengthM: 1000, origin: originOf(d, 0.3, 0.7) };
  const driver = segmentFromLap(d, 50, { source: 'driver', ...range })!;
  const reference = segmentFromLap(r, 49, { source: 'reference', ...range })!;
  const area = { name: 'T1-2', fromM: 20, toM: 300 };
  const evidence = lessonEvidence(driver, reference, area.fromM, area.toM);
  const meta = {
    driverLap: { id: 1, lapSeconds: 125.4, completedAt: new Date().toISOString(), lapNumber: 4 },
    reference: { id: 'test-reference', driver: 'Test Expert', lapSeconds: 122.3, provider: 'vrs', resampled: true },
    comparability: 'moderatelyComparable' as const,
    conditionFacts: [],
  };
  const line = (seg: typeof driver) => seg.x.map((x, i) => [x, seg.y[i]] as [number, number]).filter((_, i) => i % 40 === 0);
  const thumbnail = { driver: line(driver), reference: line(reference) };
  const lessons = new Map<LessonTemplate, LessonPayload>();
  const library: LessonCard[] = [];
  assessTemplates(evidence).forEach((assessment, i) => {
    const definition = templateById(assessment.template).build({
      driver, reference, evidence, area,
      track: { key: 'paulricard gp', name: 'Circuit Paul Ricard' },
      car: 'Test car', driverLapId: 1, referenceId: 'test-reference', text: visualCoachingEn.lesson, units: 'metric', locale: 'en-US',
    });
    const validation = validateLesson(definition, {
      evidenceIds: new Set(evidence.map((e) => e.id)),
      channels: { driver: lessonChannels(driver), reference: lessonChannels(reference) },
      maxSeconds: Math.max(driver.seconds, reference.seconds),
    });
    lessons.set(assessment.template, { definition, evidence, segments: { driver: packSegment(driver), reference: packSegment(reference) }, meta, validation });
    library.push({
      areaIndex: 1, template: assessment.template, recommended: i === 0, strength: assessment.strength, title: definition.title, areaName: area.name,
      priority: definition.priority, difficulty: definition.difficulty, durationMs: definition.durationMs, finding: definition.finding, deltaSeconds: 0.21, thumbnail,
    });
  });
  return {
    recommended: {
      track: { key: 'paulricard gp', name: 'Circuit Paul Ricard' },
      cars: ['Test car'],
      car: 'Test car',
      cards: library.filter((c) => c.recommended),
      library,
      meta,
      reason: null,
    },
    lessons,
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

// The lesson route answers the ?template= asked for
async function routeLessons(page: import('@playwright/test').Page, recommended: RecommendedResponse, lessons: Map<LessonTemplate, LessonPayload>) {
  await page.route('**/api/visual-coaching/recommended**', (route) => route.fulfill({ json: recommended }));
  await page.route('**/api/visual-coaching/lesson**', (route) => {
    const template = new URL(route.request().url()).searchParams.get('template') as LessonTemplate;
    const lesson = lessons.get(template);
    return lesson ? route.fulfill({ json: lesson }) : route.fulfill({ status: 404, json: { reason: 'noTemplate' } });
  });
}

test('every template makes a valid lesson of the synthetic corner', () => {
  const { recommended, lessons } = fixtures();
  expect([...lessons.keys()]).toEqual(expect.arrayContaining(['steering-comparison', 'brake-throttle-comparison', 'corner-time-loss']));
  for (const lesson of lessons.values()) expect(lesson.validation).toEqual([]);
  expect(recommended.cards).toHaveLength(1);
});

test('an Admin plays the recommended lesson in the Visual Lesson Player', async ({ browser }) => {
  const { recommended, lessons } = fixtures();
  const lesson = lessons.get(recommended.cards[0].template)!;
  const { context, page } = await signUp(browser, 'Admin');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await routeLessons(page, recommended, lessons);

  await page.goto('/visual-coaching');
  await expect(page.getByRole('heading', { name: 'Visual Coaching', level: 1 })).toBeVisible();
  const card = page.getByTestId('lesson-card');
  await expect(card).toHaveCount(1);
  await expect(card).toContainText('T1-2');
  await page.getByRole('tab', { name: 'My Progress' }).click();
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
  for (const channel of lesson.definition.charts) await expect(page.getByTestId(`chart-${channel}`)).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('detail.png') });

  // Keyboard: [ goes back a chapter
  await page.keyboard.press('[');
  await expect.poll(async () => Number(await timeline.inputValue())).toBeLessThan(detail.startMs);

  await page.getByRole('button', { name: visualCoachingEn.player.close }).click();
  await expect(card).toBeVisible();
  expect(errors).toEqual([]);
  await context.close();
});

test('the Lesson Library filters by lesson type and plays a brake and throttle lesson', async ({ browser }) => {
  const { recommended, lessons } = fixtures();
  const { context, page } = await signUp(browser, 'Admin');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await routeLessons(page, recommended, lessons);

  await page.goto('/visual-coaching');
  await page.getByRole('tab', { name: 'Lesson Library' }).click();
  const cards = page.getByTestId('lesson-card');
  await expect(cards).toHaveCount(lessons.size);
  await expect(page.getByTestId('recommended-badge')).toHaveCount(1);
  await expect(page.getByText(visualCoachingEn.library.count.replace('{count}', String(lessons.size)))).toBeVisible();

  await page.getByTestId('library-type').selectOption('brake-throttle-comparison');
  await expect(cards).toHaveCount(1);
  const lesson = lessons.get('brake-throttle-comparison')!;
  await cards.first().getByRole('button', { name: 'Play' }).click();
  await expect(page.getByRole('slider', { name: visualCoachingEn.player.timeline })).toBeVisible();
  const critical = lesson.definition.chapters.findIndex((c) => c.scene === 'critical-moment');
  await page.getByRole('button', { name: `${critical + 1}. ${lesson.definition.chapters[critical].title}` }).click();
  await expect(page.getByTestId('pedals-driver')).toBeVisible();
  await expect(page.getByTestId('chart-brake')).toBeVisible();
  // The brakepoint is said against the reference's, never as a place on the track
  await expect(page.getByTestId('measurements')).toContainText('earlier than the reference');
  await page.screenshot({ path: test.info().outputPath('brake-throttle.png') });
  await page.getByRole('button', { name: visualCoachingEn.player.close }).click();
  await expect(page.getByTestId('library-type')).toBeVisible();
  expect(errors).toEqual([]);
  await context.close();
});

test('the AI Lessons tab asks the Visual Lesson Generator for a lesson and plays it when it’s written', async ({ browser }) => {
  const { recommended, lessons } = fixtures();
  const { context, page } = await signUp(browser, 'Admin');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));

  // The real routes first: the Admin's list is empty (the table is created on first use), anyone else gets 404
  const list = await page.request.get('/api/visual-coaching/generated?track=paulricard%20gp');
  expect(list.status()).toBe(200);
  expect((await list.json()).lessons).toEqual([]);
  const user = await signUp(browser, 'User');
  expect((await user.page.request.post('/api/visual-coaching/generate', { data: { area: 0 } })).status()).toBe(404);
  expect((await user.page.request.get('/api/visual-coaching/generated/1')).status()).toBe(404);
  await user.context.close();

  // Then the generator's answers, built here: queued, then written, as the background job does
  await routeLessons(page, recommended, lessons);
  const written = lessons.get('brake-throttle-comparison')!;
  const summary = {
    id: 7, error: null, areaIndex: 0, areaName: 'T1-2', requestedTemplate: null, template: 'brake-throttle-comparison' as const,
    title: 'Brake later into T1-2', rationale: 'You brake earlier than the reference lap here.', priority: 'high' as const,
    difficulty: 'developing' as const, durationMs: written.definition.durationMs, createdAt: new Date().toISOString(), completedAt: null,
  };
  let state: 'none' | 'queued' | 'ready' = 'none';
  let polls = 0;
  let asked: unknown = null;
  await page.route('**/api/visual-coaching/generated?**', (route) => {
    if (state === 'queued' && ++polls >= 2) state = 'ready';
    const lessonsNow = state === 'none' ? [] : [{ ...summary, status: state === 'ready' ? 'ready' : 'queued', completedAt: state === 'ready' ? summary.createdAt : null }];
    return route.fulfill({ json: { lessons: lessonsNow } });
  });
  await page.route('**/api/visual-coaching/generate', (route) => {
    asked = route.request().postDataJSON();
    state = 'queued';
    return route.fulfill({ status: 202, json: { lesson: { ...summary, status: 'queued' }, reused: false } });
  });
  await page.route('**/api/visual-coaching/generated/7', (route) =>
    route.fulfill({ json: { ...written, definition: { ...written.definition, title: summary.title }, generated: { id: 7, rationale: summary.rationale, createdAt: summary.createdAt } } })
  );

  await page.goto('/visual-coaching');
  await page.getByRole('tab', { name: visualCoachingEn.tabs.ai }).click();
  await expect(page.getByText(visualCoachingEn.generator.empty)).toBeVisible();
  await page.getByTestId('generator-type').selectOption('brake-throttle-comparison');
  const corner = Number(await page.getByTestId('generator-corner').inputValue());
  await page.getByTestId('generate-lesson').click();
  await expect.poll(() => asked).not.toBeNull();
  expect(asked).toEqual({ track: 'paulricard gp', car: recommended.car, area: corner, template: 'brake-throttle-comparison' });
  const item = page.getByTestId('ai-lesson');
  await expect(item).toHaveAttribute('data-status', 'queued');
  await expect(item).toHaveAttribute('data-status', 'ready', { timeout: 15_000 });
  await item.getByTestId('play-ai-lesson').click();
  await expect(page.getByRole('heading', { name: summary.title })).toBeVisible();
  await expect(page.getByTestId('generated-lesson')).toContainText(summary.rationale);
  await page.screenshot({ path: test.info().outputPath('ai-lesson.png') });
  expect(errors).toEqual([]);
  await context.close();
});
