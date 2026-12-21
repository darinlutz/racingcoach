// Synthetic driving sessions for Driver Rating's tests (scripts/driver-rating.test.mjs): a seeded generator, so every
// run builds exactly the same laps. A profile describes a driver in physical terms (how far off the expert reference,
// how much the lap times and brakepoints vary, how often they go off), and session() turns it into the engine's input.

// mulberry32: a small seeded generator
export function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A normally distributed value (Box-Muller)
const normal = (rand) => Math.sqrt(-2 * Math.log(1 - rand())) * Math.cos(2 * Math.PI * rand());

export const PROFILES = {
  // Seconds off pace (percent), lap-time spread (percent), off-track and incident chance per lap, brakepoint spread
  // (ft), throttle corrections per corner, steering corrections per corner, line spread (m), slide chance
  rookie: { deficitPct: 9, cvPct: 2.6, offTrack: 0.3, incident: 0.25, brakeSdFt: 40, peakSd: 18, coast: 1.2, trail: 0.1, corrections: 1.5, toFull: 2.5, steer: 2, lineM: 3, slide: 0.3 },
  novice: { deficitPct: 5.5, cvPct: 1.4, offTrack: 0.12, incident: 0.1, brakeSdFt: 22, peakSd: 11, coast: 0.7, trail: 0.3, corrections: 0.8, toFull: 1.6, steer: 1.0, lineM: 1.8, slide: 0.15 },
  intermediate: { deficitPct: 3, cvPct: 0.8, offTrack: 0.05, incident: 0.04, brakeSdFt: 12, peakSd: 7, coast: 0.4, trail: 0.55, corrections: 0.4, toFull: 1.0, steer: 0.5, lineM: 1.0, slide: 0.08 },
  advanced: { deficitPct: 1.6, cvPct: 0.45, offTrack: 0.02, incident: 0.015, brakeSdFt: 7, peakSd: 4.5, coast: 0.22, trail: 0.75, corrections: 0.18, toFull: 0.7, steer: 0.25, lineM: 0.6, slide: 0.04 },
  expert: { deficitPct: 0.7, cvPct: 0.25, offTrack: 0.005, incident: 0.004, brakeSdFt: 4, peakSd: 2.5, coast: 0.12, trail: 0.85, corrections: 0.06, toFull: 0.5, steer: 0.1, lineM: 0.35, slide: 0.015 },
  elite: { deficitPct: 0.15, cvPct: 0.14, offTrack: 0, incident: 0, brakeSdFt: 2.5, peakSd: 1.5, coast: 0.08, trail: 0.9, corrections: 0.02, toFull: 0.4, steer: 0.04, lineM: 0.25, slide: 0 },
};

const AREAS = ['T1', 'T2', 'T3&4', 'T5', 'T6', 'T7', 'T8&9', 'T10'];

// One session of laps. options: seed, laps, profile, reference (true: an expert reference exists), track, car,
// endedAt, wet, refWet, incidentChannel, steering, positions, sideslip, pitLaps
export function session(options) {
  const {
    seed = 1,
    laps: lapCount = 15,
    profile,
    reference = true,
    track = 'Testville Park',
    trackKey = 'testville gp',
    car = 'Porsche 911 GT3 R (992)',
    carClass = 'Sports Car',
    endedAt = '2026-12-01T12:00:00.000Z',
    wet = false,
    refWet = false,
    incidentChannel = true,
    steering = true,
    positions = true,
    sideslip = true,
    refLapSeconds = 100,
    focusAreas = true,
    key,
  } = options;
  const rand = random(seed);
  const p = typeof profile === 'string' ? PROFILES[profile] : profile;
  const base = refLapSeconds * (1 + p.deficitPct / 100);
  const laps = [];
  for (let i = 0; i < lapCount; i++) {
    const off = rand() < p.offTrack;
    const incidents = incidentChannel ? (off ? 1 : rand() < p.incident ? 2 : 0) : null;
    // A lap with a mistake loses time
    const lapSeconds = base * (1 + (normal(rand) * p.cvPct) / 100) + (off ? 2.5 : 0);
    laps.push({
      id: `Lap ${i + 1}`,
      lapNumber: i + 1,
      lapSeconds: Math.round(lapSeconds * 1000) / 1000,
      incidents,
      offTrack: off,
      pitRoad: false,
      pitOut: i === 0,
      flags: [],
      missingSamplesPct: 0,
      wet,
      trackTempC: 30,
    });
  }
  const areas = focusAreas
    ? AREAS.map((name, a) => {
        const areaBase = refLapSeconds / AREAS.length;
        const braking = a !== 5; // one flat-out area
        const brakeMean = 1000 + a * 900;
        return {
          name,
          reference: reference ? { seconds: areaBase, minSpeedMph: 80, exitSpeedMph: 110 } : null,
          runs: laps.map((lap) => ({
            lap: lap.id,
            seconds: areaBase * (1 + p.deficitPct / 100) * (1 + (normal(rand) * p.cvPct * 1.6) / 100),
            brakeFeet: braking ? brakeMean + normal(rand) * p.brakeSdFt : null,
            maxBrakePct: braking ? 85 + normal(rand) * p.peakSd : 0,
            minSpeedMph: 80 * (1 - p.deficitPct / 100),
            exitSpeedMph: 110 * (1 - p.deficitPct / 100),
            brakeAtTurnInPct: braking ? (rand() < p.trail ? 20 : 0) : null,
            coastSeconds: braking ? Math.max(0, p.coast + normal(rand) * 0.05) : null,
            throttleCorrections: Math.max(0, Math.round(p.corrections + normal(rand) * 0.4)),
            pickupFeet: brakeMean + 400 + normal(rand) * p.brakeSdFt * 1.5,
            pickupToFullSeconds: Math.max(0.1, p.toFull + normal(rand) * 0.1),
            steeringMaxDeg: steering ? 90 * (1 + (normal(rand) * (p.cvPct * 4)) / 100) : null,
            steeringReversals: steering ? 1 + Math.max(0, Math.round(p.steer + normal(rand) * 0.4)) : null,
            peakSideslipDeg: sideslip ? (rand() < p.slide ? 9 : 3) : null,
            lineOffsetM: positions ? (lap.id === 'Lap 2' ? 0 : Math.abs(normal(rand)) * p.lineM) : null,
            isLineReference: positions && lap.id === 'Lap 2',
          })),
        };
      })
    : [];
  return {
    key: key ?? `iracing|${seed}|0|${car.toLowerCase()}|${trackKey}`,
    simulator: 'iracing',
    car,
    carClass,
    track,
    trackKey,
    trackLengthFeet: 13000,
    startedAt: endedAt,
    endedAt,
    setupFixed: null,
    laps,
    areas,
    reference: reference ? { id: 'expertLap:1', source: 'expertLap', label: 'Expert', lapSeconds: refLapSeconds, wet: refWet, trackTempC: 30 } : null,
  };
}

// Days after 2026-12-01, as an ISO time
export const day = (n) => new Date(Date.UTC(2026, 11, 1) + n * 86_400_000).toISOString();

// Varied car and track combinations, so the confidence and requirement minimums can be met
export const COMBOS = [
  { track: 'Testville Park', trackKey: 'testville gp', car: 'Porsche 911 GT3 R (992)' },
  { track: 'Lakeside Raceway', trackKey: 'lakeside full', car: 'BMW M4 GT3' },
  { track: 'Hill Circuit', trackKey: 'hill circuit', car: 'Mazda MX-5 Cup' },
  { track: 'River Bend', trackKey: 'riverbend', car: 'Ferrari 296 GT3' },
];
