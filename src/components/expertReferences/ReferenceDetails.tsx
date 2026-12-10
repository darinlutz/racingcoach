'use client';

import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import type { BrakingZone } from '@/lib/expertReferences/features';
import type { ReferenceSummary } from '@/lib/expertReferences/normalize';
import type { Check } from '@/lib/expertReferences/validation';
import { Badge, fmtDistance, fmtNumber, fmtSpeed, Panel } from './shared';

// The parts of a reference both the import preview and Reference Analysis show (docs/expert-references.md): the
// validation checks, the channels and the braking zones. All measured from the lap; nothing here is inferred.

export function ChecksList({ checks }: { checks: Check[] }) {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.expertReferences;
  const order = { fail: 0, warn: 1, info: 2, pass: 3 } as const;
  const sorted = [...checks].sort((a, b) => order[a.level] - order[b.level]);
  return (
    <ul className="space-y-1.5">
      {sorted.map((check, i) => {
        const template = (t.checks as Record<string, string>)[check.id] ?? check.id;
        const values = Object.fromEntries(Object.entries(check.values ?? {}).map(([k, v]) => [k, String(v)]));
        let text: string;
        try {
          text = fmt(template, values);
        } catch {
          text = template;
        }
        return (
          <li key={`${check.id}-${i}`} className="flex items-start gap-2 text-sm">
            <Badge kind={check.level}>{t.checkLevels[check.level]}</Badge>
            <span className="text-foreground">{text.replace(/\{\w+\}/g, '—')}</span>
          </li>
        );
      })}
    </ul>
  );
}

type ChannelRow = { canonical: string; providerChannel: string; unit: string; kind: string; validation: 'validated' | 'observed' | 'unverified' };

export function ChannelsList({ channels, missing, unknown }: { channels: ChannelRow[]; missing: string[]; unknown: string[] }) {
  const { t: dictionary } = useLanguage();
  const t = dictionary.expertReferences;
  return (
    <div className="space-y-3">
      <div>
        <div className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t.importer.channelsAvailable} ({channels.length})
        </div>
        <div className="flex flex-wrap gap-1.5">
          {[...channels]
            .sort((a, b) => a.canonical.localeCompare(b.canonical))
            .map((c) => (
              <span
                key={c.canonical}
                title={`${c.providerChannel} · ${t.importer.channelUnit}: ${c.unit} · ${t.channelStatus[c.validation]}`}
                className="inline-flex items-center gap-1 rounded-md border border-border bg-secondary px-2 py-0.5 text-xs"
              >
                <span className={`h-1.5 w-1.5 rounded-full ${c.validation === 'validated' ? 'bg-emerald-500' : c.validation === 'observed' ? 'bg-sky-500' : 'bg-amber-500'}`} />
                <span className="font-mono text-foreground">{c.canonical}</span>
                <span className="text-muted-foreground">{c.unit}</span>
              </span>
            ))}
        </div>
        <div className="mt-1.5 flex flex-wrap gap-3 text-[11px] text-muted-foreground">
          {(['validated', 'observed', 'unverified'] as const).map((s) => (
            <span key={s} className="inline-flex items-center gap-1">
              <span className={`h-1.5 w-1.5 rounded-full ${s === 'validated' ? 'bg-emerald-500' : s === 'observed' ? 'bg-sky-500' : 'bg-amber-500'}`} />
              {t.channelStatus[s]}
            </span>
          ))}
        </div>
      </div>
      {missing.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t.importer.channelsMissing}</div>
          <div className="flex flex-wrap gap-1.5">
            {missing.map((c) => (
              <span key={c} className="rounded-md border border-dashed border-amber-500/50 px-2 py-0.5 font-mono text-xs text-amber-600">
                {c}
              </span>
            ))}
          </div>
        </div>
      )}
      {unknown.length > 0 && (
        <div>
          <div className="mb-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t.importer.channelsUnknown}</div>
          <div className="font-mono text-xs text-muted-foreground">{unknown.join(', ')}</div>
        </div>
      )}
    </div>
  );
}

