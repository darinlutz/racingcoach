// Which Expert Reference suits a lap (docs/expert-references.md): exact simulator, car and track layout first (any
// mismatch rules a reference out), then the conditions, the setup and the reference's own quality. Never the fastest
// lap for being fastest. A manual choice (the preferred reference, or one picked) always wins. Pure.

import { conditionValue, isWet, type ReferenceConditions } from './conditions.ts';

export type SelectableReference = {
  id: string;
  simulator: string;
  carId: number | null;
  trackId: number | null;
  validationStatus: 'valid' | 'warnings' | 'invalid' | 'unvalidated';
  fullLap: boolean;
  averageSpacingM: number | null;
  coachingChannelCount: number;
  isPreferred: boolean;
  isArchived: boolean;
  conditions: ReferenceConditions | null;
};

export type SelectionContext = {
  simulator: string;
  carId: number;
  trackId: number;
  conditions?: ReferenceConditions | null;
  // A reference the user picked for this lap
  manualReferenceId?: string | null;
};

export type SelectionReason =
  | 'manual'
  | 'preferred'
  | 'sameSurface'
  | 'differentSurface'
  | 'surfaceUnknown'
  | 'closeTrackTemp'
  | 'farTrackTemp'
  | 'sameCompound'
  | 'differentCompound'
  | 'sameSetupType'
  | 'differentSetupType'
  | 'sameBuild'
  | 'fullLap'
  | 'fineResolution'
  | 'validated'
  | 'hasWarnings'
  | 'fuelClose'
  | 'fuelFar';

export type RankedReference = { id: string; score: number; reasons: SelectionReason[] };
export type ExcludedReference = { id: string; reason: 'archived' | 'invalid' | 'otherSimulator' | 'otherCar' | 'otherTrack' };

export function rankReferences(
  references: SelectableReference[],
  context: SelectionContext
): { ranked: RankedReference[]; excluded: ExcludedReference[]; recommended: RankedReference | null } {
  const ranked: RankedReference[] = [];
  const excluded: ExcludedReference[] = [];
  const mine = context.conditions ?? null;
  for (const ref of references) {
    if (ref.isArchived) excluded.push({ id: ref.id, reason: 'archived' });
    else if (ref.validationStatus === 'invalid') excluded.push({ id: ref.id, reason: 'invalid' });
    else if (ref.simulator !== context.simulator) excluded.push({ id: ref.id, reason: 'otherSimulator' });
    else if (ref.carId !== context.carId) excluded.push({ id: ref.id, reason: 'otherCar' });
    else if (ref.trackId !== context.trackId) excluded.push({ id: ref.id, reason: 'otherTrack' });
    else {
      const reasons: SelectionReason[] = [];
      let score = 0;
      if (context.manualReferenceId === ref.id) {
        reasons.push('manual');
        score += 10_000;
      }
      if (ref.isPreferred) {
        reasons.push('preferred');
        score += 1_000;
      }
      // Surface first: a dry reference for a wet lap is a poor guide
      const [a, b] = [isWet(ref.conditions), isWet(mine)];
      if (a === null || b === null) reasons.push('surfaceUnknown');
      else if (a === b) {
        reasons.push('sameSurface');
        score += 200;
      } else {
        reasons.push('differentSurface');
        score -= 300;
      }
      const [ta, tb] = [conditionValue(ref.conditions, 'trackTempC'), conditionValue(mine, 'trackTempC')];
      if (typeof ta === 'number' && typeof tb === 'number') {
        const diff = Math.abs(ta - tb);
        score += Math.max(0, 80 - diff * 6);
        reasons.push(diff <= 6 ? 'closeTrackTemp' : 'farTrackTemp');
      }
      const [ca, cb] = [conditionValue(ref.conditions, 'tireCompound'), conditionValue(mine, 'tireCompound')];
      if (ca !== null && cb !== null) {
        const same = String(ca).toLowerCase() === String(cb).toLowerCase();
        reasons.push(same ? 'sameCompound' : 'differentCompound');
        score += same ? 60 : -60;
      }
      const [fa, fb] = [conditionValue(ref.conditions, 'fuelLiters'), conditionValue(mine, 'fuelLiters')];
      if (typeof fa === 'number' && typeof fb === 'number') {
        const close = Math.abs(fa - fb) <= 15;
        reasons.push(close ? 'fuelClose' : 'fuelFar');
        score += close ? 30 : -20;
      }
      const [sa, sb] = [conditionValue(ref.conditions, 'setupType'), conditionValue(mine, 'setupType')];
      if (sa !== null && sb !== null) {
        reasons.push(sa === sb ? 'sameSetupType' : 'differentSetupType');
        score += sa === sb ? 40 : -10;
      }
      const [ba, bb] = [conditionValue(ref.conditions, 'simulatorBuild'), conditionValue(mine, 'simulatorBuild')];
      if (ba !== null && bb !== null && ba === bb) {
        reasons.push('sameBuild');
        score += 15;
      }
      // Quality and completeness
      if (ref.fullLap) {
        reasons.push('fullLap');
        score += 50;
      } else score -= 100;
      if (ref.averageSpacingM !== null && ref.averageSpacingM <= 2) {
        reasons.push('fineResolution');
        score += 20;
      }
      if (ref.validationStatus === 'valid') {
        reasons.push('validated');
        score += 20;
      } else if (ref.validationStatus === 'warnings') reasons.push('hasWarnings');
      score += Math.min(ref.coachingChannelCount, 15);
      ranked.push({ id: ref.id, score: Math.round(score), reasons });
    }
  }
  // Ties keep the given order (the caller's, e.g. newest first), never lap time
  ranked.sort((x, y) => y.score - x.score);
  return { ranked, excluded, recommended: ranked[0] ?? null };
}
