// Post-session Rotation Model analysis: runs src/lib/rotationModel.ts (the same model, settings and calibrations
// as the collector's live overlay) over recorded lap CSVs, and sums up the understeer and oversteer events.
// Imports with .ts extensions so Node can run it directly too (scripts/rotation-calibrate.mjs).

import {
  RotationModel,
  type CornerPhase,
  type RotationCalibration,
  type RotationCapability,
  type RotationModelConfig,
  type RotationModelEvent,
  type RotationSample,
} from './rotationModel.ts';
import { carBalance } from './lapChannels.ts';

// Without these the model can't run at all
const REQUIRED_COLUMNS = ['SessionTime', 'Speed', 'SteeringWheelAngle', 'YawRate'] as const;

export type LapSamples = { samples: RotationSample[]; columns: string[]; missing: string[] };

// A lap CSV as the collector writes it (iRacing's names and units) as model samples. Cells that are empty or
// missing are null; nothing is filled in. Garage 61 exports have no SessionTime, so missing lists it.
export function rotationSamplesFromCsv(csv: string): LapSamples {
  const lines = csv.split(/\r?\n/);
  const columns = (lines[0] ?? '').split(',').map((c) => c.trim());
  const missing = REQUIRED_COLUMNS.filter((c) => !columns.includes(c));
  if (missing.length > 0) return { samples: [], columns, missing };

  const index = (name: string) => columns.indexOf(name);
  const at = {
    time: index('SessionTime'),
    speed: index('Speed'),
    steer: index('SteeringWheelAngle'),
    yawRate: index('YawRate'),
    yaw: index('Yaw'),
    vx: index('VelocityX'),
    vy: index('VelocityY'),
    lat: index('LatAccel'),
    long: index('LongAccel'),
    vert: index('VertAccel'),
    throttle: index('Throttle'),
    brake: index('Brake'),
    pct: index('LapDistPct'),
  };
  const samples: RotationSample[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '') continue;
    const cells = lines[i].split(',');
    const num = (column: number) => {
      if (column < 0) return null;
      const text = (cells[column] ?? '').trim();
      if (text === '') return null;
      const value = Number(text);
      return Number.isFinite(value) ? value : null;
    };
    samples.push({
      time: num(at.time),
      speed: num(at.speed),
      steeringWheelAngle: num(at.steer),
      yawRate: num(at.yawRate),
      yaw: num(at.yaw),
      velocityX: num(at.vx),
      velocityY: num(at.vy),
      latAccel: num(at.lat),
      longAccel: num(at.long),
      vertAccel: num(at.vert),
      throttle: num(at.throttle),
      brake: num(at.brake),
      lapDistPct: num(at.pct),
    });
  }
  // A column with no values at all is as missing as one that isn't there: a simulator leaves a channel it doesn't
  // give empty (ACC has no steering wheel angle), and the lap should say why it can't be analysed
  const fields: Record<(typeof REQUIRED_COLUMNS)[number], keyof RotationSample> = {
    SessionTime: 'time',
    Speed: 'speed',
    SteeringWheelAngle: 'steeringWheelAngle',
    YawRate: 'yawRate',
  };
  const empty = REQUIRED_COLUMNS.filter((c) => !samples.some((sample) => sample[fields[c]] !== null));
  if (empty.length > 0) return { samples: [], columns, missing: empty };
  return { samples, columns, missing };
}

export type RotationSummary = {
  understeerEvents: number;
  oversteerEvents: number;
  understeerSeconds: number;
  oversteerSeconds: number;
  averageUndersteerSeverity: number | null;
  averageOversteerSeverity: number | null;
  maxUndersteerSeverity: number | null;
  maxOversteerSeverity: number | null;
  // Events by the corner phase they started in
  byPhase: Record<'UNDERSTEER' | 'OVERSTEER', Record<CornerPhase, number>>;
  // Events that started on the brakes (Brake ≥ the config's brakeOn) / on the throttle (≥ throttleExit)
  onBrake: Record<'UNDERSTEER' | 'OVERSTEER', number>;
  onThrottle: Record<'UNDERSTEER' | 'OVERSTEER', number>;
  oversteerTypes: Record<'ENTRY' | 'MID_CORNER' | 'POWER_ON', number>;
};

