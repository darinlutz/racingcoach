// Driver Rating's scoring configuration (docs/driver-rating.md): the category weights, the metric-to-score anchors,
// the nonlinear rating curve, the classification bands, the proficiency requirements of the higher bands, the
// confidence levels and the historical weighting. Every number the engine uses comes from here, so a saved
// configuration (racingcoach."DriverRatingConfigs", one row per version) reproduces any assessment exactly.
//
// Pure, no imports, so the browser (the Admin page's Rating Simulator), the server and `node --test` share it.

export const RATING_CATEGORIES = ['pace', 'consistency', 'cleanDriving', 'braking', 'throttle', 'steering', 'racingLine', 'stability'] as const;
export type RatingCategory = (typeof RATING_CATEGORIES)[number];

// The categories the Expert and Elite requirements call driving technique
export const TECHNIQUE_CATEGORIES: readonly RatingCategory[] = ['braking', 'throttle', 'steering'];

export const CLASSIFICATIONS = ['rookie', 'novice', 'intermediate', 'advanced', 'highlySkilled', 'expert', 'elite'] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

export const CONFIDENCE_LEVELS = ['provisional', 'developing', 'established', 'high'] as const;
export type ConfidenceLevel = (typeof CONFIDENCE_LEVELS)[number];

// A measured value and the 0-100 score it earns. Between anchors the score is interpolated linearly; outside them it's
// the nearest anchor's. The metric must go one way (strictly increasing); the scores may go either way.
export type Anchor = readonly [metric: number, score: number];

// What a band above Advanced asks for beyond its rating. A requirement on a category the driver has no evidence for
// fails, except pace when requirePaceEvidence is false (pace is then judged only where it was measured).
export type BandRequirement = {
  // Each category's historical estimate (0-100) must be at least this; technique is the mean of the technique categories
  minCategory: Partial<Record<RatingCategory | 'technique', number>>;
  // Every category with evidence must be at least this, so one strong category can't hide a weak one
  minAnyCategory: number;
  minLaps: number;
  minSessions: number;
  // Different car and track combinations
  minCombos: number;
  requirePaceEvidence: boolean;
  requireTechniqueEvidence: boolean;
  // The rating confidence level needed
  minConfidence: ConfidenceLevel;
};

