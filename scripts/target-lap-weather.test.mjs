// The Target Lap's weather (src/lib/targetLapWeather.ts): a recorded lap's conditions, the session a theoretical lap
// was built from, an Expert Reference's (VRS) conditions, and cleaning what a request sends.
//   node --experimental-transform-types --no-warnings --test scripts/target-lap-weather.test.mjs

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

const w = await import('../src/lib/targetLapWeather.ts');

const lap = (over = {}) => ({
  trackTempC: 31.26,
  airTempC: 24.04,
  relativeHumidity: 0.55,
  windVelocity: 3.14,
  windDirection: Math.PI / 2, // from the east
  trackUsage: 'Moderate Usage',
  precipitation: 0,
  trackWetness: 1,
  declaredWet: false,
  tireCompound: 0,
  tireCompoundType: 'Dry',
  ...over,
});

describe('Target Lap weather', () => {
  test('a recorded lap keeps its own conditions in metric units', () => {
    const weather = w.weatherFromLapConditions(lap(), 'recordedLap', '2026-12-01T18:00:00.000Z');
    assert.deepEqual(weather, {
      origin: 'recordedLap',
      airTempC: 24,
      trackTempC: 31.3,
      humidityPct: 55,
      windSpeedMs: 3.1,
      windDirectionDeg: 90,
      precipitationPct: 0,
      sky: null,
      surface: 'dry',
      trackUsage: 'Moderate Usage',
      trackUsagePct: null,
      simulatedDate: null,
      simulatedTimeOfDay: null,
      drivenAt: '2026-12-01T18:00:00.000Z',
    });
  });

  test('a lap without conditions has no weather', () => {
    assert.equal(w.weatherFromLapConditions(null, 'recordedLap'), null);
    const nothing = lap({ trackTempC: null, airTempC: null, relativeHumidity: null, windVelocity: null, windDirection: null, trackUsage: null, precipitation: null, trackWetness: null, declaredWet: null });
    assert.equal(w.weatherFromLapConditions(nothing, 'recordedLap'), null);
  });

  test('a theoretical lap takes the conditions its session ended in', () => {
    const weather = w.weatherFromSession([
      { conditions: lap({ airTempC: 20 }), completedAt: '2026-12-01T18:00:00.000Z' },
      { conditions: lap({ airTempC: 22 }), completedAt: '2026-12-01T18:05:00.000Z' },
      { conditions: null, completedAt: '2026-12-01T18:10:00.000Z' },
      { conditions: lap({ airTempC: 21 }), completedAt: '2026-12-01T18:02:00.000Z' },
    ]);
    assert.equal(weather.origin, 'optimalLap');
    assert.equal(weather.airTempC, 22);
    assert.equal(weather.drivenAt, '2026-12-01T18:05:00.000Z');
    assert.equal(w.weatherFromSession([{ conditions: null }]), null);
  });

  test("an Expert Reference's conditions, as the VRS Importer fills them in", () => {
    const weather = w.weatherFromReferenceConditions({
      trackUsagePct: { value: 50, source: 'telemetryPlanDefault' },
      airTempC: { value: 28.3, source: 'lapSpecific' },
      trackTempC: { value: 36.1, source: 'lapSpecific' },
      humidityPct: { value: 63, source: 'sessionLevel' },
      windSpeedMs: { value: 3.1, source: 'sessionLevel' },
      windDirectionDeg: { value: 270, source: 'sessionLevel' },
      sky: { value: 'partlyCloudy', source: 'sessionLevel' },
      simulatedDate: { value: '2026-06-20', source: 'sessionLevel' },
      simulatedTimeOfDay: { value: '15:15', source: 'sessionLevel' },
      fuelLiters: { value: 40, source: 'lapSpecific' },
      surface: { value: 'unknown', source: 'unknown' },
    });
    assert.deepEqual(weather, {
      origin: 'expertReference',
      airTempC: 28.3,
      trackTempC: 36.1,
      humidityPct: 63,
      windSpeedMs: 3.1,
      windDirectionDeg: 270,
      precipitationPct: null,
      sky: 'partlyCloudy',
      surface: null,
      trackUsage: null,
      trackUsagePct: 50,
      simulatedDate: '2026-06-20',
      simulatedTimeOfDay: '15:15',
      drivenAt: null,
    });
  });

  test('cleaning drops unknown fields, out-of-range numbers and unknown words', () => {
    const weather = w.parseTargetLapWeather({
      origin: 'recordedLap',
      airTempC: 999,
      trackTempC: 30,
      humidityPct: '50',
      sky: 'sunny',
      surface: 'wet',
      simulatedDate: 'yesterday',
      drivenAt: 'not a date',
      injected: '<script>',
    });
    assert.equal(weather.airTempC, null);
    assert.equal(weather.trackTempC, 30);
    assert.equal(weather.humidityPct, null);
    assert.equal(weather.sky, null);
    assert.equal(weather.surface, 'wet');
    assert.equal(weather.simulatedDate, null);
    assert.equal(weather.drivenAt, null);
    assert.equal('injected' in weather, false);
    assert.equal(w.parseTargetLapWeather({ origin: 'somewhere', trackTempC: 30 }), null);
    assert.equal(w.parseTargetLapWeather({ origin: 'recordedLap' }), null);
    assert.equal(w.parseTargetLapWeather('nope'), null);
  });
});
