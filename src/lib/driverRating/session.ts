// One driving session's assessment for Driver Rating (docs/driver-rating.md), in two deterministic stages:
//
// 1. measureSession: which laps count for what, and the session's raw measurements (lap-time spread, brakepoint
//    spread, incidents per lap, the gap to the expert reference, ...). These are stored with the session for good, so
//    the session can be scored again under any configuration without its telemetry.
// 2. scoreSession: those measurements as 0-100 category scores, each with its evidence confidence, reasons,
//    strengths and weaknesses, and the session's overall performance.
//
// What's measured comes only from the laps' own data (the focus area measurements of measureDebriefSession, the
// collector's incident points and off-track flags) and the expert reference; a channel a lap doesn't have leaves its
// category unavailable, never scored as 0 or 100. Pure, no I/O, so `node --test` runs it.

import { METHODOLOGY_VERSION, RATING_CATEGORIES, type DriverRatingConfig, type RatingCategory } from './config.ts';
import { clamp, finite, mean, median, robustCvPct, round, scoreFrom, slope, standardDeviation, weighted } from './stats.ts';

export type LapInput = {
  id: string;
  lapNumber: number;
  lapSeconds: number;
  // Incident points iRacing gave during the lap; null when the simulator doesn't report them
  incidents: number | null;
  offTrack: boolean;
  pitRoad: boolean;
  pitOut: boolean;
  flags: readonly string[];
  // Share of the lap's samples missing, percent
  missingSamplesPct: number;
  // From the lap's recorded conditions; null when not recorded
  wet: boolean | null;
  trackTempC: number | null;
};

// One lap through one focus area, from measureDebriefSession (src/lib/debriefSession.ts)
export type AreaRunInput = {
  lap: string;
  seconds: number;
  brakeFeet: number | null;
  maxBrakePct: number;
  minSpeedMph: number;
  exitSpeedMph: number;
  brakeAtTurnInPct: number | null;
  coastSeconds: number | null;
  throttleCorrections: number | null;
  pickupFeet: number | null;
  pickupToFullSeconds: number | null;
  steeringMaxDeg: number | null;
  steeringReversals: number | null;
  peakSideslipDeg: number | null;
  lineOffsetM: number | null;
  // The lap the area's driving lines are compared with (its own offset is 0 by definition)
  isLineReference: boolean;
};

export type AreaInput = {
  name: string;
  runs: AreaRunInput[];
  // The expert reference's run through the area, when there is a reference
  reference: { seconds: number; minSpeedMph: number; exitSpeedMph: number } | null;
};

export type ReferenceInput = {
  id: string;
  source: 'expertLap';
  label: string;
  lapSeconds: number;
  wet: boolean | null;
  trackTempC: number | null;
};

export type SessionInput = {
  key: string;
  simulator: string;
  car: string;
  carClass: string | null;
  track: string;
  trackKey: string | null;
  trackLengthFeet: number | null;
  startedAt: string;
  endedAt: string;
  setupFixed: boolean | null;
  laps: LapInput[];
  areas: AreaInput[];
  reference: ReferenceInput | null;
};

export type LapClass = 'clean' | 'slow' | 'outLap' | 'inLap' | 'offTrack' | 'incident' | 'incompleteTelemetry' | 'flag' | 'conditionsChange';

export type MetricStatus = 'measured' | 'unavailable' | 'insufficient';
type Status = { status: MetricStatus; reason?: string };

export type SessionMetrics = {
  methodology: string;
  wet: boolean | null;
  laps: { total: number; clean: number; pace: number; excluded: Partial<Record<LapClass, number>> };
  pace: Status & {
    laps: number;
    referenceId: string | null;
    referenceLabel: string | null;
    referenceSeconds: number | null;
    representativeSeconds: number | null;
    medianSeconds: number | null;
    bestSeconds: number | null;
    deficitPct: number | null;
    referenceConfidence: number;
    trackTempDiffC: number | null;
    unknownReferenceConditions: boolean;
    // Seconds lost (+) or gained (-) to the reference per focus area, largest loss first
    areaLosses: { area: string; seconds: number }[];
    minSpeedDeltaMph: number | null;
    exitSpeedDeltaMph: number | null;
  };
  consistency: Status & {
    laps: number;
    lapCvPct: number | null;
    lapSdPct: number | null;
    areaCvPct: number | null;
    worstArea: { area: string; cvPct: number } | null;
    mistakeRate: number | null;
    longestCleanRun: number;
    degradationSecondsPerLap: number | null;
  };
  cleanDriving: Status & {
    laps: number;
    offTrackLaps: number;
    incidentPoints: number | null;
    contactLaps: number;
    penaltyPerLap: number | null;
    distanceKm: number | null;
    incidentsPer100Km: number | null;
    incidentChannel: boolean;
  };
  braking: Status & {
    runs: number;
    areas: number;
    brakepointSdFt: number | null;
    peakBrakeSdPct: number | null;
    coastSeconds: number | null;
    trailBrakeShare: number | null;
    worstArea: { area: string; brakepointSdFt: number } | null;
  };
  throttle: Status & {
    runs: number;
    corrections: number | null;
    pickupSdFt: number | null;
    timeToFullSeconds: number | null;
    worstArea: { area: string; corrections: number } | null;
  };
  steering: Status & {
    runs: number;
    corrections: number | null;
    angleCvPct: number | null;
    worstArea: { area: string; corrections: number } | null;
  };
  racingLine: Status & { runs: number; lineOffsetM: number | null; worstArea: { area: string; offsetM: number } | null };
  stability: Status & { runs: number; slideRate: number | null; worstArea: { area: string; slides: number } | null };
};

