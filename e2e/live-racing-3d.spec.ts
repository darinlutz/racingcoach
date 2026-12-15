// The Live Racing page's 3D map, in a real browser: npm run test:e2e (playwright.config.ts has the database it needs)
//
// The live drivers and the track's map are answered by the test (page.route), so no collector is needed. The map's
// picker is 3D, Track map, Circle, with 3D picked by default: the track's 3D Virtual Circuit (three.js), or, for a
// track without one (a made-up circular track), the track map with a note. The choice is kept for the next visit.

import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { POLICY_VERSIONS } from '../src/lib/policyVersions';

const CENTER = [45.62, 9.28];
const OUTLINE = Array.from({ length: 500 }, (_, i) => {
  const a = (2 * Math.PI * i) / 500;
  return [CENTER[0] + 0.0045 * Math.sin(a), CENTER[1] + (0.0045 * Math.cos(a)) / Math.cos((CENTER[0] * Math.PI) / 180)];
});
const ROAD_ATLANTA = JSON.parse(readFileSync(new URL('../scripts/fixtures/road-atlanta-outline.json', import.meta.url), 'utf8'));

function driver(trackKey: string, track: string) {
  const cars = Array.from({ length: 6 }, (_, idx) => ({
    idx,
    pct: (0.1 + idx * 0.04) % 1,
    rate: 0.011,
    lap: 3,
    position: idx + 1,
    onPitRoad: idx === 5,
    details: { idx, name: `Driver ${idx}`, number: String(idx + 10), car: 'Ferrari 296 GT3', carClass: 'GT3', classColor: '#ffda59', countryCode: null, carPath: 'ferrari296gt3' },
  }));
  return {
    userId: 1,
    driver: 'Test Driver',
    isMe: true,
    ageMs: 200,
    offline: false,
    hasApproximateOutline: false,
    track,
    trackKey,
    car: 'Ferrari 296 GT3',
    sessionType: 'Practice',
    onTrack: true,
    onPitRoad: false,
    lap: 3,
    pct: 0.1,
    speed: 50,
    gear: 4,
    position: 1,
    field: { subSessionId: 99, myCarIdx: 0, cars },
    inputs: null,
    weatherTrend: null,
    eventSeq: 0,
    radio: [],
    radioSeq: 0,
  };
}

test('the 3D map is the virtual circuit, picked by default, and the track map stands in without one', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const signup = await page.request.post('/api/auth/signup', {
    data: { userName: 'Live 3D Viewer', emailAddress: `live3d-${randomUUID()}@example.test`, password: 'correct-horse-9', preferredLanguage: 'en', acceptedPolicies: POLICY_VERSIONS },
  });
  expect(signup.status()).toBe(201);

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let live = driver('testring', 'Test Ring');
  await page.route(/\/api\/live(\?.*)?$/, (route) => route.fulfill({ json: { drivers: [live] } }));
  await page.route(/\/api\/live\/outline/, (route) => {
    const roadAtlanta = route.request().url().includes('roadatlanta');
    return route.fulfill({
      json: {
        track: roadAtlanta
          ? { name: 'Road Atlanta (Full Course)', lengthFeet: ROAD_ATLANTA.lengthFeet, outline: { kind: 'latlon', points: ROAD_ATLANTA.points }, areas: [], approximate: false }
          : { name: 'Test Ring', lengthFeet: 9200, outline: { kind: 'latlon', points: OUTLINE }, areas: [{ name: 'T1', start: 0.2, end: 0.28 }], approximate: false },
      },
    });
  });
  await page.route(/\/api\/live\/cameras/, (route) => route.fulfill({ json: { cameras: null } }));

  await page.goto('/live-racing');
  const picker = page.getByTestId('map-view-picker');
  await expect(picker).toBeVisible({ timeout: 30_000 });
  await expect(picker.getByRole('radio')).toHaveText(['3D', 'Track map', 'Circle']);
  await expect(picker.getByRole('radio', { name: '3D' })).toHaveAttribute('aria-checked', 'true');
  // No circuit for the made-up track: the track map, with a note
  await expect(page.getByText('There\'s no 3D circuit for this track yet')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('live-virtual-circuit')).toHaveCount(0);
  // The session's flags say whose they are by name, not "You"
  await expect(page.getByText('You’s flags')).toHaveCount(0);

  // At a track with a circuit, the 3D Virtual Circuit draws it
  live = driver('roadatlanta full', 'Road Atlanta (Full Course)');
  await page.reload();
  const scene = page.getByTestId('live-virtual-circuit');
  await expect(scene.locator('canvas').first()).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(1500);
  await scene.screenshot({ path: test.info().outputPath('live-virtual-circuit.png') });

  // The choice is kept
  await picker.getByRole('radio', { name: 'Circle' }).click();
  await page.reload();
  await expect(page.getByTestId('map-view-picker').getByRole('radio', { name: 'Circle' })).toHaveAttribute('aria-checked', 'true', { timeout: 30_000 });
  await expect(page.getByTestId('live-virtual-circuit')).toHaveCount(0);
  live = driver('testring', 'Test Ring');
  await page.reload();
  const marker = page.locator('svg g').filter({ has: page.locator('circle[stroke="#ef4444"]') });
  await expect(marker.locator('circle[stroke="#ef4444"]')).toBeVisible({ timeout: 30_000 });
  await expect(marker.locator('text')).toHaveText('DRI');

  // The public Tracks tab offers the same four views without the editing controls.
  await page.route(/\/api\/tracks$/, (route) => route.fulfill({ json: {
    tracks: [{ id: 1, key: 'testring', name: 'Test Ring', category: 'Road Course', areas: [] },
      { id: 2, key: 'default', name: 'Default Track', category: 'Road Course', areas: [] }],
    calibrated3d: [1], customCameraTracks: [1],
  } }));
  await page.goto('/cars-tracks?tab=tracks');
  await expect(page.getByRole('button', { name: 'View 3D Track' })).toHaveCount(1);
  await page.getByRole('button', { name: 'View 3D Track' }).click();
  await expect(page.getByTestId('camera-quad-preview').locator('canvas')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('camera-quad-preview').getByRole('button')).toHaveCount(4);
  await page.getByRole('region', { name: 'Test Ring - View 3D Track' }).getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('camera-quad-preview')).toHaveCount(0);
  expect(errors).toEqual([]);
  await context.close();
});
