// Held-out Broadcast Director and Race Announcer evaluation (Phase 8). Pure: scores the existing director policy and
// commentary metrics. Never writes 3D Camera Manager cameras or production announcer instructions.

import { evaluateTranscript, type EvaluatedLine, type QualityMetrics } from '../broadcastIntel/evaluation.ts';
import { CAMERA_CUE_KINDS, type CameraCueKind } from '../broadcastCues.ts';
import { cueShot, directVision, type DirectorCue, type Entry, type Programme } from '../virtualCircuit/visionDirector.ts';
import type { CameraKind } from '../virtualCircuit/cameras.ts';

export type DirectorExpect = { shot: CameraKind; reason: 'pit' | 'cue' | 'rotation'; subjectId: string };

export type DirectorTick = {
  seconds: number;
  pinned: string | null;
  cue: DirectorCue | null;
  entries: Entry[];
  expect: DirectorExpect;
};

export type DirectorFixture = { id: string; lengthMeters: number; ticks: DirectorTick[] };

export type DirectorMismatch = {
  seconds: number;
  expected: DirectorExpect;
  actual: { shot: CameraKind | null; reason: string | null; subjectId: string | null };
};

export type DirectorEval = {
  fixtureId: string;
  ticks: number;
  matches: number;
  score: number;
  mismatches: DirectorMismatch[];
  proposals: { text: string; applied: false }[];
  productionUnchanged: true;
  camerasUnchanged: true;
};

export type AnnouncerFixture = {
  id: string;
  language: string;
  fieldDrivers: string[];
  vocabulary: string[];
  lines: EvaluatedLine[];
};

export type AnnouncerEval = {
  fixtureId: string;
  metrics: QualityMetrics;
  productionUnchanged: true;
  instructionsUnchanged: true;
};

const asEntry = (value: unknown): Entry | null => {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (typeof row.id !== 'string' || !row.id.trim()) return null;
  if (typeof row.pct !== 'number' || !Number.isFinite(row.pct)) return null;
  if (typeof row.speed !== 'number' || !Number.isFinite(row.speed)) return null;
  return {
    id: row.id,
    pct: row.pct,
    speed: row.speed,
    onPitRoad: row.onPitRoad === true,
    stopped: row.stopped === true,
    commentary: row.commentary === true,
    unavailable: row.unavailable === true,
    session: typeof row.session === 'string' ? row.session : 'R',
    position: typeof row.position === 'number' ? row.position : null,
    lap: typeof row.lap === 'number' ? row.lap : null,
    idx: typeof row.idx === 'number' ? row.idx : null,
  };
};

const asCue = (value: unknown): DirectorCue | null => {
  if (value == null) return null;
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (!CAMERA_CUE_KINDS.includes(row.kind as CameraCueKind)) return null;
  if (typeof row.id !== 'number') return null;
  return {
    id: row.id,
    kind: row.kind as CameraCueKind,
    carId: typeof row.carId === 'string' ? row.carId : null,
    rivalId: typeof row.rivalId === 'string' ? row.rivalId : null,
  };
};

const asExpect = (value: unknown): DirectorExpect | null => {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  if (row.reason !== 'pit' && row.reason !== 'cue' && row.reason !== 'rotation') return null;
  if (typeof row.shot !== 'string' || typeof row.subjectId !== 'string') return null;
  return { shot: row.shot as CameraKind, reason: row.reason, subjectId: row.subjectId };
};

export function parseDirectorFixture(raw: unknown): DirectorFixture | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Director fixture is missing' };
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== 'string' || !value.id.trim()) return { error: 'Director fixture id is missing' };
  const lengthMeters = Number(value.lengthMeters);
  if (!(lengthMeters > 0 && lengthMeters < 20_000)) return { error: 'Director fixture length is invalid' };
  if (!Array.isArray(value.ticks) || value.ticks.length < 2) return { error: 'Director fixture needs at least two ticks' };
  const ticks: DirectorTick[] = [];
  for (const item of value.ticks) {
    if (!item || typeof item !== 'object') return { error: 'Director tick is invalid' };
    const row = item as Record<string, unknown>;
    const seconds = Number(row.seconds);
    if (!Number.isFinite(seconds)) return { error: 'Director tick seconds are invalid' };
    const entries = Array.isArray(row.entries) ? row.entries.map(asEntry) : [];
    if (entries.some((entry) => !entry) || entries.length < 1) return { error: 'Director tick entries are invalid' };
    const expect = asExpect(row.expect);
    if (!expect) return { error: 'Director tick expect is invalid' };
    ticks.push({
      seconds,
      pinned: typeof row.pinned === 'string' ? row.pinned : null,
      cue: asCue(row.cue),
      entries: entries as Entry[],
      expect,
    });
  }
  return { id: value.id.trim(), lengthMeters, ticks };
}