// What each lap counted as, kept with the session as evidence (the inspector's Excluded laps)
export type LapEvidence = { id: string; lapNumber: number; lapSeconds: number; class: LapClass };

export type Reason = { code: string; params?: Record<string, string | number> };

export type CategoryResult = {
  status: 'available' | 'unavailable' | 'insufficient';
  score: number | null;
  confidence: number;
  // Laps behind the score, for how much the session moves the category's history
  evidenceLaps: number;
  subScores: Record<string, number>;
  reasons: Reason[];
  strengths: Reason[];
  weaknesses: Reason[];
};

export type SessionResult = {
  status: 'assessed' | 'insufficient';
  reasons: Reason[];
  // Weighted mean of the available categories (0-100); null when not assessed
  performance: number | null;
  // Share of the full weight backed by evidence (0-1)
  confidence: number;
  categories: Record<RatingCategory, CategoryResult>;
};

const STRENGTH_SCORE = 80;
const WEAKNESS_SCORE = 70;
const BRAKING_ZONE_PCT = 10;
const TRAIL_BRAKE_PCT = 5;
const STEERING_CV_MIN_DEG = 10;
const PACE_FULL_LAPS = 8;
const CONSISTENCY_FULL_LAPS = 10;
const CLEAN_FULL_LAPS = 10;
const TECHNIQUE_FULL_RUNS = 30;
const NO_INCIDENT_CHANNEL_CONFIDENCE = 0.6;

const KM_PER_FOOT = 0.0003048;

// Whether the session ran on a wet track: the conditions most of its laps recorded, or null when none recorded any
function sessionWetness(laps: readonly LapInput[]): boolean | null {
  const known = laps.filter((lap) => lap.wet !== null);
  if (known.length === 0) return null;
  return known.filter((lap) => lap.wet).length * 2 > known.length;
}

// Which laps count for what. Pace and consistency get only comparable clean laps; incidents are counted on every lap.
export function classifyLaps(laps: readonly LapInput[], config: DriverRatingConfig): LapEvidence[] {
  const wet = sessionWetness(laps);
  const first = laps.map((lap): LapClass => {
    if (lap.pitOut) return 'outLap';
    if (lap.pitRoad) return 'inLap';
    if (lap.missingSamplesPct > config.eligibility.maxMissingSamplesPct) return 'incompleteTelemetry';
    if (lap.flags.includes('black')) return 'flag';
    if (lap.offTrack) return 'offTrack';
    if ((lap.incidents ?? 0) > 0) return 'incident';
    if (wet !== null && lap.wet !== null && lap.wet !== wet) return 'conditionsChange';
    if (!(lap.lapSeconds > 0)) return 'incompleteTelemetry';
    return 'clean';
  });
  const cleanTimes = laps.filter((_, i) => first[i] === 'clean').map((lap) => lap.lapSeconds);
  const typical = median(cleanTimes);
  return laps.map((lap, i) => ({
    id: lap.id,
    lapNumber: lap.lapNumber,
    lapSeconds: lap.lapSeconds,
    class: first[i] === 'clean' && typical !== null && lap.lapSeconds > typical * (1 + config.eligibility.outlierPct / 100) ? 'slow' : first[i],
  }));
}

// The worst of each area's value, for naming the corner a weakness shows most at
function worst<T extends { area: string }>(items: T[], value: (item: T) => number): T | null {
  return items.reduce<T | null>((best, item) => (!best || value(item) > value(best) ? item : best), null);
}

