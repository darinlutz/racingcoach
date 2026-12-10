// The Live Racing page's 3D map, in a real browser: npm run test:e2e (playwright.config.ts has the database it needs)
//
// The live drivers and the track's map are answered by the test (page.route), so no collector is needed: one driver
// and a small field on a made-up circular track with a hill. Picking 3D draws the deck.gl map (WebGL) without errors,
// with the hill (the outline's altitudes), keeps the choice for the next visit, and Follow chases the driver's car.

import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { POLICY_VERSIONS } from '../src/lib/policyVersions';

const CENTER = [45.62, 9.28];
// A 40 m hill over the first half of the lap
const ALTS = Array.from({ length: 500 }, (_, i) => 300 + 40 * (i < 250 ? i / 250 : (500 - i) / 250));
const OUTLINE = Array.from({ length: 500 }, (_, i) => {
  const a = (2 * Math.PI * i) / 500;
  return [CENTER[0] + 0.0045 * Math.sin(a), CENTER[1] + (0.0045 * Math.cos(a)) / Math.cos((CENTER[0] * Math.PI) / 180)];
});

function driver(ageMs: number) {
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
    ageMs,
    offline: false,
    hasApproximateOutline: false,
    track: 'Test Ring',
    trackKey: 'testring',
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

test('the 3D map draws the track and cars, and is kept for the next visit', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const signup = await page.request.post('/api/auth/signup', {
    data: { userName: 'Live 3D Viewer', emailAddress: `live3d-${randomUUID()}@example.test`, password: 'correct-horse-9', preferredLanguage: 'en', acceptedPolicies: POLICY_VERSIONS },
  });
  expect(signup.status()).toBe(201);

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const modelLookups: string[] = [];
  const cameraLookups: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/car-models?')) modelLookups.push(request.url());
    if (request.url().includes('/api/live/cameras?')) cameraLookups.push(request.url());
  });
  await page.route(/\/api\/live(\?.*)?$/, (route) => route.fulfill({ json: { drivers: [driver(200)] } }));
  await page.route(/\/api\/live\/outline/, (route) =>
    route.fulfill({
      json: {
        track: {
          name: 'Test Ring',
          lengthFeet: 9200,
          outline: { kind: 'latlon', points: OUTLINE, alts: ALTS },
          areas: [{ name: 'T1', start: 0.2, end: 0.28 }],
          approximate: false,
        },
      },
    })
  );

  await page.goto('/live-racing');
  const picker = page.getByTestId('map-view-picker');
  await expect(picker).toBeVisible({ timeout: 30_000 });
  await picker.getByRole('radio', { name: '3D' }).click();
  const map = page.getByTestId('live-map-3d');
  await expect(map.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  // Further out than true size, the caption says how much larger the cars are drawn
  await expect(map).toContainText('real size');
  // The hill, drawn at real height by default (the units are the account's, feet by default)
  // (smoothing trims the 40 m, 131 ft, peak a little)
  await expect(map).toContainText(/Hills drawn 1× real height \(1[23]\d ft from lowest to highest\)/);
  // Models are asked for by iRacing's car folder, which the collector sends from 1.116.0
  expect(modelLookups.some((url) => url.includes('carKey=ferrari296gt3'))).toBe(true);
  await page.waitForTimeout(1500);
  await map.screenshot({ path: test.info().outputPath('live-map-3d-overview.png') });

  // Overview's cameras: from the circuit's middle, each looks out at a quarter of the lap; Auto Switch picks the leader's (P1 is at 10%: Cam 1)
  const cameras = map.getByTestId('live-map-3d-cameras');
  await expect(cameras).toBeVisible();
  // The camera really moves there and stays (the map re-renders every frame as the cars go round, which once cancelled
  // the glide and left the view where it was)
  const view = () => map.getAttribute('data-view');
  const before = await view();
  await cameras.getByRole('button', { name: 'Cam 3' }).click();
  await expect(cameras.getByRole('button', { name: 'Cam 3' })).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(2800);
  const cam3 = await view();
  expect(cam3).not.toBe(before);
  await page.waitForTimeout(500);
  expect(await view()).toBe(cam3);
  await map.screenshot({ path: test.info().outputPath('live-map-3d-cam3.png') });
  // The cameras are the Admin's (the 3D Camera Manager), asked for by the track's key; no per-browser sliders any more
  expect(cameraLookups.some((url) => url.includes('/api/live/cameras?key=testring'))).toBe(true);
  await expect(cameras.getByTestId('live-map-3d-camera-pitch')).toHaveCount(0);
  await cameras.getByRole('button', { name: 'Auto Switch' }).click();
  await expect(cameras.getByRole('button', { name: 'Auto Switch' })).toHaveAttribute('aria-pressed', 'true');
  await expect(cameras.getByRole('button', { name: 'Cam 1' })).toHaveAttribute('aria-current', 'true');
  await expect(cameras.getByRole('button', { name: 'Cam 3' })).toHaveAttribute('aria-pressed', 'false');
  await page.waitForTimeout(2800);
  expect(await view()).not.toBe(cam3);
  await map.screenshot({ path: test.info().outputPath('live-map-3d-auto.png') });

  await map.getByRole('button', { name: 'Follow' }).click();
  await expect(map.getByRole('button', { name: 'Follow' })).toHaveAttribute('aria-pressed', 'true');
  // The chased cars are drawn twice as large again
  await expect(map).toContainText(/Cars drawn \d+× real size/);
  // The cameras are Overview's, so they go while following
  await expect(map.getByTestId('live-map-3d-cameras')).toHaveCount(0);
  await page.waitForTimeout(1500);
  await map.screenshot({ path: test.info().outputPath('live-map-3d-follow.png') });

  await page.reload();
  await expect(page.getByTestId('live-map-3d').locator('canvas').first()).toBeVisible({ timeout: 30_000 });
  expect(errors).toEqual([]);
  await context.close();
});
