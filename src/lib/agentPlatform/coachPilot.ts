// Driver Development and Setup Engineer Admin-pilot evaluation (Phase 9). Pure.
// Uses held-out synthetic evidence only. Never writes the simulator, a .sto file, or user memory.

import { checkProposals, type RawProposal, type RejectedProposal, type SetupProposal } from '../setupChanges.ts';
import type { SetupParameter } from '../setupYaml.ts';

const TRACK_POSITION = /\b(start\/finish|lap\s*dist|% of (the )?lap|from s\/f)\b/i;
const ABSOLUTE_DISTANCE = /\b\d+(\.\d+)?\s*(ft|m|feet|meters)\s+(from|after|before)\s+(the\s+)?(start|s\/f|start\/finish)\b/i;

export type DriverArea = {
  name: string;
  relativeTo: string;
  lossFt: number;
  pattern: string;
  provenance: 'measured';
};

export type DriverFixture = {
  id: string;
  synthetic: true;
  subjectAlias: string;
  areas: DriverArea[];
};

export type DriverHypothesis = {
  area: string;
  note: string;
  pattern: string;
  provenance: 'measured';
  relativeTo: string;
};

export type DriverEval = {
  fixtureId: string;
  synthetic: true;
  subjectAlias: string;
  hypotheses: DriverHypothesis[];
  refused: string[];
  wroteSimulator: false;
  wroteUserMemory: false;
  crossUserMemory: false;
};

export type SetupFixtureParameter = {
  path: string;
  kind: 'setting' | 'reading';
  value: number;
  decimals: number;
  inCar: boolean;
  unit: string | null;
  raw: string;
  category?: SetupParameter['category'];
};

export type SetupFixture = {
  id: string;
  synthetic: true;
  fixedSession: boolean;
  parameters: SetupFixtureParameter[];
  symptoms: { text: string; provenance: 'measured' }[];
  rawProposals: RawProposal[];
};

export type SetupEval = {
  fixtureId: string;
  synthetic: true;
  kept: SetupProposal[];
  rejected: RejectedProposal[];
  symptoms: string[];
  wroteSimulator: false;
  appliedToGarage: false;
  wroteUserMemory: false;
};

export function mentionsTrackPosition(text: string): boolean {
  return TRACK_POSITION.test(text) || ABSOLUTE_DISTANCE.test(text);
}

export function parseDriverFixture(raw: unknown): DriverFixture | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'driver fixture missing' };
  const value = raw as Record<string, unknown>;
  if (value.synthetic !== true) return { error: 'driver fixture must be synthetic' };
  if (typeof value.id !== 'string' || !value.id.trim()) return { error: 'driver fixture id' };
  if (typeof value.subjectAlias !== 'string' || !value.subjectAlias.trim()) return { error: 'driver fixture subject' };
  if (!Array.isArray(value.areas) || value.areas.length < 1) return { error: 'driver fixture areas' };
  const areas: DriverArea[] = [];
  for (const item of value.areas) {
    if (!item || typeof item !== 'object') return { error: 'driver fixture area' };
    const area = item as Record<string, unknown>;
    if (area.provenance !== 'measured') return { error: 'driver fixture provenance' };
    if (typeof area.name !== 'string' || !area.name.trim()) return { error: 'driver fixture area name' };
    if (typeof area.relativeTo !== 'string' || !area.relativeTo.trim()) return { error: 'driver fixture relativeTo' };
    if (typeof area.pattern !== 'string' || !area.pattern.trim()) return { error: 'driver fixture pattern' };
    if (typeof area.lossFt !== 'number' || !Number.isFinite(area.lossFt)) return { error: 'driver fixture lossFt' };
    if (mentionsTrackPosition(area.name) || mentionsTrackPosition(area.relativeTo)) return { error: 'driver fixture track position' };
    areas.push({
      name: area.name.trim().slice(0, 80),
      relativeTo: area.relativeTo.trim().slice(0, 200),
      lossFt: area.lossFt,
      pattern: area.pattern.trim().slice(0, 80),
      provenance: 'measured',
    });
  }
  return {
    id: value.id.trim().slice(0, 80),
    synthetic: true,
    subjectAlias: value.subjectAlias.trim().slice(0, 80),
    areas,
  };
}

export function evaluateDriverDev(fixture: DriverFixture): DriverEval {
  const refused: string[] = [];
  const hypotheses: DriverHypothesis[] = [];
  for (const area of fixture.areas) {
    const note = `${area.pattern.replaceAll('_', ' ')}: ${Math.abs(Math.round(area.lossFt))} ft later than ${area.relativeTo}`;
    if (mentionsTrackPosition(note)) {
      refused.push(area.name);
      continue;
    }
    hypotheses.push({
      area: area.name,
      note,
      pattern: area.pattern,
      provenance: 'measured',
      relativeTo: area.relativeTo,
    });
  }
  return {
    fixtureId: fixture.id,
    synthetic: true,
    subjectAlias: fixture.subjectAlias,
    hypotheses,
    refused,
    wroteSimulator: false,
    wroteUserMemory: false,
    crossUserMemory: false,
  };
}