export function measureSession(input: SessionInput, config: DriverRatingConfig): { metrics: SessionMetrics; laps: LapEvidence[] } {
  const elig = config.eligibility;
  const lapClasses = classifyLaps(input.laps, config);
  const classOf = new Map(lapClasses.map((lap) => [lap.id, lap.class]));
  const excluded: Partial<Record<LapClass, number>> = {};
  for (const lap of lapClasses) if (lap.class !== 'clean') excluded[lap.class] = (excluded[lap.class] ?? 0) + 1;
  const cleanCandidates = input.laps.filter((lap) => ['clean', 'slow'].includes(classOf.get(lap.id)!));
  const paceLaps = input.laps.filter((lap) => classOf.get(lap.id) === 'clean');
  const paceIds = new Set(paceLaps.map((lap) => lap.id));
  const paceTimes = paceLaps.map((lap) => lap.lapSeconds);
  const wet = sessionWetness(input.laps);

  // Technique is judged on comparable clean laps only, so a spin or a pit stop isn't read as technique
  const areas = input.areas.map((area) => ({ ...area, runs: area.runs.filter((run) => paceIds.has(run.lap)) }));

  // --- Relative pace
  const sortedPace = [...paceTimes].sort((a, b) => a - b);
  const representative = sortedPace.length > 0 ? median(sortedPace.slice(0, Math.ceil(sortedPace.length / 2))) : null;
  const sessionTemp = median(finite(input.laps.map((lap) => lap.trackTempC)));
  const ref = input.reference;
  let paceStatus: Status = { status: 'measured' };
  let refConfidence = 0;
  let tempDiff: number | null = null;
  let unknownConditions = false;
  if (!ref) paceStatus = { status: 'unavailable', reason: 'noReference' };
  else if ((wet === true && ref.wet !== true) || (wet !== true && ref.wet === true)) paceStatus = { status: 'unavailable', reason: 'conditionsMismatch' };
  else if (paceLaps.length < elig.minPaceLaps) paceStatus = { status: 'insufficient', reason: 'notEnoughCleanLaps' };
  if (ref && paceStatus.status === 'measured') {
    refConfidence = 1;
    if (ref.wet === null || wet === null) {
      unknownConditions = true;
      refConfidence *= config.pace.unknownConditionsConfidence;
    }
    if (sessionTemp !== null && ref.trackTempC !== null) {
      tempDiff = round(Math.abs(sessionTemp - ref.trackTempC), 1);
      if (tempDiff > config.pace.maxTrackTempDiffC) refConfidence *= config.pace.trackTempConfidence;
    }
  }
  const measuredPace = paceStatus.status === 'measured' && ref && representative !== null;
  const areaLosses = measuredPace
    ? areas
        .flatMap((area) => {
          const seconds = median(area.runs.map((run) => run.seconds));
          return area.reference && seconds !== null ? [{ area: area.name, seconds: round(seconds - area.reference.seconds, 3) }] : [];
        })
        .sort((a, b) => b.seconds - a.seconds)
    : [];
  const speedDelta = (pick: (run: AreaRunInput) => number, refPick: (r: NonNullable<AreaInput['reference']>) => number) => {
    if (!measuredPace) return null;
    const deltas = areas.flatMap((area) => {
      const m = median(area.runs.map(pick));
      return area.reference && m !== null ? [m - refPick(area.reference)] : [];
    });
    const m = mean(deltas);
    return m === null ? null : round(m, 1);
  };

  // --- Consistency
  const consistencyOk = paceLaps.length >= elig.minConsistencyLaps;
  const lapCv = consistencyOk ? robustCvPct(paceTimes) : null;
  const sd = consistencyOk ? standardDeviation(paceTimes) : null;
  const paceMedian = median(paceTimes);
  const areaCvs = areas.flatMap((area) => {
    if (area.runs.length < elig.minAreaRuns) return [];
    const cv = robustCvPct(area.runs.map((run) => run.seconds));
    return cv === null ? [] : [{ area: area.name, cvPct: round(cv, 2) }];
  });
  const mistakes =
    consistencyOk && paceMedian !== null ? cleanCandidates.filter((lap) => lap.lapSeconds > paceMedian * (1 + elig.mistakePct / 100)).length : 0;
  let longestRun = 0;
  let run = 0;
  for (const lap of [...input.laps].sort((a, b) => a.lapNumber - b.lapNumber)) {
    run = classOf.get(lap.id) === 'clean' ? run + 1 : 0;
    longestRun = Math.max(longestRun, run);
  }
  const ordered = [...paceLaps].sort((a, b) => a.lapNumber - b.lapNumber).map((lap) => lap.lapSeconds);

  // --- Clean driving: every lap, as an incident on an out lap still happened
  const incidentChannel = input.laps.some((lap) => lap.incidents !== null);
  const inc = config.incidents;
  let penalty = 0;
  let offTrackLaps = 0;
  let contactLaps = 0;
  let points = 0;
  for (const lap of input.laps) {
    const p = lap.incidents ?? 0;
    points += p;
    if (lap.offTrack) offTrackLaps++;
    const contact = p >= inc.contactPoints;
    if (contact) contactLaps++;
    // One event can show as both an off-track flag and incident points; the larger is counted, never both
    const incidentPart = (p / inc.pointsPerPenalty) * (contact ? inc.contactWeight : 1);
    penalty += Math.min(inc.maxLapPenalty, Math.max(lap.offTrack ? inc.offTrackPenalty : 0, incidentPart));
  }
  const lapCount = input.laps.length;
  const distanceKm = input.trackLengthFeet ? lapCount * input.trackLengthFeet * KM_PER_FOOT : null;
  // Normalized by laps and by distance: the geometric mean of the lap count and the distance in typical laps
  const denominator = distanceKm !== null ? Math.sqrt(lapCount * (distanceKm / inc.referenceLapKm)) : lapCount;
  // A string of pit laps or failed recordings cannot earn a perfect clean-driving score.
  const cleanOk = lapCount >= elig.minSessionLaps && (penalty > 0 || cleanCandidates.length >= elig.minSessionLaps);

  // --- Braking
  const brakingAreas = areas.filter((area) => area.runs.length >= elig.minAreaRuns && (median(area.runs.map((r) => r.maxBrakePct)) ?? 0) >= BRAKING_ZONE_PCT);
  const brakeSds = brakingAreas.flatMap((area) => {
    const feet = finite(area.runs.map((r) => r.brakeFeet));
    const sdFt = feet.length >= elig.minAreaRuns ? standardDeviation(feet) : null;
    return sdFt === null ? [] : [{ area: area.name, brakepointSdFt: round(sdFt, 1) }];
  });
  const peakSds = finite(brakingAreas.map((area) => standardDeviation(area.runs.map((r) => r.maxBrakePct))));
  const coasts = finite(brakingAreas.map((area) => median(finite(area.runs.map((r) => r.coastSeconds)))));
  const brakingRuns = brakingAreas.flatMap((area) => area.runs);
  const turnIns = finite(brakingRuns.map((r) => r.brakeAtTurnInPct));

  // --- Throttle
  const pickupRuns = areas.flatMap((area) => area.runs.filter((r) => r.pickupFeet !== null).map((r) => ({ ...r, area: area.name })));
  const pickupSds = areas.flatMap((area) => {
    const feet = finite(area.runs.map((r) => r.pickupFeet));
    const sdFt = feet.length >= elig.minAreaRuns ? standardDeviation(feet) : null;
    return sdFt === null ? [] : [sdFt];
  });
  const correctionsByArea = areas.flatMap((area) => {
    const c = finite(area.runs.filter((r) => r.pickupFeet !== null).map((r) => r.throttleCorrections));
    return c.length >= elig.minAreaRuns ? [{ area: area.name, corrections: round(mean(c)!, 2) }] : [];
  });

  // --- Steering: swings beyond turning in and unwinding (the 4° reversal threshold already ignores sampling noise)
  const steeringRuns = areas.flatMap((area) => area.runs.filter((r) => r.steeringReversals !== null));
  const steeringByArea = areas.flatMap((area) => {
    const c = finite(area.runs.map((r) => r.steeringReversals)).map((n) => Math.max(0, n - 1));
    return c.length >= elig.minAreaRuns ? [{ area: area.name, corrections: round(mean(c)!, 2) }] : [];
  });
  const angleCvs = areas.flatMap((area) => {
    const angles = finite(area.runs.map((r) => r.steeringMaxDeg));
    const m = mean(angles);
    const s = standardDeviation(angles);
    return angles.length >= elig.minAreaRuns && m !== null && s !== null && m >= STEERING_CV_MIN_DEG ? [(s / m) * 100] : [];
  });

  // --- Racing line, against the driver's own fastest line through each area
  const lineByArea = areas.flatMap((area) => {
    const offsets = finite(area.runs.filter((r) => !r.isLineReference).map((r) => (r.lineOffsetM === null ? null : Math.abs(r.lineOffsetM))));
    return offsets.length >= elig.minAreaRuns - 1 && offsets.length > 0 ? [{ area: area.name, offsetM: round(median(offsets)!, 2), runs: offsets.length }] : [];
  });

  // --- Vehicle stability (sideslip from VelocityX/VelocityY with generic GT3 geometry: approximate)
  const slideRuns = areas.flatMap((area) => area.runs.filter((r) => r.peakSideslipDeg !== null).map((r) => ({ area: area.name, slid: r.peakSideslipDeg! >= config.stability.slideDeg })));
  const slidesByArea = [...new Set(slideRuns.map((r) => r.area))].map((area) => ({ area, slides: slideRuns.filter((r) => r.area === area && r.slid).length }));

  const noAreas = input.areas.length === 0;
  const techniqueStatus = (measured: boolean, hasChannel: boolean, channelReason: string): Status =>
    measured ? { status: 'measured' } : noAreas ? { status: 'unavailable', reason: 'noFocusAreas' } : !hasChannel ? { status: 'unavailable', reason: channelReason } : { status: 'insufficient', reason: 'notEnoughRuns' };
  const hasSteering = input.areas.some((a) => a.runs.some((r) => r.steeringReversals !== null));
  const hasLine = input.areas.some((a) => a.runs.some((r) => r.lineOffsetM !== null));
  const hasSideslip = input.areas.some((a) => a.runs.some((r) => r.peakSideslipDeg !== null));

  const worstBrake = worst(brakeSds, (a) => a.brakepointSdFt);
  const metrics: SessionMetrics = {
    methodology: METHODOLOGY_VERSION,
    wet,
    laps: { total: lapCount, clean: cleanCandidates.length, pace: paceLaps.length, excluded },
    pace: {
      ...paceStatus,
      laps: paceLaps.length,
      referenceId: ref?.id ?? null,
      referenceLabel: ref?.label ?? null,
      referenceSeconds: ref?.lapSeconds ?? null,
      representativeSeconds: representative === null ? null : round(representative, 3),
      medianSeconds: paceMedian === null ? null : round(paceMedian, 3),
      bestSeconds: sortedPace.length ? round(sortedPace[0], 3) : null,
      deficitPct: measuredPace ? round((representative! / ref!.lapSeconds - 1) * 100, 3) : null,
      referenceConfidence: round(refConfidence, 3),
      trackTempDiffC: tempDiff,
      unknownReferenceConditions: unknownConditions,
      areaLosses,
      minSpeedDeltaMph: speedDelta((r) => r.minSpeedMph, (r) => r.minSpeedMph),
      exitSpeedDeltaMph: speedDelta((r) => r.exitSpeedMph, (r) => r.exitSpeedMph),
    },
    consistency: {
      ...(consistencyOk ? { status: 'measured' } : { status: 'insufficient', reason: 'notEnoughCleanLaps' }),
      laps: paceLaps.length,
      lapCvPct: lapCv === null ? null : round(lapCv, 3),
      lapSdPct: sd !== null && paceMedian ? round((sd / paceMedian) * 100, 3) : null,
      areaCvPct: areaCvs.length ? round(mean(areaCvs.map((a) => a.cvPct))!, 3) : null,
      worstArea: worst(areaCvs, (a) => a.cvPct),
      mistakeRate: consistencyOk && cleanCandidates.length ? round(mistakes / cleanCandidates.length, 3) : null,
      longestCleanRun: longestRun,
      degradationSecondsPerLap: (() => {
        const s = slope(ordered);
        return s === null ? null : round(s, 3);
      })(),
    },
    cleanDriving: {
      ...(cleanOk ? { status: 'measured' } : { status: 'insufficient', reason: 'notEnoughLaps' }),
      laps: lapCount,
      offTrackLaps,
      incidentPoints: incidentChannel ? points : null,
      contactLaps,
      penaltyPerLap: cleanOk && denominator > 0 ? round(penalty / denominator, 4) : null,
      distanceKm: distanceKm === null ? null : round(distanceKm, 2),
      incidentsPer100Km: distanceKm && incidentChannel ? round((points / distanceKm) * 100, 2) : null,
      incidentChannel,
    },
    braking: {
      ...techniqueStatus(brakeSds.length > 0, true, 'noBrakingZones'),
      runs: brakingRuns.length,
      areas: brakingAreas.length,
      brakepointSdFt: brakeSds.length ? round(mean(brakeSds.map((a) => a.brakepointSdFt))!, 2) : null,
      peakBrakeSdPct: peakSds.length ? round(mean(peakSds)!, 2) : null,
      coastSeconds: coasts.length ? round(mean(coasts)!, 3) : null,
      trailBrakeShare: turnIns.length ? round(turnIns.filter((p) => p >= TRAIL_BRAKE_PCT).length / turnIns.length, 3) : null,
      worstArea: worstBrake,
    },
    throttle: {
      ...techniqueStatus(correctionsByArea.length > 0, true, 'noThrottlePickups'),
      runs: pickupRuns.length,
      corrections: correctionsByArea.length ? round(mean(correctionsByArea.map((a) => a.corrections))!, 3) : null,
      pickupSdFt: pickupSds.length ? round(mean(pickupSds)!, 2) : null,
      timeToFullSeconds: (() => {
        const t = median(finite(pickupRuns.map((r) => r.pickupToFullSeconds)));
        return t === null ? null : round(t, 3);
      })(),
      worstArea: worst(correctionsByArea, (a) => a.corrections),
    },
    steering: {
      ...techniqueStatus(steeringByArea.length > 0, hasSteering, 'noSteeringChannel'),
      runs: steeringRuns.length,
      corrections: steeringByArea.length ? round(mean(steeringByArea.map((a) => a.corrections))!, 3) : null,
      angleCvPct: angleCvs.length ? round(mean(angleCvs)!, 2) : null,
      worstArea: worst(steeringByArea, (a) => a.corrections),
    },
    racingLine: {
      ...techniqueStatus(lineByArea.length > 0, hasLine, 'noTrackPositions'),
      runs: lineByArea.reduce((n, a) => n + a.runs, 0),
      lineOffsetM: lineByArea.length ? round(mean(lineByArea.map((a) => a.offsetM))!, 3) : null,
      worstArea: (() => {
        const w = worst(lineByArea, (a) => a.offsetM);
        return w ? { area: w.area, offsetM: w.offsetM } : null;
      })(),
    },
    stability: {
      ...techniqueStatus(slideRuns.length >= elig.minAreaRuns, hasSideslip, 'noVelocityChannels'),
      runs: slideRuns.length,
      slideRate: slideRuns.length >= elig.minAreaRuns ? round(slideRuns.filter((r) => r.slid).length / slideRuns.length, 3) : null,
      worstArea: (() => {
        const w = worst(slidesByArea, (a) => a.slides);
        return w && w.slides > 0 ? w : null;
      })(),
    },
  };
  return { metrics, laps: lapClasses };
}

