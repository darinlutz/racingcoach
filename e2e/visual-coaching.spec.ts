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
import { mp3DurationMs, retimeLesson, type NarrationClip } from '../src/lib/visualCoaching/narration';
import type { LapSamples } from '../src/lib/lapData';

let db: pg.Client;
test.beforeAll(async () => {
  db = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL });
  await db.connect();
});
test.afterAll(async () => {
  await db?.end();
});

async function signUp(browser: Browser, role: 'Admin' | 'User', membership: 'Bronze' | 'Silver' | 'Gold' = 'Bronze') {
  const email = `visual-${randomUUID()}@example.test`;
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  await page.goto('/cookies');
  await page.getByRole('button', { name: 'Reject All' }).first().click();
  const response = await page.request.post('/api/auth/signup', {
    data: { userName: 'Visual Driver', emailAddress: email, password: 'correct-horse-9', preferredLanguage: 'en', acceptedPolicies: POLICY_VERSIONS },
  });
  expect(response.status()).toBe(201);
  await db.query('UPDATE racingcoach."Users" SET role = $2, membership_level = $3, email_verified_at = now() WHERE email_address = $1', [email, role, membership]);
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

test('a visitor is sent to log in, Bronze and Silver members get 404', async ({ browser, page }) => {
  await page.goto('/visual-coaching');
  await expect(page).toHaveURL(/\/login\?next=%2Fvisual-coaching/);
  for (const level of ['Bronze', 'Silver'] as const) {
    const user = await signUp(browser, 'User', level);
    const response = await user.page.goto('/visual-coaching');
    expect(response?.status()).toBe(404);
    await expect(user.page.getByRole('link', { name: 'Visual Coaching' })).toHaveCount(0);
    expect((await user.page.request.get('/api/visual-coaching/recommended')).status()).toBe(404);
    expect((await user.page.request.get('/api/visual-coaching/lesson?area=0')).status()).toBe(404);
    await user.context.close();
  }
});

test('a Gold member gets the page and its routes, but never the Admin preview badge, the teaching levels or the Library', async ({ browser }) => {
  const gold = await signUp(browser, 'User', 'Gold');
  const response = await gold.page.goto('/visual-coaching');
  expect(response?.status()).toBe(200);
  await expect(gold.page.getByRole('heading', { name: 'Visual Coaching', level: 1 })).toBeVisible();
  await expect(gold.page.getByText('Admin preview')).toHaveCount(0);
  expect((await gold.page.request.get('/api/visual-coaching/progress')).status()).toBe(200);
  expect((await gold.page.request.get('/api/visual-coaching/levels')).status()).toBe(200);
  expect((await gold.page.request.put('/api/visual-coaching/levels', { data: { levels: { foundation: 1, developing: 3, intermediate: 5, advanced: 7, expert: 8.5 } } })).status()).toBe(403);
  expect((await gold.page.request.get('/api/admin/expert-references')).status()).toBe(404);
  await gold.page.getByRole('tab', { name: 'My Progress' }).click();
  await expect(gold.page.getByText('Teaching levels')).toHaveCount(0);
  await gold.context.close();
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
  // Phase 6: My Progress with no practice or lessons yet, and the teaching level unknown without a Driver Rating
  await expect(page.getByText(visualCoachingEn.progress.noPractice)).toBeVisible();
  await expect(page.getByTestId('teaching-level')).toHaveText('—');
  await page.getByRole('tab', { name: 'Saved Lessons' }).click();
  await expect(page.getByText(visualCoachingEn.progress.savedNone)).toBeVisible();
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

// A playable MP3 of silence: MPEG-1 layer III frames (128 kbps, 44.1 kHz) with empty side information
function silentMp3(frames: number): Buffer {
  const frame = Buffer.alloc(417);
  frame.set([0xff, 0xfb, 0x90, 0x00]);
  return Buffer.concat(Array.from({ length: frames }, () => frame));
}

const audioState = (page: import('@playwright/test').Page) =>
  page.evaluate(() => {
    const a = document.querySelector('[data-testid="visual-lesson-player"] audio') as HTMLAudioElement | null;
    return a ? { src: a.src, paused: a.paused, time: a.currentTime, rate: a.playbackRate } : null;
  });

test('a narrated lesson: the voice follows the lesson’s clock, pauses with it and turns off', async ({ browser }) => {
  const { recommended, lessons } = fixtures();
  const template = recommended.cards[0].template;
  const built = lessons.get(template)!;
  const source = { kind: 'template' as const, trackKey: 'paulricard gp', car: 'Test car', areaIndex: 1, lapId: 1, template };
  const lesson: LessonPayload = { ...built, source };
  const mp3 = silentMp3(150);
  const durationMs = mp3DurationMs(mp3)!;
  // Every segment's clip is the same silent audio, longer than most windows, so the lesson is retimed around it
  const durations = new Map(built.definition.narration.map((n) => [n.id, durationMs]));
  const definition = retimeLesson(built.definition, durations);
  const clips: NarrationClip[] = definition.narration.map((n, k) => ({
    segmentId: n.id, url: `/api/visual-coaching/narration/audio/${100 + k}`, startMs: n.startMs, durationMs, words: [], alignment: 'estimated',
  }));
  const { context, page } = await signUp(browser, 'Admin');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await routeLessons(page, recommended, new Map([[template, lesson]]));
  let asked: unknown = null;
  await page.route('**/api/visual-coaching/narration', (route) => {
    asked = route.request().postDataJSON();
    return route.fulfill({ json: { definition, clips, missing: [], provider: 'chirp' } });
  });
  // Served like the real route: range requests answered, so the browser can seek into a clip
  await page.route('**/api/visual-coaching/narration/audio/**', (route) => {
    const m = route.request().headers()['range']?.match(/^bytes=(\d+)-(\d*)$/);
    if (!m) return route.fulfill({ status: 200, headers: { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes' }, body: mp3 });
    const start = Number(m[1]);
    const end = m[2] ? Math.min(Number(m[2]), mp3.length - 1) : mp3.length - 1;
    return route.fulfill({
      status: 206,
      headers: { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${mp3.length}` },
      body: mp3.subarray(start, end + 1),
    });
  });

  await page.goto('/visual-coaching');
  await page.getByTestId('lesson-card').getByRole('button', { name: 'Play' }).click();
  await expect(page.getByTestId('narration-status')).toContainText(visualCoachingEn.player.narration.ready);
  await expect(page.getByTestId('narration-status')).toContainText(visualCoachingEn.player.narration.estimated);
  expect(asked).toEqual({ source });
  const timeline = page.getByRole('slider', { name: visualCoachingEn.player.timeline });
  await expect(timeline).toHaveAttribute('max', String(definition.durationMs));

  // Into the first clip: it plays from where the clock is
  await timeline.fill(String(clips[0].startMs + 200));
  await page.getByRole('button', { name: visualCoachingEn.player.play, exact: true }).click();
  await expect.poll(async () => (await audioState(page))?.paused).toBe(false);
  expect((await audioState(page))!.src).toMatch(/\/audio\/100$/);
  // The voice is where the lesson's clock is in the clip (the seek can land a frame after play starts)
  await expect.poll(async () => {
    const audio = (await audioState(page))!;
    const clockMs = Number(await timeline.inputValue()) - clips[0].startMs;
    return audio.time >= 0.1 && Math.abs(audio.time * 1000 - clockMs) < 400;
  }).toBe(true);

  // Pausing the lesson pauses the voice
  await page.getByRole('button', { name: visualCoachingEn.player.pause, exact: true }).click();
  await expect.poll(async () => (await audioState(page))?.paused).toBe(true);

  // Speed follows the lesson
  await page.getByTestId('playback-rate').selectOption('1.5');
  await page.getByRole('button', { name: visualCoachingEn.player.play, exact: true }).click();
  await expect.poll(async () => (await audioState(page))?.rate).toBe(1.5);

  // Narration off: quiet at once, the lesson plays on with its captions
  await page.getByTestId('narration-toggle').click();
  await expect.poll(async () => (await audioState(page))?.paused).toBe(true);
  const before = Number(await timeline.inputValue());
  await expect.poll(async () => Number(await timeline.inputValue())).toBeGreaterThan(before + 200);
  await expect(page.getByTestId('caption')).toBeVisible();
  expect(errors).toEqual([]);
  await context.close();
});

test('a lesson whose narration can’t be made plays with captions only', async ({ browser }) => {
  const { recommended, lessons } = fixtures();
  const template = recommended.cards[0].template;
  const lesson: LessonPayload = { ...lessons.get(template)!, source: { kind: 'template', trackKey: 'paulricard gp', car: 'Test car', areaIndex: 1, lapId: 1, template } };
  const { context, page } = await signUp(browser, 'Admin');
  await routeLessons(page, recommended, new Map([[template, lesson]]));
  await page.route('**/api/visual-coaching/narration', (route) => route.fulfill({ status: 502, json: { error: 'Failed to narrate the lesson' } }));
  await page.goto('/visual-coaching');
  await page.getByTestId('lesson-card').getByRole('button', { name: 'Play' }).click();
  await expect(page.getByTestId('narration-status')).toContainText(visualCoachingEn.player.narration.failed);
  const timeline = page.getByRole('slider', { name: visualCoachingEn.player.timeline });
  await expect(timeline).toHaveAttribute('max', String(lesson.definition.durationMs));
  await page.getByRole('button', { name: visualCoachingEn.player.play, exact: true }).click();
  await expect.poll(async () => Number(await timeline.inputValue())).toBeGreaterThan(300);
  await expect(page.getByTestId('caption')).toBeVisible();
  // The real route: a narration request for a lesson that doesn't exist is refused, never spoken
  const refused = await page.request.post('/api/visual-coaching/narration', { data: { source: { kind: 'generated', id: 999999 } } });
  expect(refused.status()).toBe(404);
  const bad = await page.request.post('/api/visual-coaching/narration', { data: { text: 'Say anything I like' } });
  expect(bad.status()).toBe(400);
  expect((await page.request.get('/api/visual-coaching/narration/audio/1')).status()).toBe(404);
  await context.close();
});

// Phase 5: the Coach. The route's answers are given here (the AI isn't called in tests), so these test that the page
// sends the right request and runs the commands it gets through the player; scripts/visual-coaching.test.mjs tests
// which commands are allowed and the quick requests.
function withSources(recommended: RecommendedResponse, lessons: Map<LessonTemplate, LessonPayload>) {
  const out = new Map<LessonTemplate, LessonPayload>();
  for (const [template, l] of lessons) out.set(template, { ...l, source: { kind: 'template', trackKey: 'paulricard gp', car: 'Test car', areaIndex: 1, lapId: 1, template } });
  return out;
}

test('the Coach drives the player: slower, only the expert, a chapter and a chart, and a question pauses it', async ({ browser }) => {
  const { recommended, lessons: built } = fixtures();
  const lessons = withSources(recommended, built);
  const template = recommended.cards[0].template;
  const lesson = lessons.get(template)!;
  const chapters = lesson.definition.chapters;
  const { context, page } = await signUp(browser, 'Admin');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await routeLessons(page, recommended, lessons);
  await page.route('**/api/visual-coaching/narration', (route) => route.fulfill({ status: 502, json: { error: 'no narration in tests' } }));
  const sent: Record<string, unknown>[] = [];
  await page.route('**/api/visual-coaching/coach', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    sent.push(body);
    const answers: Record<string, unknown> = {
      'Slow it down': { reply: 'Slowed to 0.75×.', commands: [{ type: 'setSpeed', rate: 0.75 }], audio: null, handled: 'quick' },
      'Show me only the expert': { reply: 'Showing only the reference lap.', commands: [{ type: 'showOnly', target: 'reference' }], audio: null, handled: 'quick' },
      'Explain this': {
        reply: 'Watch how the reference keeps the wheel steady through the corner.',
        commands: [{ type: 'seekChapter', chapter: chapters[2].id }, { type: 'emphasizeChannel', channel: lesson.definition.charts[0] }],
        audio: null,
        handled: 'ai',
      },
      'Why is that faster?': { reply: 'You carry less steering correction, so the car settles sooner.', commands: [], audio: null, handled: 'ai' },
    };
    return route.fulfill({ json: answers[body.message as string] ?? { reply: 'Done.', commands: [], audio: null, handled: 'ai' } });
  });

  await page.goto('/visual-coaching');
  await expect(page.getByTestId('coach-panel')).toBeVisible();
  await page.getByTestId('lesson-card').getByRole('button', { name: 'Play' }).click();
  const timeline = page.getByRole('slider', { name: visualCoachingEn.player.timeline });
  await expect(timeline).toBeVisible();
  const input = page.getByTestId('coach-input');

  await input.fill('Slow it down');
  await page.getByTestId('coach-send').click();
  await expect(page.getByTestId('coach-reply').last()).toHaveText('Slowed to 0.75×.');
  await expect(page.getByTestId('playback-rate')).toHaveValue('0.75');
  // The page names the lesson and where it is, never its text
  expect(sent[0].lesson).toMatchObject({ source: lesson.source, narrated: false, rate: 1, playing: false });
  expect(Object.keys(sent[0].lesson as object).sort()).toEqual(['ms', 'narrated', 'playing', 'rate', 'source']);

  await input.fill('Show me only the expert');
  await page.getByTestId('coach-send').click();
  await expect(page.getByTestId('coach-reply').last()).toHaveText('Showing only the reference lap.');
  await page.getByText(visualCoachingEn.player.show, { exact: true }).click();
  await expect(page.getByLabel(visualCoachingEn.player.layers.driver)).not.toBeChecked();
  await expect(page.getByLabel(visualCoachingEn.player.layers.reference)).toBeChecked();

  await input.fill('Explain this');
  await page.getByTestId('coach-send').click();
  await expect(page.getByTestId('coach-reply').last()).toContainText('reference keeps the wheel steady');
  await expect.poll(async () => Number(await timeline.inputValue())).toBeGreaterThanOrEqual(chapters[2].startMs);

  // A question while the lesson plays pauses it, and it stays paused until asked
  await page.getByRole('button', { name: visualCoachingEn.player.play, exact: true }).click();
  await expect(page.getByRole('button', { name: visualCoachingEn.player.pause, exact: true })).toBeVisible();
  await input.fill('Why is that faster?');
  await page.getByTestId('coach-send').click();
  await expect(page.getByTestId('coach-paused')).toBeVisible();
  const held = Number(await timeline.inputValue());
  await page.waitForTimeout(400);
  expect(Number(await timeline.inputValue())).toBe(held);
  // The Coach is told where the lesson was when the question was asked
  expect(sent.at(-1)?.lesson).toMatchObject({ playing: true });
  await page.getByRole('button', { name: visualCoachingEn.player.play, exact: true }).click();
  await expect(page.getByTestId('coach-paused')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('coach.png') });
  expect(errors).toEqual([]);
  await context.close();
});

test('the Coach opens the lesson it names, playing, and filters the Lesson Library', async ({ browser }) => {
  const { recommended, lessons: built } = fixtures();
  const lessons = withSources(recommended, built);
  const brake = recommended.library.find((c) => c.template === 'brake-throttle-comparison')!;
  const { context, page } = await signUp(browser, 'Admin');
  await routeLessons(page, recommended, lessons);
  await page.route('**/api/visual-coaching/narration', (route) => route.fulfill({ status: 502, json: { error: 'no narration in tests' } }));
  await page.route('**/api/visual-coaching/coach', async (route) => {
    const body = route.request().postDataJSON() as { message: string; lesson: unknown };
    if (body.message === 'Show me the braking lessons') {
      return route.fulfill({ json: { reply: 'Here are the braking lessons.', commands: [{ type: 'showLibrary', areaIndex: 1, template: 'brake-throttle-comparison' }], audio: null, handled: 'ai' } });
    }
    expect(body.lesson).toBeNull();
    return route.fulfill({ json: { reply: 'Here is how you release the brake.', commands: [{ type: 'openLesson', lesson: `1:${brake.template}` }], audio: null, handled: 'ai' } });
  });
  await page.goto('/visual-coaching');
  await page.getByTestId('coach-input').fill('Show me the braking lessons');
  await page.getByTestId('coach-send').click();
  await expect(page.getByRole('tab', { name: visualCoachingEn.tabs.library })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('library-type')).toHaveValue('brake-throttle-comparison');

  await page.getByTestId('coach-input').fill('Show me how I should release the brake');
  await page.getByTestId('coach-send').click();
  const timeline = page.getByRole('slider', { name: visualCoachingEn.player.timeline });
  await expect(timeline).toBeVisible();
  await expect(page.getByRole('heading', { name: lessons.get(brake.template)!.definition.title })).toBeVisible();
  await expect.poll(async () => Number(await timeline.inputValue())).toBeGreaterThan(300);
  await context.close();
});

test('the Coach’s real routes: Gold members and Admins only, a request checked before anything else', async ({ browser }) => {
  const user = await signUp(browser, 'User');
  expect((await user.page.request.post('/api/visual-coaching/coach', { data: { message: 'pause' } })).status()).toBe(404);
  expect((await user.page.request.post('/api/visual-coaching/coach/voice', { data: 'x' })).status()).toBe(404);
  await user.context.close();
  const admin = await signUp(browser, 'Admin');
  expect((await admin.page.request.post('/api/visual-coaching/coach', { data: { message: '' } })).status()).toBe(400);
  expect((await admin.page.request.post('/api/visual-coaching/coach', { data: { message: 'x'.repeat(301) } })).status()).toBe(400);
  const bad = await admin.page.request.post('/api/visual-coaching/coach', { data: { message: 'pause', lesson: { source: { kind: 'template', definition: { title: 'mine' } } } } });
  expect(bad.status()).toBe(400);
  const gone = await admin.page.request.post('/api/visual-coaching/coach', { data: { message: 'pause', lesson: { source: { kind: 'generated', id: 999999 } } } });
  expect(gone.status()).toBe(404);
  const notWav = await admin.page.request.post('/api/visual-coaching/coach/voice', { headers: { 'Content-Type': 'audio/wav' }, data: Buffer.from('not a wav file') });
  expect([400, 403]).toContain(notWav.status());
  await admin.context.close();
});

test('the Visual Coaching admin area: Admins only; turning a level on lets its members in, and the AI lesson limit is said', async ({ browser }) => {
  const silver = await signUp(browser, 'User', 'Silver');
  expect((await silver.page.goto('/admin/visual-coaching'))?.status()).toBe(404);
  expect((await silver.page.request.get('/api/admin/visual-coaching')).status()).toBe(404);
  expect((await silver.page.request.get('/api/admin/visual-coaching/lessons')).status()).toBe(404);

  const admin = await signUp(browser, 'Admin');
  await admin.page.goto('/admin/visual-coaching');
  await expect(admin.page.getByRole('heading', { name: 'Visual Coaching', level: 1 })).toBeVisible();
  await expect(admin.page.getByText('AI lessons', { exact: true }).first()).toBeVisible();
  await admin.page.getByRole('tab', { name: 'Lesson Inspector' }).click();
  await expect(admin.page.getByText('The newest AI lessons')).toBeVisible();
  await admin.page.getByRole('tab', { name: 'Templates' }).click();
  await expect(admin.page.getByRole('switch', { name: 'Trail braking' })).toHaveAttribute('aria-checked', 'true');

  // Silver on, with no AI lessons a month
  await admin.page.getByRole('tab', { name: 'Entitlements' }).click();
  await admin.page.getByRole('checkbox', { name: 'Silver Access' }).check();
  await admin.page.getByRole('checkbox', { name: 'Silver AI Lessons' }).check();
  await admin.page.getByRole('spinbutton', { name: 'Silver AI lessons a month' }).fill('0');
  await admin.page.getByRole('button', { name: 'Save' }).click();
  await expect(admin.page.getByText('Saved.')).toBeVisible();
  try {
    expect((await silver.page.goto('/visual-coaching'))?.status()).toBe(200);
    const refused = await silver.page.request.post('/api/visual-coaching/generate', { data: { area: 0, track: 'nowhere gp' } });
    // No laps at a made-up track answers before the limit (404); the limit itself is checked in the unit and database tests
    expect([404, 429]).toContain(refused.status());
    // An invalid save is refused with the fields named
    const bad = await admin.page.request.put('/api/admin/visual-coaching', { data: { settings: { levels: {} } } });
    expect(bad.status()).toBe(400);
  } finally {
    await admin.page.getByRole('button', { name: 'Restore defaults' }).click();
    await admin.page.getByRole('button', { name: 'Save' }).click();
    await expect(admin.page.getByText('Saved.')).toBeVisible();
  }
  expect((await silver.page.goto('/visual-coaching'))?.status()).toBe(404);
  await silver.context.close();
  await admin.context.close();
});
