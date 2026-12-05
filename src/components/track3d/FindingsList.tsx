'use client';

import { Crosshair } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import type { Dictionary } from '@/lib/i18n/dictionaries/en';
import type { fmt as Fmt } from '@/lib/i18n/languages';
import { DISTANCE_UNIT, distanceFromMeters, SPEED_UNIT, speedFromMetersPerSecond, type Units } from '@/lib/units';
import type { LapFinding } from '@/lib/track3d/findings';

// 3D Track Analysis's findings (docs/track-3d-analysis.md, phase 6): what was measured on the two laps, each with a
// Show on 3D Map button. The AI summary's paragraphs point at the same findings by ID.

type Words = Dictionary['track3d']['findings'];

// The finding's evidence in the viewer's language and units, from its measurements only
export function findingText(f: LapFinding, t: Words, units: Units, locale: string, fmt: typeof Fmt): string {
  const n = (v: number, digits = 0) => Math.abs(v).toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const d = (m: number) => n(distanceFromMeters(m, units));
  const unit = DISTANCE_UNIT[units];
  switch (f.kind) {
    case 'timeLoss':
      return fmt(t.text.timeLoss, { s: n(f.diff, 3), area: f.area });
    case 'brakeEarly':
    case 'brakeLate':
    case 'throttleEarly':
    case 'throttleLate':
      return fmt(t.text[f.kind], { d: d(f.diff), unit });
    case 'trailBraking':
      return fmt(t.text.trailBraking, { c: d(f.compare), d: d(f.diff), unit });
    case 'abs':
      return fmt(t.text.abs, { c: n(f.compare * 100), t: n(f.target * 100) });
    case 'minSpeed':
      return fmt(f.diff < 0 ? t.text.minSpeedLower : t.text.minSpeedHigher, {
        d: n(speedFromMetersPerSecond(f.diff, units), 1),
        unit: SPEED_UNIT[units],
      });
    case 'understeer':
    case 'oversteer':
      return fmt(t.text[f.kind], { d: n(f.diff, 1) });
    case 'steering':
      return fmt(t.text.steering, { c: n(f.compare), d: n(f.diff) });
    case 'line':
      return fmt(t.text.line, { d: d(f.diff), unit });
  }
}

export function findingTitle(f: LapFinding, t: Words) {
  return f.kind === 'minSpeed' ? (f.diff < 0 ? t.titles.minSpeedLower : t.titles.minSpeedHigher) : t.titles[f.kind];
}

// A Show on 3D Map button, for the summary's paragraphs and the list
export function ShowOnMapButton({ finding, onShow, withTitle = false }: { finding: LapFinding; onShow(f: LapFinding): void; withTitle?: boolean }) {
  const { t: dictionary } = useLanguage();
  const t = dictionary.track3d.findings;
  return (
    <button
      type="button"
      onClick={() => onShow(finding)}
      className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-xs font-semibold text-muted-foreground hover:border-primary hover:text-foreground"
      data-track="track3d-show-finding"
    >
      <Crosshair className="h-3.5 w-3.5" aria-hidden />
      {withTitle ? `${t.show}: ${findingTitle(finding, t)} (${finding.area})` : t.show}
    </button>
  );
}

export default function FindingsList({ findings, active, onShow }: { findings: LapFinding[]; active: string | null; onShow(f: LapFinding): void }) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const units = useUnits();
  const t = dictionary.track3d.findings;
  return (
    <div className="space-y-2 rounded-lg border border-border bg-card px-3 py-2" data-track="track3d-findings">
      <h4 className="text-xs font-semibold text-foreground">{t.title}</h4>
      <p className="text-[11px] text-muted-foreground">{t.note}</p>
      {findings.length === 0 ? (
        <p className="text-[11px] text-muted-foreground">{t.none}</p>
      ) : (
        <ul className="max-h-64 space-y-1 overflow-y-auto text-xs">
          {findings.map((f) => (
            <li key={f.id} className={`flex flex-wrap items-center gap-x-3 gap-y-1 rounded px-1.5 py-1 ${active === f.id ? 'bg-primary/10' : ''}`}>
              <span className="w-14 shrink-0 font-semibold text-foreground">{f.area}</span>
              <span className={`w-36 shrink-0 font-semibold ${f.areaDelta > 0 ? 'text-red-300' : 'text-emerald-300'}`}>{findingTitle(f, t)}</span>
              <span className="min-w-0 flex-1 text-muted-foreground">
                {findingText(f, t, units, locale, fmt)}
                {f.estimated && <span className="text-amber-200/80"> · {t.estimated}</span>}
              </span>
              <ShowOnMapButton finding={f} onShow={onShow} />
            </li>
          ))}
        </ul>
      )}
      <p className="text-[11px] text-muted-foreground">{t.tc}</p>
    </div>
  );
}