const unavailable = (status: Status): CategoryResult => ({
  status: status.status === 'insufficient' ? 'insufficient' : 'unavailable',
  score: null,
  confidence: 0,
  evidenceLaps: 0,
  subScores: {},
  reasons: status.reason ? [{ code: status.reason }] : [],
  strengths: [],
  weaknesses: [],
});

// Rounds a score for storage; the engine keeps working with the stored value, so replays match exactly
const score2 = (value: number) => round(clamp(value, 0, 100), 4);

function category(subScores: Record<string, number | null>, weights: Record<string, number>, confidence: number, evidenceLaps: number): CategoryResult {
  const score = weighted(Object.entries(subScores).map(([key, value]) => ({ value, weight: weights[key] ?? 0 })));
  const kept: Record<string, number> = {};
  for (const [key, value] of Object.entries(subScores)) if (value !== null) kept[key] = round(value, 2);
  return {
    status: score === null ? 'insufficient' : 'available',
    score: score === null ? null : score2(score),
    confidence: round(clamp(confidence, 0, 1), 4),
    evidenceLaps,
    subScores: kept,
    reasons: [],
    strengths: [],
    weaknesses: [],
  };
}

// A weakness for each sub-score below WEAKNESS_SCORE, worst first
function weaknessesOf(result: CategoryResult, describe: Record<string, Reason | null>): Reason[] {
  return Object.entries(result.subScores)
    .filter(([key, value]) => value < WEAKNESS_SCORE && describe[key])
    .sort((a, b) => a[1] - b[1])
    .map(([key]) => describe[key]!);
}