export type DriverRatingConfig = {
  // Category weights in percent; must total 100
  weights: Record<RatingCategory, number>;
  // Rating = 1 + 9 × (P / 100)^gamma, before the band requirements
  curve: { gamma: number };
  // The lowest displayed rating of each classification, ascending from Rookie at 1.0
  bands: Record<Classification, number>;
  // Only Highly Skilled, Expert and Elite have requirements
  requirements: { highlySkilled: BandRequirement; expert: BandRequirement; elite: BandRequirement };
  anchors: {
    // Representative clean pace against the expert reference, percent slower (negative is faster)
    paceDeficitPct: Anchor[];
    // Robust coefficient of variation of comparable clean lap times, percent of the lap
    lapCvPct: Anchor[];
    // Mean robust coefficient of variation of focus-area times, percent
    areaCvPct: Anchor[];
    // Share of clean laps that were significantly slower than the driver's representative pace (mistakes, traffic)
    mistakeRate: Anchor[];
    // Standard deviation of the brakepoint across comparable laps, feet
    brakepointSdFt: Anchor[];
    // Standard deviation of peak brake pressure, percentage points
    peakBrakeSdPct: Anchor[];
    // Median time coasting (off the brake, under 10% throttle) per braking corner, seconds
    coastSeconds: Anchor[];
    // Share of braking corners still on the brake when turning in (trail braking)
    trailBrakeShare: Anchor[];
    // Throttle cut back 15% or more and pressed again after the pickup, per corner
    throttleCorrections: Anchor[];
    // Standard deviation of the throttle pickup point, feet
    pickupSdFt: Anchor[];
    // Median seconds from the pickup to full throttle
    timeToFullSeconds: Anchor[];
    // Steering swings beyond turning in and unwinding, per corner
    steeringCorrections: Anchor[];
    // Coefficient of variation of the largest steering angle per corner, percent
    steeringAngleCvPct: Anchor[];
    // Median largest distance from the driver's own fastest line per corner, meters
    lineOffsetM: Anchor[];
    // Share of corner runs with a large slide (sideslip above stability.slideDeg)
    slideRate: Anchor[];
  };
  // Which laps count for what (applied when the session's metrics are measured)
  eligibility: {
    // Comparable clean laps needed for the pace and consistency categories
    minPaceLaps: number;
    minConsistencyLaps: number;
    // Laps a session needs before it's assessed at all
    minSessionLaps: number;
    // A clean lap this much slower than the median clean lap is a mistake or traffic, not representative pace (percent)
    outlierPct: number;
    // ... and this much slower counts as a significant mistake for consistency (percent)
    mistakePct: number;
    // Laps missing more than this share of their samples are incomplete telemetry (percent)
    maxMissingSamplesPct: number;
    // Runs a focus area needs before its repeatability is measured
    minAreaRuns: number;
  };
  incidents: {
    // A lap off the track
    offTrackPenalty: number;
    // Incident points per unit of penalty
    pointsPerPenalty: number;
    // Points at or above which the lap may have had contact; responsibility can't be told, so it's weighted down
    contactPoints: number;
    contactWeight: number;
    maxLapPenalty: number;
    // Score = 100 × exp(-decay × penalty per lap)
    decay: number;
    // The lap length distances are normalized to (km)
    referenceLapKm: number;
  };
  pace: {
    // Consistency can't score more than pace plus this, so driving slowly can't buy consistency
    consistencyCoupling: number;
    // Track temperatures further apart than this lower the reference's confidence
    maxTrackTempDiffC: number;
    trackTempConfidence: number;
    // A reference whose conditions weren't recorded, compared with a dry session
    unknownConditionsConfidence: number;
  };
  stability: { slideDeg: number; maxConfidence: number };
  history: {
    // The smallest share of the gap a fully evidenced session closes, so established drivers still move
    alphaMin: number;
    alphaMax: number;
    // Evidence stops accumulating here, which keeps the weight of new sessions from falling below 1 / (cap + 1)
    evidenceCap: number;
    // Category laps that make a session full evidence; more don't count more, so a long session can't dominate
    sessionEvidenceLaps: number;
    // Repeating one car and track combination weighs each further session less (within the window)
    repetitionWindowDays: number;
    repetitionFactor: number;
    repetitionFloor: number;
  };
  // Each level's minimums; a driver has the highest level all of whose minimums they meet
  confidence: Record<ConfidenceLevel, { laps: number; sessions: number; combos: number }>;
};