export function parseAnnouncerFixture(raw: unknown): AnnouncerFixture | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'Announcer fixture is missing' };
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== 'string' || !value.id.trim()) return { error: 'Announcer fixture id is missing' };
  if (!Array.isArray(value.fieldDrivers) || !value.fieldDrivers.every((n) => typeof n === 'string')) {
    return { error: 'Announcer fieldDrivers are invalid' };
  }
  if (!Array.isArray(value.vocabulary) || !value.vocabulary.every((n) => typeof n === 'string')) {
    return { error: 'Announcer vocabulary is invalid' };
  }
  if (!Array.isArray(value.lines) || value.lines.length < 2) return { error: 'Announcer fixture needs at least two lines' };
  const lines: EvaluatedLine[] = [];
  for (const item of value.lines) {
    if (!item || typeof item !== 'object') return { error: 'Announcer line is invalid' };
    const row = item as Record<string, unknown>;
    if (typeof row.at !== 'number' || typeof row.text !== 'string' || !row.text.trim()) return { error: 'Announcer line text is invalid' };
    if (row.speaker !== 'lead' && row.speaker !== 'color' && row.speaker !== 'reporter') return { error: 'Announcer speaker is invalid' };
    if (typeof row.eventType !== 'string') return { error: 'Announcer eventType is invalid' };
    if (!Array.isArray(row.drivers) || !row.drivers.every((n) => typeof n === 'string')) return { error: 'Announcer drivers are invalid' };
    if (!Array.isArray(row.facts) || !row.facts.every((n) => typeof n === 'string')) return { error: 'Announcer facts are invalid' };
    lines.push({
      at: row.at,
      speaker: row.speaker,
      text: row.text,
      eventType: row.eventType,
      drivers: row.drivers as string[],
      facts: row.facts as string[],
      unsupported: row.unsupported === true,
      stale: row.stale === true,
      intensity: typeof row.intensity === 'number' ? row.intensity : undefined,
      expectedIntensity: typeof row.expectedIntensity === 'number' ? row.expectedIntensity : undefined,
    });
  }
  return {
    id: value.id.trim(),
    language: typeof value.language === 'string' && value.language.trim() ? value.language : 'en',
    fieldDrivers: value.fieldDrivers as string[],
    vocabulary: value.vocabulary as string[],
    lines,
  };
}

export function evaluateDirector(fixture: DirectorFixture): DirectorEval {
  let previous: Programme | null = null;
  const mismatches: DirectorMismatch[] = [];
  let matches = 0;
  for (const tick of fixture.ticks) {
    const programme = directVision(tick.entries, previous, tick.pinned, tick.seconds, fixture.lengthMeters, tick.cue);
    previous = programme;
    const actual = {
      shot: programme?.shot ?? null,
      reason: programme?.reason ?? null,
      subjectId: programme?.subject.id ?? null,
    };
    if (actual.shot === tick.expect.shot && actual.reason === tick.expect.reason && actual.subjectId === tick.expect.subjectId) {
      matches += 1;
    } else {
      mismatches.push({ seconds: tick.seconds, expected: tick.expect, actual });
    }
  }
  const proposals = mismatches.slice(0, 8).map((row) => ({
    text: `At ${row.seconds}s expected ${row.expected.reason}/${row.expected.shot} on ${row.expected.subjectId}; director used ${row.actual.reason ?? 'none'}/${row.actual.shot ?? 'none'} on ${row.actual.subjectId ?? 'none'}. Review in Track Studio / 3D Camera Manager. Not applied.`,
    applied: false as const,
  }));
  return {
    fixtureId: fixture.id,
    ticks: fixture.ticks.length,
    matches,
    score: Math.round((matches / fixture.ticks.length) * 100),
    mismatches,
    proposals,
    productionUnchanged: true,
    camerasUnchanged: true,
  };
}

export function expectedCueShot(kind: CameraCueKind, subject: Entry, rival: Entry | null, length: number): CameraKind {
  return cueShot(kind, subject, rival, length);
}

export function evaluateAnnouncer(fixture: AnnouncerFixture): AnnouncerEval {
  return {
    fixtureId: fixture.id,
    metrics: evaluateTranscript(fixture.lines, fixture.fieldDrivers, fixture.vocabulary, fixture.language),
    productionUnchanged: true,
    instructionsUnchanged: true,
  };
}