export function scoreSession(metrics: SessionMetrics, config: DriverRatingConfig): SessionResult {
  const a = config.anchors;
  const results = {} as Record<RatingCategory, CategoryResult>;

  // Pace
  const p = metrics.pace;
  if (p.status !== 'measured' || p.deficitPct === null) results.pace = unavailable(p);
  else {
    const r = category({ deficit: scoreFrom(a.paceDeficitPct, p.deficitPct) }, { deficit: 1 }, p.referenceConfidence * Math.min(1, p.laps / PACE_FULL_LAPS), p.laps);
    const deficit = round(p.deficitPct, 1);
    if (p.unknownReferenceConditions) r.reasons.push({ code: 'unknownReferenceConditions' });
    if (p.trackTempDiffC !== null && p.trackTempDiffC > config.pace.maxTrackTempDiffC) r.reasons.push({ code: 'trackTempDiff', params: { tempC: p.trackTempDiffC } });
    if (r.score! >= STRENGTH_SCORE) r.strengths.push({ code: 'paceClose', params: { pct: Math.max(0, deficit) } });
    else r.weaknesses.push({ code: 'paceDeficit', params: { pct: deficit } });
    const loss = p.areaLosses[0];
    if (loss && loss.seconds > 0.05) r.weaknesses.push({ code: 'areaLoss', params: { area: loss.area, seconds: round(loss.seconds, 2) } });
    const gain = p.areaLosses[p.areaLosses.length - 1];
    if (gain && gain.seconds < -0.02) r.strengths.push({ code: 'areaGain', params: { area: gain.area, seconds: round(-gain.seconds, 2) } });
    results.pace = r;
  }

  // Consistency
  const c = metrics.consistency;
  if (c.status !== 'measured') results.consistency = unavailable(c);
  else {
    const r = category(
      {
        lap: c.lapCvPct === null ? null : scoreFrom(a.lapCvPct, c.lapCvPct),
        area: c.areaCvPct === null ? null : scoreFrom(a.areaCvPct, c.areaCvPct),
        mistakes: c.mistakeRate === null ? null : scoreFrom(a.mistakeRate, c.mistakeRate),
      },
      { lap: 0.55, area: 0.25, mistakes: 0.2 },
      Math.min(1, c.laps / CONSISTENCY_FULL_LAPS),
      c.laps
    );
    r.weaknesses = weaknessesOf(r, {
      lap: c.lapCvPct === null ? null : { code: 'lapVariation', params: { pct: round(c.lapCvPct, 2) } },
      area: c.worstArea ? { code: 'areaVariation', params: { area: c.worstArea.area, pct: round(c.worstArea.cvPct, 1) } } : null,
      mistakes: c.mistakeRate === null ? null : { code: 'mistakes', params: { pct: Math.round(c.mistakeRate * 100) } },
    });
    if (r.score !== null && r.score >= STRENGTH_SCORE) r.strengths.push({ code: 'consistentLaps', params: { pct: round(c.lapCvPct ?? 0, 2) } });
    results.consistency = r;
  }

  // Clean driving
  const k = metrics.cleanDriving;
  if (k.status !== 'measured' || k.penaltyPerLap === null) results.cleanDriving = unavailable(k);
  else {
    const value = 100 * Math.exp(-config.incidents.decay * k.penaltyPerLap);
    const r = category({ incidents: value }, { incidents: 1 }, Math.min(1, k.laps / CLEAN_FULL_LAPS) * (k.incidentChannel ? 1 : NO_INCIDENT_CHANNEL_CONFIDENCE), k.laps);
    if (!k.incidentChannel) r.reasons.push({ code: 'incidentPointsUnavailable' });
    if (k.contactLaps > 0) r.reasons.push({ code: 'contactUncertain', params: { laps: k.contactLaps } });
    if (r.score! < WEAKNESS_SCORE) {
      if (k.offTrackLaps > 0) r.weaknesses.push({ code: 'offTracks', params: { n: k.offTrackLaps, laps: k.laps } });
      if (k.incidentPoints) r.weaknesses.push({ code: 'incidentPoints', params: { points: k.incidentPoints, laps: k.laps } });
    } else if (r.score! >= STRENGTH_SCORE) r.strengths.push({ code: 'cleanSession', params: { laps: k.laps } });
    results.cleanDriving = r;
  }

  // Braking
  const b = metrics.braking;
  if (b.status !== 'measured') results.braking = unavailable(b);
  else {
    const r = category(
      {
        brakepoint: b.brakepointSdFt === null ? null : scoreFrom(a.brakepointSdFt, b.brakepointSdFt),
        peak: b.peakBrakeSdPct === null ? null : scoreFrom(a.peakBrakeSdPct, b.peakBrakeSdPct),
        coast: b.coastSeconds === null ? null : scoreFrom(a.coastSeconds, b.coastSeconds),
        trail: b.trailBrakeShare === null ? null : scoreFrom(a.trailBrakeShare, b.trailBrakeShare),
      },
      { brakepoint: 0.4, peak: 0.2, coast: 0.25, trail: 0.15 },
      Math.min(1, b.runs / TECHNIQUE_FULL_RUNS),
      metrics.laps.pace
    );
    r.weaknesses = weaknessesOf(r, {
      brakepoint: b.brakepointSdFt === null ? null : { code: 'brakepointVariation', params: { distanceFt: round(b.brakepointSdFt, 0), ...(b.worstArea ? { area: b.worstArea.area } : {}) } },
      peak: b.peakBrakeSdPct === null ? null : { code: 'peakBrakeVariation', params: { pct: round(b.peakBrakeSdPct, 0) } },
      coast: b.coastSeconds === null ? null : { code: 'coasting', params: { seconds: round(b.coastSeconds, 2) } },
      trail: b.trailBrakeShare === null ? null : { code: 'noTrailBraking', params: { pct: Math.round(b.trailBrakeShare * 100) } },
    });
    if (r.score! >= STRENGTH_SCORE) r.strengths.push({ code: 'repeatableBraking' });
    results.braking = r;
  }

  // Throttle
  const t = metrics.throttle;
  if (t.status !== 'measured') results.throttle = unavailable(t);
  else {
    const r = category(
      {
        corrections: t.corrections === null ? null : scoreFrom(a.throttleCorrections, t.corrections),
        pickup: t.pickupSdFt === null ? null : scoreFrom(a.pickupSdFt, t.pickupSdFt),
        toFull: t.timeToFullSeconds === null ? null : scoreFrom(a.timeToFullSeconds, t.timeToFullSeconds),
      },
      { corrections: 0.4, pickup: 0.3, toFull: 0.3 },
      Math.min(1, t.runs / TECHNIQUE_FULL_RUNS),
      metrics.laps.pace
    );
    r.weaknesses = weaknessesOf(r, {
      corrections: t.corrections === null ? null : { code: 'throttleCorrections', params: { n: round(t.corrections, 1), ...(t.worstArea ? { area: t.worstArea.area } : {}) } },
      pickup: t.pickupSdFt === null ? null : { code: 'pickupVariation', params: { distanceFt: round(t.pickupSdFt, 0) } },
      toFull: t.timeToFullSeconds === null ? null : { code: 'slowToFull', params: { seconds: round(t.timeToFullSeconds, 1) } },
    });
    if (r.score! >= STRENGTH_SCORE) r.strengths.push({ code: 'committedThrottle' });
    results.throttle = r;
  }

  // Steering
  const s = metrics.steering;
  if (s.status !== 'measured') results.steering = unavailable(s);
  else {
    const r = category(
      {
        corrections: s.corrections === null ? null : scoreFrom(a.steeringCorrections, s.corrections),
        angle: s.angleCvPct === null ? null : scoreFrom(a.steeringAngleCvPct, s.angleCvPct),
      },
      { corrections: 0.6, angle: 0.4 },
      Math.min(1, s.runs / TECHNIQUE_FULL_RUNS),
      metrics.laps.pace
    );
    r.weaknesses = weaknessesOf(r, {
      corrections: s.corrections === null ? null : { code: 'steeringCorrections', params: { n: round(s.corrections, 1), ...(s.worstArea ? { area: s.worstArea.area } : {}) } },
      angle: s.angleCvPct === null ? null : { code: 'steeringVariation', params: { pct: round(s.angleCvPct, 0) } },
    });
    if (r.score! >= STRENGTH_SCORE) r.strengths.push({ code: 'smoothSteering' });
    results.steering = r;
  }

  // Racing line
  const l = metrics.racingLine;
  if (l.status !== 'measured' || l.lineOffsetM === null) results.racingLine = unavailable(l);
  else {
    const r = category({ line: scoreFrom(a.lineOffsetM, l.lineOffsetM) }, { line: 1 }, Math.min(1, l.runs / TECHNIQUE_FULL_RUNS), metrics.laps.pace);
    r.weaknesses = weaknessesOf(r, { line: { code: 'lineVariation', params: { distanceM: round(l.lineOffsetM, 1), ...(l.worstArea ? { area: l.worstArea.area } : {}) } } });
    if (r.score! >= STRENGTH_SCORE) r.strengths.push({ code: 'repeatableLine' });
    results.racingLine = r;
  }

  // Vehicle stability
  const v = metrics.stability;
  if (v.status !== 'measured' || v.slideRate === null) results.stability = unavailable(v);
  else {
    const r = category({ slides: scoreFrom(a.slideRate, v.slideRate) }, { slides: 1 }, Math.min(config.stability.maxConfidence, v.runs / TECHNIQUE_FULL_RUNS), metrics.laps.pace);
    r.reasons.push({ code: 'stabilityApproximate' });
    r.weaknesses = weaknessesOf(r, { slides: { code: 'slides', params: { pct: Math.round(v.slideRate * 100), ...(v.worstArea ? { area: v.worstArea.area } : {}) } } });
    if (r.score! >= STRENGTH_SCORE) r.strengths.push({ code: 'stableCar' });
    results.stability = r;
  }

  return summarizeCategories(results, metrics.laps.total, config);
}