export type ApproximateBalanceSummary = {
  laps: number;
  hasSideslip: boolean;
  // Mean front-minus-rear slip angle (degrees, + understeer, - oversteer) across cornering samples
  avgBalanceDeg: number | null;
  entryDeg: number | null;
  midDeg: number | null;
  exitDeg: number | null;
  peakUndersteerDeg: number | null;
  peakOversteerDeg: number | null;
  peakSideslipDeg: number | null;
  // Mean yaw gain: deg/s of yaw per 100° of steering wheel across cornering samples
  yawPer100Steer: number | null;
};

export type LapRotation = {
  lapId: number | string;
  lapNumber: number | null;
  car: string | null;
  // false when the CSV lacks what the model needs
  supported: boolean;
  reason: string | null;
  capability: RotationCapability | null; // YAW_ONLY for laps recorded before VelocityX/VelocityY were saved
  calibrationId: string | null;
  calibrated: boolean;
  liveBaseline: boolean;
  approximateBalance: ApproximateBalanceSummary | null;
  modelVersion: string;
  // Share of samples the model could judge (fast enough, calibrated or fallback, no bumps, ...)
  validShare: number;
  events: RotationModelEvent[];
  summary: RotationSummary;
};

// The same place on several laps: events that keep happening there
export type RecurringRotationIssue = {
  eventType: 'UNDERSTEER' | 'OVERSTEER';
  lapDistPct: number;
  laps: number;
  events: number;
  averageSeverity: number;
  cornerPhase: CornerPhase;
};

export type SessionRotation = {
  laps: LapRotation[];
  summary: RotationSummary;
  recurring: RecurringRotationIssue[];
  calibrated: boolean;
  liveBaseline: boolean;
  approximateBalance: ApproximateBalanceSummary | null;
};

// Events within this much of a lap of each other are the same place on track
const SAME_PLACE_PCT = 0.01;

export function summarizeRotationEvents(events: RotationModelEvent[], config: RotationModelConfig): RotationSummary {
  const of = (type: 'UNDERSTEER' | 'OVERSTEER') => events.filter((e) => e.eventType === type);
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const max = (xs: number[]) => (xs.length ? Math.max(...xs) : null);
  const phases = (list: RotationModelEvent[]) => {
    const counts: Record<CornerPhase, number> = { STRAIGHT: 0, ENTRY: 0, MID_CORNER: 0, EXIT: 0 };
    for (const e of list) counts[e.cornerPhase]++;
    return counts;
  };
  const us = of('UNDERSTEER');
  const os = of('OVERSTEER');
  const types = { ENTRY: 0, MID_CORNER: 0, POWER_ON: 0 };
  for (const e of os) if (e.oversteerType) types[e.oversteerType]++;
  const onBrake = (list: RotationModelEvent[]) => list.filter((e) => e.averageBrake >= config.phase.brakeOn).length;
  const onThrottle = (list: RotationModelEvent[]) => list.filter((e) => e.averageThrottle >= config.phase.throttleExit).length;
  return {
    understeerEvents: us.length,
    oversteerEvents: os.length,
    understeerSeconds: us.reduce((a, e) => a + e.durationMs / 1000, 0),
    oversteerSeconds: os.reduce((a, e) => a + e.durationMs / 1000, 0),
    averageUndersteerSeverity: mean(us.map((e) => e.averageSeverity)),
    averageOversteerSeverity: mean(os.map((e) => e.averageSeverity)),
    maxUndersteerSeverity: max(us.map((e) => e.peakSeverity)),
    maxOversteerSeverity: max(os.map((e) => e.peakSeverity)),
    byPhase: { UNDERSTEER: phases(us), OVERSTEER: phases(os) },
    onBrake: { UNDERSTEER: onBrake(us), OVERSTEER: onBrake(os) },
    onThrottle: { UNDERSTEER: onThrottle(us), OVERSTEER: onThrottle(os) },
    oversteerTypes: types,
  };
}

const RAD_TO_DEG = 180 / Math.PI;
const round1 = (value: number) => Math.round(value * 10) / 10;

function meanOrNull(values: number[], minCount = 1): number | null {
  if (values.length < minCount) return null;
  return round1(values.reduce((a, b) => a + b, 0) / values.length);
}