export const DEFAULT_DRIVER_RATING_CONFIG: DriverRatingConfig = {
  weights: { pace: 25, consistency: 20, cleanDriving: 15, braking: 10, throttle: 10, steering: 10, racingLine: 5, stability: 5 },
  curve: { gamma: 3 },
  bands: { rookie: 1, novice: 2, intermediate: 4, advanced: 6, highlySkilled: 7.5, expert: 8.5, elite: 9.5 },
  requirements: {
    highlySkilled: {
      minCategory: { cleanDriving: 65, consistency: 60 },
      minAnyCategory: 40,
      // No evidence minimums: a provisional rating isn't held down for being provisional (its confidence says so)
      minLaps: 0,
      minSessions: 1,
      minCombos: 1,
      requirePaceEvidence: false,
      requireTechniqueEvidence: false,
      minConfidence: 'provisional',
    },
    expert: {
      minCategory: { pace: 85, consistency: 78, cleanDriving: 80, technique: 70 },
      minAnyCategory: 55,
      minLaps: 100,
      minSessions: 5,
      minCombos: 2,
      requirePaceEvidence: true,
      requireTechniqueEvidence: true,
      minConfidence: 'established',
    },
    elite: {
      minCategory: { pace: 93, consistency: 88, cleanDriving: 90, technique: 80 },
      minAnyCategory: 65,
      minLaps: 300,
      minSessions: 10,
      minCombos: 3,
      requirePaceEvidence: true,
      requireTechniqueEvidence: true,
      minConfidence: 'established',
    },
  },
  anchors: {
    paceDeficitPct: [[0, 100], [0.5, 95], [1, 88], [2, 75], [3, 63], [5, 45], [8, 25], [12, 10], [20, 0]],
    lapCvPct: [[0.15, 100], [0.3, 92], [0.5, 82], [0.8, 68], [1.2, 52], [2, 32], [3.5, 12], [5, 0]],
    areaCvPct: [[0.5, 100], [1, 88], [2, 70], [3.5, 48], [6, 20], [10, 0]],
    mistakeRate: [[0, 100], [0.1, 80], [0.25, 55], [0.5, 20], [0.75, 0]],
    brakepointSdFt: [[3, 100], [8, 85], [15, 65], [30, 35], [60, 0]],
    peakBrakeSdPct: [[2, 100], [5, 85], [10, 60], [20, 25], [35, 0]],
    coastSeconds: [[0.1, 100], [0.3, 85], [0.6, 60], [1.2, 30], [2, 0]],
    trailBrakeShare: [[0, 50], [0.5, 80], [0.8, 100]],
    throttleCorrections: [[0, 100], [0.2, 85], [0.5, 65], [1, 40], [2, 10], [3, 0]],
    pickupSdFt: [[5, 100], [12, 85], [25, 60], [50, 25], [90, 0]],
    timeToFullSeconds: [[0.4, 100], [0.8, 85], [1.5, 60], [3, 25], [5, 0]],
    steeringCorrections: [[0, 100], [0.3, 85], [0.7, 65], [1.5, 35], [3, 0]],
    steeringAngleCvPct: [[3, 100], [8, 80], [15, 50], [30, 10], [40, 0]],
    lineOffsetM: [[0.3, 100], [0.6, 85], [1.2, 60], [2.5, 25], [4, 0]],
    slideRate: [[0, 100], [0.05, 85], [0.15, 60], [0.3, 30], [0.5, 0]],
  },
  eligibility: { minPaceLaps: 3, minConsistencyLaps: 4, minSessionLaps: 3, outlierPct: 7, mistakePct: 2.5, maxMissingSamplesPct: 5, minAreaRuns: 3 },
  incidents: { offTrackPenalty: 1, pointsPerPenalty: 2, contactPoints: 4, contactWeight: 0.5, maxLapPenalty: 2, decay: 3, referenceLapKm: 4.5 },
  pace: { consistencyCoupling: 35, maxTrackTempDiffC: 15, trackTempConfidence: 0.6, unknownConditionsConfidence: 0.85 },
  stability: { slideDeg: 7, maxConfidence: 0.6 },
  history: { alphaMin: 0.1, alphaMax: 1, evidenceCap: 10, sessionEvidenceLaps: 10, repetitionWindowDays: 30, repetitionFactor: 0.15, repetitionFloor: 0.5 },
  confidence: {
    provisional: { laps: 1, sessions: 1, combos: 1 },
    developing: { laps: 25, sessions: 3, combos: 1 },
    established: { laps: 100, sessions: 8, combos: 2 },
    high: { laps: 500, sessions: 20, combos: 3 },
  },
};

// The methodology's own version, raised when the engine's code changes what a configuration means (not when an
// Admin saves new values: those get a configuration version in the database)
export const METHODOLOGY_VERSION = '1.0';

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