// Shared with the Admin simulator, which supplies hypothetical scores before pace coupling.
export function summarizeCategories(categories: SessionResult['categories'], laps: number, config: DriverRatingConfig): SessionResult {
  const results = { ...categories };
  const r = results.consistency;
  const pace = results.pace;
  // Driving slowly can't buy consistency: it's held within reach of the pace actually shown
  if (r.score !== null && pace.status === 'available' && r.score > pace.score! + config.pace.consistencyCoupling) {
    results.consistency = { ...r, score: score2(pace.score! + config.pace.consistencyCoupling), reasons: [...r.reasons, { code: 'limitedByPace' }] };
  }

  const total = RATING_CATEGORIES.reduce((n, key) => n + config.weights[key], 0);
  const available = RATING_CATEGORIES.filter((key) => results[key].status === 'available' && config.weights[key] > 0);
  const performance = weighted(available.map((key) => ({ value: results[key].score, weight: config.weights[key] })));
  const confidence = total > 0 ? available.reduce((n, key) => n + config.weights[key] * results[key].confidence, 0) / total : 0;

  // A session is assessed when it has enough laps and evidence for at least one category. Only the categories with
  // evidence move the driver's history, so a session of nothing but spins still counts against clean driving even
  // though it has no clean laps for pace or consistency.
  const reasons: Reason[] = [];
  if (laps < config.eligibility.minSessionLaps) reasons.push({ code: 'notEnoughLaps', params: { n: laps, min: config.eligibility.minSessionLaps } });
  if (available.length === 1 && available[0] === 'cleanDriving' && results.cleanDriving.score === 100)
    reasons.push({ code: 'notEnoughCleanLaps' });
  if (available.length === 0) reasons.push({ code: 'notEnoughEvidence' });
  const assessed = reasons.length === 0 && performance !== null;
  return {
    status: assessed ? 'assessed' : 'insufficient',
    reasons,
    performance: assessed ? score2(performance!) : null,
    confidence: round(confidence, 4),
    categories: results,
  };
}