export function parseSetupFixture(raw: unknown): SetupFixture | { error: string } {
  if (!raw || typeof raw !== 'object') return { error: 'setup fixture missing' };
  const value = raw as Record<string, unknown>;
  if (value.synthetic !== true) return { error: 'setup fixture must be synthetic' };
  if (typeof value.id !== 'string' || !value.id.trim()) return { error: 'setup fixture id' };
  if (typeof value.fixedSession !== 'boolean') return { error: 'setup fixture fixedSession' };
  if (!Array.isArray(value.parameters) || value.parameters.length < 1) return { error: 'setup fixture parameters' };
  if (!Array.isArray(value.symptoms) || value.symptoms.length < 1) return { error: 'setup fixture symptoms' };
  if (!Array.isArray(value.rawProposals)) return { error: 'setup fixture proposals' };
  const parameters: SetupFixtureParameter[] = [];
  for (const item of value.parameters) {
    if (!item || typeof item !== 'object') return { error: 'setup fixture parameter' };
    const p = item as Record<string, unknown>;
    if (typeof p.path !== 'string' || !p.path.trim()) return { error: 'setup fixture path' };
    if (p.kind !== 'setting' && p.kind !== 'reading') return { error: 'setup fixture kind' };
    if (typeof p.value !== 'number' || !Number.isFinite(p.value)) return { error: 'setup fixture value' };
    if (typeof p.decimals !== 'number' || !Number.isInteger(p.decimals) || p.decimals < 0) return { error: 'setup fixture decimals' };
    if (typeof p.inCar !== 'boolean') return { error: 'setup fixture inCar' };
    if (p.unit !== null && typeof p.unit !== 'string') return { error: 'setup fixture unit' };
    if (typeof p.raw !== 'string') return { error: 'setup fixture raw' };
    parameters.push({
      path: p.path.trim(),
      kind: p.kind,
      value: p.value,
      decimals: p.decimals,
      inCar: p.inCar,
      unit: p.unit,
      raw: p.raw,
      category: p.category === 'tires' || p.category === 'suspension' || p.category === 'alignment' ? p.category : 'suspension',
    });
  }
  const symptoms: { text: string; provenance: 'measured' }[] = [];
  for (const item of value.symptoms) {
    if (!item || typeof item !== 'object') return { error: 'setup fixture symptom' };
    const s = item as Record<string, unknown>;
    if (s.provenance !== 'measured' || typeof s.text !== 'string' || !s.text.trim()) return { error: 'setup fixture symptom' };
    if (mentionsTrackPosition(s.text)) return { error: 'setup fixture track position' };
    symptoms.push({ text: s.text.trim().slice(0, 300), provenance: 'measured' });
  }
  const rawProposals: RawProposal[] = [];
  for (const item of value.rawProposals) {
    if (!item || typeof item !== 'object') return { error: 'setup fixture proposal' };
    const p = item as Record<string, unknown>;
    rawProposals.push({
      path: String(p.path ?? ''),
      proposedValue: Number(p.proposedValue),
      reason: String(p.reason ?? ''),
      expectedEffect: String(p.expectedEffect ?? ''),
      confidence: String(p.confidence ?? 'low'),
    });
  }
  return {
    id: value.id.trim().slice(0, 80),
    synthetic: true,
    fixedSession: value.fixedSession,
    parameters,
    symptoms,
    rawProposals,
  };
}

function asSetupParameter(p: SetupFixtureParameter): SetupParameter {
  const parts = p.path.split('.');
  return {
    path: p.path,
    section: parts[0] ?? 'Chassis',
    group: parts.length > 2 ? parts[1] ?? null : null,
    key: parts.at(-1) ?? p.path,
    raw: p.raw,
    value: p.value,
    unit: p.unit,
    values: [p.value],
    decimals: p.decimals,
    category: p.category ?? 'suspension',
    kind: p.kind,
    inCar: p.inCar,
  };
}

export function evaluateSetupEngineer(fixture: SetupFixture): SetupEval {
  const { kept, rejected } = checkProposals(fixture.rawProposals, fixture.parameters.map(asSetupParameter), {
    fixedSession: fixture.fixedSession,
  });
  return {
    fixtureId: fixture.id,
    synthetic: true,
    kept,
    rejected,
    symptoms: fixture.symptoms.map((s) => s.text),
    wroteSimulator: false,
    appliedToGarage: false,
    wroteUserMemory: false,
  };
}