// What's wrong with a configuration, as short English sentences for the Admin page (empty when it's valid). It checks
// the shape too, so it's safe on anything parsed from JSON.
export function configProblems(value: unknown): string[] {
  const problems: string[] = [];
  if (!isRecord(value)) return ['The configuration must be an object.'];
  const config = value as Partial<DriverRatingConfig>;
  const range = (path: string, n: unknown, min: number, max: number) => {
    if (!isNumber(n) || n < min || n > max) problems.push(`${path} must be a number from ${min} to ${max}.`);
  };

  if (!isRecord(config.weights)) problems.push('weights is missing.');
  else {
    let total = 0;
    for (const category of RATING_CATEGORIES) {
      const w = config.weights[category];
      range(`weights.${category}`, w, 0, 100);
      if (isNumber(w)) total += w;
    }
    if (Object.keys(config.weights).some((k) => !(RATING_CATEGORIES as readonly string[]).includes(k))) problems.push('weights has an unknown category.');
    if (Math.abs(total - 100) > 1e-6) problems.push(`Category weights must total 100% (they total ${Math.round(total * 1000) / 1000}%).`);
  }

  if (!isRecord(config.curve)) problems.push('curve is missing.');
  else range('curve.gamma', config.curve.gamma, 0.5, 6);

  if (!isRecord(config.bands)) problems.push('bands is missing.');
  else {
    let previous = -Infinity;
    for (const band of CLASSIFICATIONS) {
      const min = config.bands[band];
      range(`bands.${band}`, min, 1, 10);
      if (isNumber(min)) {
        if (Math.abs(Math.round(min * 10) - min * 10) > 1e-9) problems.push(`bands.${band} must have one decimal place.`);
        if (min <= previous) problems.push(`bands.${band} must be above the band before it.`);
        previous = min;
      }
    }
    if (config.bands.rookie !== 1) problems.push('bands.rookie must be 1.0.');
  }

  if (!isRecord(config.requirements)) problems.push('requirements is missing.');
  else {
    for (const band of ['highlySkilled', 'expert', 'elite'] as const) {
      const r = config.requirements[band];
      if (!isRecord(r)) {
        problems.push(`requirements.${band} is missing.`);
        continue;
      }
      if (!isRecord(r.minCategory)) problems.push(`requirements.${band}.minCategory is missing.`);
      else
        for (const [key, min] of Object.entries(r.minCategory)) {
          if (key !== 'technique' && !(RATING_CATEGORIES as readonly string[]).includes(key)) problems.push(`requirements.${band}.minCategory.${key} is not a category.`);
          range(`requirements.${band}.minCategory.${key}`, min, 0, 100);
        }
      range(`requirements.${band}.minAnyCategory`, r.minAnyCategory, 0, 100);
      range(`requirements.${band}.minLaps`, r.minLaps, 0, 1_000_000);
      range(`requirements.${band}.minSessions`, r.minSessions, 0, 100_000);
      range(`requirements.${band}.minCombos`, r.minCombos, 0, 1000);
      if (typeof r.requirePaceEvidence !== 'boolean') problems.push(`requirements.${band}.requirePaceEvidence must be true or false.`);
      if (typeof r.requireTechniqueEvidence !== 'boolean') problems.push(`requirements.${band}.requireTechniqueEvidence must be true or false.`);
      if (!(CONFIDENCE_LEVELS as readonly string[]).includes(r.minConfidence as string)) problems.push(`requirements.${band}.minConfidence is not a confidence level.`);
    }
  }

  if (!isRecord(config.anchors)) problems.push('anchors is missing.');
  else {
    for (const key of Object.keys(DEFAULT_DRIVER_RATING_CONFIG.anchors) as (keyof DriverRatingConfig['anchors'])[]) {
      const anchors = config.anchors[key];
      if (!Array.isArray(anchors) || anchors.length < 2) {
        problems.push(`anchors.${key} needs at least two points.`);
        continue;
      }
      let previous = -Infinity;
      for (const point of anchors) {
        if (!Array.isArray(point) || point.length !== 2 || !isNumber(point[0]) || !isNumber(point[1])) {
          problems.push(`anchors.${key} has a point that isn't [metric, score].`);
          break;
        }
        if (point[0] <= previous) problems.push(`anchors.${key} metrics must increase.`);
        if (point[1] < 0 || point[1] > 100) problems.push(`anchors.${key} scores must be from 0 to 100.`);
        previous = point[0];
      }
    }
  }

  const group = <K extends keyof DriverRatingConfig>(key: K, checks: [keyof DriverRatingConfig[K], number, number][]) => {
    const section = config[key];
    if (!isRecord(section)) {
      problems.push(`${String(key)} is missing.`);
      return;
    }
    for (const [field, min, max] of checks) range(`${String(key)}.${String(field)}`, (section as Record<string, unknown>)[field as string], min, max);
  };
  group('eligibility', [
    ['minPaceLaps', 1, 100],
    ['minConsistencyLaps', 2, 100],
    ['minSessionLaps', 1, 100],
    ['outlierPct', 0.5, 50],
    ['mistakePct', 0.1, 50],
    ['maxMissingSamplesPct', 0, 100],
    ['minAreaRuns', 2, 100],
  ]);
  group('incidents', [
    ['offTrackPenalty', 0, 10],
    ['pointsPerPenalty', 0.1, 20],
    ['contactPoints', 1, 50],
    ['contactWeight', 0, 1],
    ['maxLapPenalty', 0.1, 20],
    ['decay', 0.1, 20],
    ['referenceLapKm', 0.5, 50],
  ]);
  group('pace', [
    ['consistencyCoupling', 0, 100],
    ['maxTrackTempDiffC', 0, 60],
    ['trackTempConfidence', 0, 1],
    ['unknownConditionsConfidence', 0, 1],
  ]);
  group('stability', [
    ['slideDeg', 1, 45],
    ['maxConfidence', 0, 1],
  ]);
  group('history', [
    ['alphaMin', 0.001, 1],
    ['alphaMax', 0.001, 1],
    ['evidenceCap', 1, 1000],
    ['sessionEvidenceLaps', 1, 1000],
    ['repetitionWindowDays', 0, 3650],
    ['repetitionFactor', 0, 10],
    ['repetitionFloor', 0.01, 1],
  ]);

  if (isRecord(config.history) && config.history.alphaMax < config.history.alphaMin) problems.push('history.alphaMax must be at least history.alphaMin.');

  if (!isRecord(config.confidence)) problems.push('confidence is missing.');
  else {
    let previous = { laps: 0, sessions: 0, combos: 0 };
    for (const level of CONFIDENCE_LEVELS) {
      const c = config.confidence[level];
      if (!isRecord(c)) {
        problems.push(`confidence.${level} is missing.`);
        continue;
      }
      range(`confidence.${level}.laps`, c.laps, 1, 1_000_000);
      range(`confidence.${level}.sessions`, c.sessions, 1, 100_000);
      range(`confidence.${level}.combos`, c.combos, 1, 1000);
      if (isNumber(c.laps) && isNumber(c.sessions) && isNumber(c.combos)) {
        if (c.laps < previous.laps || c.sessions < previous.sessions || c.combos < previous.combos)
          problems.push(`confidence.${level} must not need less than the level before it.`);
        previous = { laps: c.laps, sessions: c.sessions, combos: c.combos };
      }
    }
  }
  return problems;
}

// The configuration as saved, or the defaults where a newer field is missing from an older saved one. Throws when
// the result still isn't valid, so a broken row never scores anyone.
export function parseDriverRatingConfig(value: unknown): DriverRatingConfig {
  const saved = isRecord(value) ? value : {};
  const merged = { ...DEFAULT_DRIVER_RATING_CONFIG } as Record<string, unknown>;
  for (const key of Object.keys(DEFAULT_DRIVER_RATING_CONFIG) as (keyof DriverRatingConfig)[]) {
    const fallback = DEFAULT_DRIVER_RATING_CONFIG[key];
    const given = saved[key];
    merged[key] = isRecord(fallback) && isRecord(given) && key !== 'anchors' ? { ...fallback, ...given } : given ?? fallback;
  }
  if (isRecord(saved.anchors)) merged.anchors = { ...DEFAULT_DRIVER_RATING_CONFIG.anchors, ...saved.anchors };
  const problems = configProblems(merged);
  if (problems.length > 0) throw new Error(`Invalid Driver Rating configuration: ${problems.join(' ')}`);
  return merged as DriverRatingConfig;
}
