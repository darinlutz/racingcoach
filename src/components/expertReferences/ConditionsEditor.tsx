'use client';

import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import {
  CONDITION_FIELD_NAMES,
  CONDITION_FIELDS,
  CONDITION_SOURCES,
  type ConditionField,
  type ConditionSource,
  type ReferenceConditions,
} from '@/lib/expertReferences/conditions';
import { SPEED_UNIT, speedFromMetersPerSecond, TEMPERATURE_UNIT, temperatureFromCelsius, type Units } from '@/lib/units';
import { fmtNumber, inputClass } from './shared';

// A reference's weather, track and session conditions (docs/expert-references.md), every value with where it came
// from. A lap from the VRS Importer extension arrives with VRS's session conditions filled in (vrsLaps.ts). Stored metric;
// temperatures, wind and fuel are shown and typed in the user's units.

export type ConditionsDraft = Partial<Record<ConditionField, { value: string; source: ConditionSource }>>;

const LITERS_PER_GALLON = 3.785411784;
// Display conversion for the fields with a unit that depends on Preferred Units
function displayUnit(field: ConditionField, units: Units): { unit: string; to: (v: number) => number; from: (v: number) => number } | null {
  if (field === 'airTempC' || field === 'trackTempC')
    return { unit: TEMPERATURE_UNIT[units], to: (v) => temperatureFromCelsius(v, units), from: (v) => (units === 'metric' ? v : ((v - 32) * 5) / 9) };
  if (field === 'windSpeedMs' || field === 'windGustMs')
    return { unit: SPEED_UNIT[units], to: (v) => speedFromMetersPerSecond(v, units), from: (v) => v / speedFromMetersPerSecond(1, units) };
  if (field === 'fuelLiters') return { unit: units === 'metric' ? 'L' : 'gal', to: (v) => (units === 'metric' ? v : v / LITERS_PER_GALLON), from: (v) => (units === 'metric' ? v : v * LITERS_PER_GALLON) };
  return null;
}

export function draftFromConditions(c: ReferenceConditions | null | undefined, units: Units): ConditionsDraft {
  const draft: ConditionsDraft = {};
  for (const field of CONDITION_FIELD_NAMES) {
    const entry = c?.[field];
    if (!entry) continue;
    const conv = displayUnit(field, units);
    const value = entry.value === null ? '' : typeof entry.value === 'number' && conv ? String(Number(conv.to(entry.value).toFixed(2))) : String(entry.value);
    draft[field] = { value, source: entry.source };
  }
  return draft;
}

// The conditions for the API: filled-in fields only, numbers back in metric
export function conditionsFromDraft(draft: ConditionsDraft, units: Units): Record<string, { value: number | string | null; source: ConditionSource }> {
  const out: Record<string, { value: number | string | null; source: ConditionSource }> = {};
  for (const field of CONDITION_FIELD_NAMES) {
    const entry = draft[field];
    if (!entry || entry.value.trim() === '') continue;
    const spec = CONDITION_FIELDS[field];
    if (spec.kind === 'number') {
      const n = Number(entry.value.replace(',', '.'));
      const conv = displayUnit(field, units);
      out[field] = { value: Number.isFinite(n) ? Number((conv ? conv.from(n) : n).toFixed(3)) : Number.NaN, source: entry.source };
    } else out[field] = { value: entry.value.trim(), source: entry.source };
  }
  return out;
}