// Generic GT3 slip-angle balance (carBalance in lapChannels.ts) + steering-vs-yaw gain over cornering samples,
// used as an approximate fallback (labeled as approximate) when a car lacks a specific calibration.
export function summarizeApproximateBalance(samples: RotationSample[], config: RotationModelConfig): ApproximateBalanceSummary | null {
  const steerings: number[] = [];
  const speeds: number[] = [];
  const yawRates: number[] = [];
  const sideslips: number[] = [];
  let hasSideslip = false;

  for (const s of samples) {
    const steer = s.steeringWheelAngle;
    const speed = s.speed;
    const yawRate = s.yawRate;
    const vx = s.velocityX;
    const vy = s.velocityY;
    const beta =
      speed !== null && speed >= config.validity.minSpeedMps && vx !== null && vx !== undefined && vx > 0 && vy !== null && vy !== undefined
        ? Math.atan2(vy, vx)
        : NaN;
    if (Number.isFinite(beta)) hasSideslip = true;
    steerings.push(steer === null ? NaN : steer * config.conventions.steeringSign);
    speeds.push(speed === null ? NaN : speed);
    yawRates.push(yawRate === null ? NaN : yawRate);
    sideslips.push(beta);
  }

  const balance = hasSideslip ? carBalance({ steerings, speeds, handling: { yawRates, sideslips, rearWheelSlips: [] } }) : [];
  const allBal: number[] = [];
  const entryBal: number[] = [];
  const midBal: number[] = [];
  const exitBal: number[] = [];
  const sideslipOut: number[] = [];
  const yawGains: number[] = [];

  for (let i = 0; i < samples.length; i++) {
    const v = speeds[i];
    const r = yawRates[i];
    const steer = steerings[i];
    if (!Number.isFinite(v) || v < config.validity.minSpeedMps || !Number.isFinite(r) || Math.abs(r) < config.validity.minTurnYawRate) continue;

    if (Number.isFinite(steer) && Math.abs(steer) >= 0.03 && steer * r > 0) {
      yawGains.push((Math.abs(r) / Math.abs(steer)) * 100);
    }

    const bal = balance[i];
    if (Number.isFinite(bal)) {
      allBal.push(bal);
      const brake = samples[i].brake ?? 0;
      const throttle = samples[i].throttle ?? 0;
      if (brake >= config.phase.brakeOn) entryBal.push(bal);
      else if (throttle >= config.phase.throttleExit) exitBal.push(bal);
      else midBal.push(bal);
    }

    const beta = sideslips[i];
    if (Number.isFinite(beta)) {
      sideslipOut.push(-beta * Math.sign(r) * RAD_TO_DEG);
    }
  }

  if (allBal.length < 5 && yawGains.length < 5) return null;
  const posBal = allBal.filter((b) => b > 0);
  const negBal = allBal.filter((b) => b < 0).map((b) => -b);
  const posSlip = sideslipOut.filter((s) => s > 0);

  return {
    laps: 1,
    hasSideslip,
    avgBalanceDeg: meanOrNull(allBal, 5),
    entryDeg: meanOrNull(entryBal, 3),
    midDeg: meanOrNull(midBal, 3),
    exitDeg: meanOrNull(exitBal, 3),
    peakUndersteerDeg: posBal.length ? round1(Math.max(...posBal)) : allBal.length >= 5 ? 0 : null,
    peakOversteerDeg: negBal.length ? round1(Math.max(...negBal)) : allBal.length >= 5 ? 0 : null,
    peakSideslipDeg: posSlip.length ? round1(Math.max(...posSlip)) : sideslipOut.length >= 5 ? 0 : null,
    yawPer100Steer: meanOrNull(yawGains, 5),
  };
}

