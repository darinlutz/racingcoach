'use client';

import { useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { configProblems, parseDriverRatingConfig, RATING_CATEGORIES, type DriverRatingConfig } from '@/lib/driverRating/config';
import { limitText, reasonText } from '@/lib/driverRating/format';
import { initialScenario, runScenario } from '@/lib/driverRating/scenario';
import type { DriverRatingText } from '@/lib/i18n/dictionaries/driverRatingText';

function candidateConfig(json: string) {
  try {
    const value: unknown = JSON.parse(json);
    return configProblems(value).length ? null : parseDriverRatingConfig(value);
  } catch {
    return null;
  }
}

export default function DriverRatingScenario({ config, activeConfig, t }: { config: string; activeConfig: DriverRatingConfig; t: DriverRatingText }) {
  const [input, setInput] = useState(initialScenario);
  const { locale, number } = useLanguage();
  const context = { t, locale, units: useUnits() };
  const a = t.admin;
  const s = a.scenario;
  const candidate = candidateConfig(config);
  const fresh = input.sessions === 0;
  const fields = [
    ['sessions', t.sessions, 0, 100000],
    ['priorLaps', t.assessedLaps, input.sessions, 10000000],
    ['combos', s.combos, fresh ? 0 : 1, Math.min(input.sessions, 10000)],
    ['laps', s.laps, 1, 1000],
    ['incidentLaps', s.incidents, 0, input.laps],
    ['confidence', s.confidence, 1, 100],
  ] as const;
  const disabled = (key: string) => fresh && (key === 'priorLaps' || key === 'combos');
  const valid = fields.every(([key, , min, max]) => disabled(key) || (Number.isInteger(input[key]) && input[key] >= min && input[key] <= max))
    && [...Object.values(input.scores), ...(fresh ? [] : Object.values(input.history))].every((n) => n >= 0 && n <= 100);
  const field = (label: string, value: number, update: (n: number) => void, min = 0, max = 100, off = false, step: number | 'any' = 'any') => (
    <input type="number" aria-label={label} disabled={off} min={min} max={max} step={step} required
      value={Number.isFinite(value) ? value : ''} onChange={(event) => update(event.target.valueAsNumber)}
      className="w-full min-w-0 rounded-md border border-border bg-background px-2 py-1 text-foreground invalid:border-red-500 disabled:opacity-40" />
  );

  function comparison(title: string, settings: DriverRatingConfig) {
    const { before, after, result } = runScenario(fresh ? { ...input, combos: 0, priorLaps: 0 } : input, settings);
    const delta = before.displayed === null || after.displayed === null ? null : Math.round((after.displayed - before.displayed) * 10) / 10;
    const show = (n: number | null, digits = 2) => n === null ? '—' : number(n, { minimumFractionDigits: digits, maximumFractionDigits: digits });
    const rows = [
      [t.categories.cleanDriving, show(result.categories.cleanDriving.score)],
      [s.performance, show(result.performance)],
      [s.underlying, show(before.underlying) + ' → ' + show(after.underlying)],
      [t.title, show(before.displayed, 1) + ' → ' + show(after.displayed, 1)],
      [s.change, (delta !== null && delta > 0 ? '+' : '') + show(delta, 1)],
      [s.band, after.classification ? t.classifications[after.classification] : '—'],
      [t.confidence, after.confidence ? t.confidenceLevels[after.confidence] : '—'],
    ];
    const notes = [
      ...[...result.reasons, ...result.categories.consistency.reasons].map((reason) => reasonText(reason, context)),
      ...after.limits.map((limit) => limitText(limit, context)),
    ];
    return (
      <section className="space-y-3 rounded-lg border border-border bg-card p-4">
        <h4 className="font-semibold">{title}</h4>
        <dl className="space-y-1">
          {rows.map(([label, value]) => (
            <div key={label} className="flex flex-wrap justify-between gap-x-2">
              <dt className="text-muted-foreground">{label}</dt><dd className="font-medium tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
        <h5 className="font-medium">{s.limits}</h5>
        {notes.length ? <ul className="list-disc space-y-1 pl-4">{notes.map((note) => <li key={note}>{note}</li>)}</ul> : <p>{a.none}</p>}
      </section>
    );
  }

  return (
    <section className="space-y-4 rounded-xl border border-border p-4 text-sm">
      <h3 className="text-lg font-semibold">{s.title}</h3>
      <p className="text-muted-foreground">{s.hint}</p>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="grid grid-cols-2 content-start items-end gap-3">
          {fields.map(([key, label, min, max]) => (
            <label key={key} className="space-y-1">
              <span className="block">{label}</span>
              {field(label, disabled(key) ? 0 : input[key], (n) => setInput({ ...input, [key]: n }), min, max, disabled(key), 1)}
            </label>
          ))}
        </div>
        <table className="w-full table-fixed text-left">
          <thead><tr><th className="w-2/5">{t.categoriesTitle}</th><th>{s.history}</th><th>{s.session}</th></tr></thead>
          <tbody>
            {RATING_CATEGORIES.map((key) => (
              <tr key={key}>
                <th scope="row" className="font-normal">{t.categories[key]}</th>
                <td>{field(s.history + ' ' + t.categories[key], input.history[key], (n) => setInput({ ...input, history: { ...input.history, [key]: n } }), 0, 100, fresh)}</td>
                <td>{key === 'cleanDriving' ? s.calculated : field(s.session + ' ' + t.categories[key], input.scores[key], (n) => setInput({ ...input, scores: { ...input.scores, [key]: n } }))}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div aria-live="polite" className="grid gap-4 md:grid-cols-2">
        {valid ? <>
          {comparison(a.activeResult, activeConfig)}
          {candidate ? comparison(a.candidateResult, candidate) : <p>{s.invalidConfig}</p>}
        </> : <p>{s.invalid}</p>}
      </div>
    </section>
  );
}