export function ZonesTable({ zones, compare }: { zones: BrakingZone[]; compare?: BrakingZone[] | null }) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const t = dictionary.expertReferences.zones;
  const units = useUnits();
  if (!zones.length) return <p className="text-sm text-muted-foreground">{t.none}</p>;
  // A compared lap's zone is the one braking nearest the same place, within 100 m
  const match = (z: BrakingZone) => compare?.reduce<BrakingZone | null>((best, c) => {
    const d = Math.abs(c.brakeOnM - z.brakeOnM);
    return d <= 100 && (!best || d < Math.abs(best.brakeOnM - z.brakeOnM)) ? c : best;
  }, null) ?? null;
  const cell = (a: string, b?: string | null) => (
    <td className="px-2 py-1.5 text-right font-mono tabular-nums">
      <div>{a}</div>
      {b != null && <div className="text-red-500">{b}</div>}
    </td>
  );
  const pct = (v: number | null) => (v == null ? '—' : `${fmtNumber(v * 100, 0, locale)}%`);
  const sec = (v: number | null) => (v == null ? '—' : fmt(t.seconds, { n: fmtNumber(v, 2, locale) }));
  const deg = (v: number | null) => (v == null ? '—' : `${fmtNumber((v * 180) / Math.PI, 0, locale)}°`);
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[56rem] text-sm">
        <thead>
          <tr className="border-b border-border text-xs uppercase tracking-wider text-muted-foreground">
            <th className="px-2 py-1.5 text-left">{t.number}</th>
            {[t.brakeOn, t.entrySpeed, t.peakBrake, t.brakingDistance, t.trail, t.minSpeed, t.gear, t.throttleOn, t.exitSpeed, t.steering].map((h) => (
              <th key={h} className="px-2 py-1.5 text-right">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {zones.map((z) => {
            const c = compare ? match(z) : undefined;
            const b = (fn: (zone: BrakingZone) => string) => (compare ? (c ? fn(c) : '—') : null);
            return (
              <tr key={z.index} className="border-b border-border/60">
                <td className="px-2 py-1.5 font-semibold">{z.index + 1}</td>
                {cell(fmtDistance(z.brakeOnM, units, locale), b((x) => fmtDistance(x.brakeOnM, units, locale)))}
                {cell(fmtSpeed(z.brakeOnSpeed, units, locale), b((x) => fmtSpeed(x.brakeOnSpeed, units, locale)))}
                {cell(pct(z.peakBrake), b((x) => pct(x.peakBrake)))}
                {cell(fmtDistance(z.brakingDistanceM, units, locale), b((x) => fmtDistance(x.brakingDistanceM, units, locale)))}
                {cell(sec(z.trailBrakingS), b((x) => sec(x.trailBrakingS)))}
                {cell(fmtSpeed(z.minSpeed, units, locale), b((x) => fmtSpeed(x.minSpeed, units, locale)))}
                {cell(z.gearAtApex == null ? '—' : String(z.gearAtApex), b((x) => (x.gearAtApex == null ? '—' : String(x.gearAtApex))))}
                {cell(fmtDistance(z.throttleOnM, units, locale), b((x) => fmtDistance(x.throttleOnM, units, locale)))}
                {cell(fmtSpeed(z.exitSpeed, units, locale), b((x) => fmtSpeed(x.exitSpeed, units, locale)))}
                {cell(deg(z.peakSteering), b((x) => deg(x.peakSteering)))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function SummaryGrid({ summary, lapTimeText, lapTimeHint }: { summary: ReferenceSummary; lapTimeText: string; lapTimeHint?: string }) {
  const { t: dictionary, locale } = useLanguage();
  const t = dictionary.expertReferences.importer;
  const units = useUnits();
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
      <SummaryStat label={t.lapTime} value={lapTimeText} hint={lapTimeHint} />
      <SummaryStat label={t.lapDistance} value={fmtDistance(summary.lapDistanceM, units, locale)} />
      <SummaryStat label={t.samples} value={fmtNumber(summary.sampleCount, 0, locale)} />
      <SummaryStat label={t.spacing} value={summary.averageSpacingM == null ? '—' : `${fmtNumber(summary.averageSpacingM, 2, locale)} m`} />
      <SummaryStat label={t.maxSpeed} value={fmtSpeed(summary.maxSpeed, units, locale)} />
      <SummaryStat label={t.minSpeed} value={fmtSpeed(summary.minSpeed, units, locale)} />
      <SummaryStat label={t.maxBrake} value={summary.maxBrake == null ? '—' : `${fmtNumber(summary.maxBrake * 100, 0, locale)}%`} />
    </div>
  );
}

function SummaryStat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-secondary/60 px-3 py-2">
      <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</div>
      <div className="mt-0.5 font-mono text-base font-semibold tabular-nums text-foreground">{value}</div>
      {hint && <div className="text-[11px] text-muted-foreground">{hint}</div>}
    </div>
  );
}

export { Panel };