function combineApproximateBalances(items: ApproximateBalanceSummary[]): ApproximateBalanceSummary | null {
  if (items.length === 0) return null;
  const avg = (pick: (x: ApproximateBalanceSummary) => number | null) => {
    const vals = items.map(pick).filter((v): v is number => v !== null);
    return vals.length ? round1(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
  };
  const max = (pick: (x: ApproximateBalanceSummary) => number | null) => {
    const vals = items.map(pick).filter((v): v is number => v !== null);
    return vals.length ? round1(Math.max(...vals)) : null;
  };
  return {
    laps: items.length,
    hasSideslip: items.some((x) => x.hasSideslip),
    avgBalanceDeg: avg((x) => x.avgBalanceDeg),
    entryDeg: avg((x) => x.entryDeg),
    midDeg: avg((x) => x.midDeg),
    exitDeg: avg((x) => x.exitDeg),
    peakUndersteerDeg: max((x) => x.peakUndersteerDeg),
    peakOversteerDeg: max((x) => x.peakOversteerDeg),
    peakSideslipDeg: max((x) => x.peakSideslipDeg),
    yawPer100Steer: avg((x) => x.yawPer100Steer),
  };
}

// Fits an identified-bicycle baseline across a session's gentle corners for uncalibrated laps, matching
// RotationModel's steady-cornering filter so even Lap 1 benefits from the full session baseline.
function fitSessionLiveCalibration(sampleSets: RotationSample[][], config: RotationModelConfig): RotationCalibration | null {
  const val = config.validity;
  const f = config.filters;
  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  let count = 0;
  let minV = Infinity;
  let maxV = -Infinity;

  for (const samples of sampleSets) {
    let prevTime: number | null = null;
    let warm = 0;
    let speedF: number | null = null;
    let steerF: number | null = null;
    let yawRateF: number | null = null;
    let vxF: number | null = null;
    let vyF: number | null = null;
    let latAccelF: number | null = null;
    let prevSteer: number | null = null;
    let steerRateF: number | null = null;
    let prevYawRate: number | null = null;
    let yawAccelF: number | null = null;
    let vertBase: number | null = null;
    let bumpTimer = 0;
    let latPeak = 0;
    const lp = (prev: number | null, x: number, dt: number, tau: number) =>
      prev === null || tau <= 0 ? x : prev + (1 - Math.exp(-dt / tau)) * (x - prev);

    for (const s of samples) {
      if (s.time === null || !Number.isFinite(s.time) || s.isOnTrack === false || s.speed === null || s.steeringWheelAngle === null || s.yawRate === null) {
        prevTime = s.time ?? prevTime;
        warm = 0;
        speedF = steerF = yawRateF = vxF = vyF = latAccelF = prevSteer = steerRateF = prevYawRate = yawAccelF = vertBase = null;
        bumpTimer = 0;
        continue;
      }
      const dt = prevTime !== null && speedF !== null ? s.time - prevTime : 0;
      if (dt < 0 || dt > val.maxSampleGapSeconds) {
        prevTime = s.time;
        warm = 0;
        speedF = steerF = yawRateF = vxF = vyF = latAccelF = prevSteer = steerRateF = prevYawRate = yawAccelF = vertBase = null;
        bumpTimer = 0;
        continue;
      }
      prevTime = s.time;
      warm = speedF === null ? 0 : warm + dt;
      const v = (speedF = lp(speedF, s.speed, dt, f.speedTau));
      const steer = (steerF = lp(steerF, s.steeringWheelAngle * config.conventions.steeringSign, dt, f.steeringTau));
      const r = (yawRateF = lp(yawRateF, s.yawRate, dt, f.yawRateTau));
      const steerRate = (steerRateF = prevSteer === null || dt <= 0 ? 0 : lp(steerRateF, (steer - prevSteer) / dt, dt, f.derivativeTau));
      prevSteer = steer;
      const yawAccel = (yawAccelF = prevYawRate === null || dt <= 0 ? 0 : lp(yawAccelF, (r - prevYawRate) / dt, dt, f.derivativeTau));
      prevYawRate = r;

      let vRef = v;
      let sideslipDeg: number | null = null;
      if (s.velocityX !== null && s.velocityX !== undefined && s.velocityY !== null && s.velocityY !== undefined) {
        const vx = (vxF = lp(vxF, s.velocityX, dt, f.velocityTau));
        const vy = (vyF = lp(vyF, s.velocityY, dt, f.velocityTau));
        if (vx > 0) {
          vRef = vx;
          sideslipDeg = Math.abs(Math.atan2(vy, vx)) * RAD_TO_DEG;
        }
      }
      if (s.latAccel !== null && s.latAccel !== undefined) latAccelF = lp(latAccelF, s.latAccel, dt, f.latAccelTau);
      else latAccelF = null;
      const ayMag = latAccelF !== null ? Math.abs(latAccelF) : Math.abs(vRef * r);
      latPeak = Math.max(ayMag, latPeak * Math.exp(-dt / config.understeer.latAccelPeakDecayTau));
      if (s.vertAccel !== null && s.vertAccel !== undefined) {
        vertBase = lp(vertBase, s.vertAccel, dt, f.vertBaselineTau);
        bumpTimer = Math.abs(s.vertAccel - vertBase) > val.bumpVertAccelMps2 ? val.bumpHoldSeconds : Math.max(0, bumpTimer - dt);
      }

      const ayLive = s.latAccel !== null && s.latAccel !== undefined ? Math.abs(s.latAccel) : Math.abs(vRef * r);
      const ayCap = latPeak >= 10 ? 0.5 * latPeak : 8;
      if (
        count < 1800 &&
        warm >= val.warmupSeconds &&
        bumpTimer <= 0 &&
        vRef >= val.minSpeedMps &&
        Math.abs(steer) >= 0.03 &&
        Math.abs(r) >= val.minTurnYawRate &&
        steer * r > 0 &&
        Math.abs(steerRate) <= 0.3 &&
        Math.abs(yawAccel) <= 0.15 &&
        (s.brake ?? 0) <= 0.05 &&
        (s.longAccel === null || s.longAccel === undefined || Math.abs(s.longAccel) <= 3) &&
        (sideslipDeg === null || sideslipDeg <= 3) &&
        ayLive >= 1.5 &&
        ayLive <= ayCap
      ) {
        const y = (vRef * steer) / r;
        if (y >= 2 && y <= 500) {
          const x = vRef * vRef;
          count++;
          sumX += x;
          sumY += y;
          sumXX += x * x;
          sumXY += x * y;
          if (vRef < minV) minV = vRef;
          if (vRef > maxV) maxV = vRef;
        }
      }
    }
  }

  if (count < 45) return null;
  let a = sumY / count;
  let b = 0;
  if (count >= 90 && maxV - minV >= 12) {
    const det = count * sumXX - sumX * sumX;
    if (Math.abs(det) > 1e-6) {
      const bCand = (count * sumXY - sumX * sumY) / det;
      const aCand = (sumY - bCand * sumX) / count;
      const vHi = maxV + 10;
      if (
        aCand > 2 &&
        Math.abs(bCand) <= 0.2 &&
        aCand + bCand * val.minSpeedMps * val.minSpeedMps > 0.25 * aCand &&
        aCand + bCand * vHi * vHi > 0.25 * aCand
      ) {
        a = aCand;
        b = bCand;
      }
    }
  }
  if (!(a > 2)) return null;
  return {
    calibrationId: 'live-session-baseline',
    calibrationVersion: '1.0.0',
    carId: null,
    carNames: [],
    wheelbaseMeters: null,
    steeringRatio: null,
    cgToFrontAxleMeters: null,
    cgToRearAxleMeters: null,
    understeerGradient: null,
    effectiveSteerLength: a,
    effectiveUndersteerTerm: b,
    yawReferenceModel: 'identified-bicycle',
    yawGainMap: null,
    validSpeedRangeMps: [val.minSpeedMps, Math.max(maxV + 15, val.minSpeedMps + 20)],
    overrides: null,
    source: `live session fit (${count} steady samples)`,
  };
}

// One lap through the model. The model starts fresh on each lap (its filters warm up in the first 0.3 s).
// When calibration is null, falls back to sideslip+countersteer oversteer + live gentle-corner baseline
// (plus generic GT3 approximate balance), keeping calibrated=false so callers label it approximate.
export function analyzeRotationLap(
  lap: { id: number | string; lapNumber?: number | null; car?: string | null; csv: string },
  config: RotationModelConfig,
  calibration: RotationCalibration | null,
  liveCalibration: RotationCalibration | null = null
): LapRotation {
  const base = {
    lapId: lap.id,
    lapNumber: lap.lapNumber ?? null,
    car: lap.car ?? null,
    calibrationId: calibration?.calibrationId ?? null,
    calibrated: calibration !== null,
    modelVersion: config.modelVersion,
  };
  const { samples, missing } = rotationSamplesFromCsv(lap.csv);
  if (missing.length > 0) {
    return {
      ...base,
      supported: false,
      reason: `missing columns: ${missing.join(', ')}`,
      capability: null,
      liveBaseline: false,
      approximateBalance: null,
      validShare: 0,
      events: [],
      summary: summarizeRotationEvents([], config),
    };
  }

  const effectiveCalibration = calibration ?? liveCalibration;
  const model = new RotationModel(config, effectiveCalibration);
  const events: RotationModelEvent[] = [];
  let valid = 0;
  let full = 0;
  for (const sample of samples) {
    const result = model.update(sample);
    if (result.isValid) valid++;
    if (result.capability === 'FULL') full++;
    events.push(...model.takeEvents());
  }
  model.finish();
  events.push(...model.takeEvents());
  const approx = summarizeApproximateBalance(samples, config);
  const liveBaseline = calibration === null && (liveCalibration !== null || model.hasLiveBaseline);

  return {
    ...base,
    supported: valid > 0 || approx !== null,
    reason: valid > 0 || approx !== null ? null : 'uncalibrated',
    // Laps saved before the collector recorded VelocityX/VelocityY have no sideslip
    capability: full > 0 ? 'FULL' : 'YAW_ONLY',
    liveBaseline,
    approximateBalance: approx,
    validShare: samples.length ? valid / samples.length : 0,
    events: events.map((e) => (calibration ? e : { ...e, calibrationId: null })),
    summary: summarizeRotationEvents(events, config),
  };
}

// Several laps (e.g. a session), with what keeps happening at the same place lap after lap
export function analyzeRotationSession(
  laps: { id: number | string; lapNumber?: number | null; car?: string | null; csv: string }[],
  config: RotationModelConfig,
  calibrationFor: (car: string | null) => RotationCalibration | null
): SessionRotation {
  const liveByCar = new Map<string, RotationCalibration | null>();
  for (const lap of laps) {
    const car = lap.car ?? '';
    if (liveByCar.has(car) || calibrationFor(lap.car ?? null) !== null) continue;
    const carSamples = laps
      .filter((l) => (l.car ?? '') === car)
      .map((l) => rotationSamplesFromCsv(l.csv))
      .filter((parsed) => parsed.missing.length === 0)
      .map((parsed) => parsed.samples);
    liveByCar.set(car, carSamples.length > 0 ? fitSessionLiveCalibration(carSamples, config) : null);
  }

  const results = laps.map((lap) => {
    const cal = calibrationFor(lap.car ?? null);
    return analyzeRotationLap(lap, config, cal, cal ? null : liveByCar.get(lap.car ?? '') ?? null);
  });
  const all = results.flatMap((r) => r.events.map((e) => ({ lap: r.lapId, e })));

  // Group events of one type whose start is within SAME_PLACE_PCT (around the start/finish line too)
  const recurring: RecurringRotationIssue[] = [];
  for (const type of ['UNDERSTEER', 'OVERSTEER'] as const) {
    const placed = all.filter(({ e }) => e.eventType === type && e.lapDistPctStart !== null).sort((a, b) => (a.e.lapDistPctStart as number) - (b.e.lapDistPctStart as number));
    const groups: (typeof placed)[] = [];
    for (const item of placed) {
      const group = groups.at(-1);
      if (group && (item.e.lapDistPctStart as number) - (group.at(-1)!.e.lapDistPctStart as number) <= SAME_PLACE_PCT) group.push(item);
      else groups.push([item]);
    }
    if (groups.length > 1) {
      const first = groups[0];
      const last = groups.at(-1)!;
      if ((first[0].e.lapDistPctStart as number) + 1 - (last.at(-1)!.e.lapDistPctStart as number) <= SAME_PLACE_PCT) {
        groups[0] = [...last, ...first];
        groups.pop();
      }
    }
    for (const group of groups) {
      const lapsInGroup = new Set(group.map((g) => g.lap)).size;
      if (lapsInGroup < 2) continue;
      const phases = new Map<CornerPhase, number>();
      for (const { e } of group) phases.set(e.cornerPhase, (phases.get(e.cornerPhase) ?? 0) + 1);
      // Mean position on the circle of the lap, so a group across the line doesn't average to mid-lap
      const angle = Math.atan2(
        group.reduce((a, { e }) => a + Math.sin(2 * Math.PI * (e.lapDistPctStart as number)), 0),
        group.reduce((a, { e }) => a + Math.cos(2 * Math.PI * (e.lapDistPctStart as number)), 0)
      );
      recurring.push({
        eventType: type,
        lapDistPct: ((angle / (2 * Math.PI)) % 1 + 1) % 1,
        laps: lapsInGroup,
        events: group.length,
        averageSeverity: group.reduce((a, { e }) => a + e.averageSeverity, 0) / group.length,
        cornerPhase: [...phases.entries()].sort((a, b) => b[1] - a[1])[0][0],
      });
    }
  }
  recurring.sort((a, b) => b.laps - a.laps || b.averageSeverity - a.averageSeverity);

  const approxItems = results.map((r) => r.approximateBalance).filter((x): x is ApproximateBalanceSummary => x !== null);
  return {
    laps: results,
    summary: summarizeRotationEvents(
      all.map(({ e }) => e),
      config
    ),
    recurring,
    calibrated: results.some((r) => r.calibrated),
    liveBaseline: results.some((r) => r.liveBaseline),
    approximateBalance: combineApproximateBalances(approxItems),
  };
}
