'use client';

import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { compareConditions, CONDITION_FIELDS, type ConditionField, type ReferenceConditions } from '@/lib/expertReferences/conditions';
import { speedFromMetersPerSecond, SPEED_UNIT, temperatureFromCelsius, TEMPERATURE_UNIT } from '@/lib/units';
import { Badge, fmtNumber } from './shared';

// Two laps' conditions compared field by field (docs/expert-references.md): the comparability class, each measured
// difference with both values in the viewer's units, and the note that no lap time is corrected for them. Shared by
// Reference Analysis (two references) and Lap Compare (an expert reference and the driver's lap). Fields only one side
// has aren't compared.

export default function ConditionsComparison({
  reference,
  other,
  referenceLabel,
  otherLabel,
}: {
  reference: ReferenceConditions | null | undefined;
  other: ReferenceConditions | null | undefined;
  // The two sides' names in the list (defaults: none, the dictionary's plain "a vs b")
  referenceLabel?: string;
  otherLabel?: string;
}) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const t = dictionary.expertReferences;
  const units = useUnits();
  const comparison = compareConditions(reference, other);

  const show = (field: ConditionField, value: number | string) => {
    if (typeof value !== 'number') {
      const maps: Record<string, Record<string, string>> = {
        surface: t.surface,
        sky: t.sky,
        sessionType: t.sessionType,
        setupType: t.setupType,
        rubberState: t.rubberState,
        standingWater: t.standingWater,
        trackEvolution: t.trackEvolution,
      };
      return maps[field]?.[value] ?? value;
    }
    if (field === 'airTempC' || field === 'trackTempC') return `${fmtNumber(temperatureFromCelsius(value, units), 1, locale)} ${TEMPERATURE_UNIT[units]}`;
    if (field === 'windSpeedMs' || field === 'windGustMs') return `${fmtNumber(speedFromMetersPerSecond(value, units), 1, locale)} ${SPEED_UNIT[units]}`;
    const spec = CONDITION_FIELDS[field];
    return `${fmtNumber(value, 1, locale)}${'unit' in spec ? ` ${spec.unit}` : ''}`;
  };
  const kind =
    comparison.comparability === 'highlyComparable'
      ? 'valid'
      : comparison.comparability === 'insufficientData'
        ? 'unvalidated'
        : comparison.comparability === 'moderatelyComparable'
          ? 'warnings'
          : 'invalid';

  return (
    <div className="space-y-2" data-testid="conditions-comparison">
      <Badge kind={kind}>{t.conditions.comparability[comparison.comparability]}</Badge>
      {comparison.differences.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {comparison.differences.map((d) => (
            <li key={d.field} className="flex justify-between gap-2">
              <span className="text-foreground">
                {fmt(t.conditions.difference, {
                  field: t.conditions.fields[d.field],
                  reference: referenceLabel ? `${referenceLabel} ${show(d.field, d.reference)}` : show(d.field, d.reference),
                  other: otherLabel ? `${otherLabel} ${show(d.field, d.other)}` : show(d.field, d.other),
                })}
              </span>
              <span className="text-xs text-muted-foreground">{t.conditions.weight[d.weight]}</span>
            </li>
          ))}
        </ul>
      ) : (
        comparison.compared > 0 && <p className="text-sm text-muted-foreground">{t.lapCompare.noDifferences}</p>
      )}
      <p className="text-xs text-muted-foreground">{t.conditions.comparisonNote}</p>
    </div>
  );
}