// Both stages at once
export function assessSession(input: SessionInput, config: DriverRatingConfig) {
  const { metrics, laps } = measureSession(input, config);
  return { metrics, laps, result: scoreSession(metrics, config) };
}

// The track without its layout ("Testville Park (Grand Prix)" is Testville Park), like My Dashboard's track count
const physicalTrack = (track: string) => track.replace(/\s*\([^()]*\)\s*$/, '').trim();

// Which car and track combination the session is, and the contexts its performance counts toward
export function sessionIdentity(input: SessionInput, wet: boolean | null): { combo: string; contexts: { kind: 'simulator' | 'car' | 'carClass' | 'track' | 'layout' | 'carTrack' | 'conditions'; key: string; label: string }[] } {
  const car = input.car.trim();
  const layoutKey = (input.trackKey ?? input.track).trim().toLowerCase();
  const combo = `${input.simulator}|${car.toLowerCase()}|${layoutKey}`;
  const contexts: ReturnType<typeof sessionIdentity>['contexts'] = [
    { kind: 'simulator', key: input.simulator, label: input.simulator },
    { kind: 'car', key: car.toLowerCase(), label: car },
    { kind: 'track', key: physicalTrack(input.track).toLowerCase(), label: physicalTrack(input.track) },
    { kind: 'layout', key: layoutKey, label: input.track },
    { kind: 'carTrack', key: `${car.toLowerCase()}|${layoutKey}`, label: `${car} · ${input.track}` },
  ];
  if (input.carClass) contexts.push({ kind: 'carClass', key: input.carClass.toLowerCase(), label: input.carClass });
  if (wet !== null) contexts.push({ kind: 'conditions', key: wet ? 'wet' : 'dry', label: wet ? 'wet' : 'dry' });
  return { combo, contexts };
}