export default function ConditionsEditor({ draft, onChange, problems = [] }: { draft: ConditionsDraft; onChange: (draft: ConditionsDraft) => void; problems?: string[] }) {
  const { t: dictionary } = useLanguage();
  const t = dictionary.expertReferences;
  const units = useUnits();
  const groups = ['atmosphere', 'track', 'session'] as const;
  const choiceLabel = (field: ConditionField, option: string) => {
    const maps: Partial<Record<ConditionField, Record<string, string>>> = {
      sky: t.sky,
      surface: t.surface,
      sessionType: t.sessionType,
      setupType: t.setupType,
      rubberState: t.rubberState,
      standingWater: t.standingWater,
      trackEvolution: t.trackEvolution,
    };
    return maps[field]?.[option] ?? option;
  };
  const set = (field: ConditionField, patch: Partial<{ value: string; source: ConditionSource }>) =>
    onChange({ ...draft, [field]: { value: draft[field]?.value ?? '', source: draft[field]?.source ?? 'manual', ...patch } });

  return (
    <div className="grid gap-4 lg:grid-cols-3">
      {groups.map((group) => (
        <fieldset key={group} className="space-y-2">
          <legend className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t.conditions.groups[group]}</legend>
          {CONDITION_FIELD_NAMES.filter((f) => CONDITION_FIELDS[f].group === group).map((field) => {
            const spec = CONDITION_FIELDS[field];
            const conv = displayUnit(field, units);
            const unit = conv?.unit ?? ('unit' in spec ? spec.unit : '');
            const entry = draft[field];
            const bad = problems.includes(field);
            return (
              <div key={field} className="grid grid-cols-[1fr_auto] items-end gap-1.5">
                <label className="block text-xs text-foreground">
                  {t.conditions.fields[field]}
                  {unit ? <span className="text-muted-foreground"> ({unit})</span> : null}
                  {spec.kind === 'choice' ? (
                    <select value={entry?.value ?? ''} onChange={(e) => set(field, { value: e.target.value })} className={`${inputClass} mt-0.5 py-1.5 ${bad ? 'border-red-500' : ''}`}>
                      <option value="">{t.conditions.unknownValue}</option>
                      {spec.options.map((o) => (
                        <option key={o} value={o}>
                          {choiceLabel(field, o)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <input
                      value={entry?.value ?? ''}
                      inputMode={spec.kind === 'number' ? 'decimal' : undefined}
                      maxLength={'maxLength' in spec ? spec.maxLength : 16}
                      placeholder={spec.kind === 'number' && conv ? `${fmtNumber(conv.to(spec.min), 0)}–${fmtNumber(conv.to(spec.max), 0)}` : spec.kind === 'number' ? `${spec.min}–${spec.max}` : ''}
                      onChange={(e) => set(field, { value: e.target.value })}
                      className={`${inputClass} mt-0.5 py-1.5 ${bad ? 'border-red-500' : ''}`}
                    />
                  )}
                </label>
                <select
                  aria-label={t.conditions.source}
                  title={t.conditions.sources[entry?.source ?? 'manual']}
                  value={entry?.source ?? 'manual'}
                  onChange={(e) => set(field, { source: e.target.value as ConditionSource })}
                  className="max-w-[8.5rem] rounded-lg border border-border bg-background px-1.5 py-1.5 text-xs text-muted-foreground"
                >
                  {CONDITION_SOURCES.map((s) => (
                    <option key={s} value={s}>
                      {t.conditions.sources[s]}
                    </option>
                  ))}
                </select>
              </div>
            );
          })}
        </fieldset>
      ))}
    </div>
  );
}

// Conditions read only, with their sources
export function ConditionsView({ conditions }: { conditions: ReferenceConditions | null | undefined }) {
  const { t: dictionary, locale } = useLanguage();
  const t = dictionary.expertReferences;
  const units = useUnits();
  const filled = CONDITION_FIELD_NAMES.filter((f) => conditions?.[f] && conditions[f]!.value !== null);
  if (!filled.length) return <p className="text-sm text-muted-foreground">{t.conditions.comparability.insufficientData}</p>;
  return (
    <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
      {filled.map((field) => {
        const entry = conditions![field]!;
        const conv = displayUnit(field, units);
        const spec = CONDITION_FIELDS[field];
        const value =
          typeof entry.value === 'number'
            ? `${fmtNumber(conv ? conv.to(entry.value) : entry.value, 1, locale)} ${conv?.unit ?? ('unit' in spec ? spec.unit : '')}`
            : String(entry.value);
        return (
          <div key={field} className="flex items-baseline justify-between gap-2 border-b border-border/50 py-1">
            <dt className="text-muted-foreground">{t.conditions.fields[field]}</dt>
            <dd className="text-right">
              <span className="font-medium text-foreground">{value}</span>
              <span className="ml-1.5 text-[11px] text-muted-foreground">{t.conditions.sources[entry.source]}</span>
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
