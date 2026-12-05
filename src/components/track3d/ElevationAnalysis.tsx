'use client';

import { memo, useMemo } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { DISTANCE_UNIT, distanceFromMeters } from '@/lib/units';
import { SLOPE_THRESHOLD, valueAtPct, type ElevationProfile } from '@/lib/track3d/lapAnalysis3d';
import type { LapChannels3D } from '@/lib/track3d/telemetryWalls';

// 3D Track Analysis's elevation and gradient (docs/track-3d-analysis.md, phase 5): one lap's profile from its own
// altitude, the simulator's, never the terrain (which is only the 3D view's picture) and never exaggerated. Uphill
// and downhill shaded, crests and compressions listed; clicking moves the cars there and marks it on the map.

const W = 1000;
const H = 100;

const Profile = memo(function Profile({ channels, profile, from, to }: { channels: LapChannels3D; profile: ElevationProfile; from: number; to: number }) {
  const alts = channels.altitude ?? [];
  const lo = profile.lowest.alt;
  const hi = profile.highest.alt;
  const pad = (hi - lo) * 0.08 || 1;
  const x = (p: number) => ((p - from) / (to - from)) * W;
  const y = (a: number) => H - ((a - (lo - pad)) / (hi - lo + 2 * pad)) * H;
  let d = '';
  let step = Math.max(1, Math.floor(channels.pcts.length / 800));
  if (!Number.isFinite(step)) step = 1;
  for (let i = 0; i < channels.pcts.length; i += step) {
    if (!Number.isFinite(alts[i])) continue;
    d += `${d ? 'L' : 'M'}${x(channels.pcts[i]).toFixed(1)},${y(alts[i]).toFixed(2)}`;
  }
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full" style={{ willChange: 'transform', contain: 'strict' }} aria-hidden>
      {profile.sections.map((s) => (
        <rect
          key={`${s.kind}:${s.from}`}
          x={x(s.from)}
          width={Math.max(0, x(s.to) - x(s.from))}
          y={0}
          height={H}
          fill={s.kind === 'uphill' ? 'rgba(249, 115, 22, 0.16)' : 'rgba(56, 189, 248, 0.16)'}
        />
      ))}
      <path d={`${d}L${W},${H}L0,${H}Z`} fill="rgba(148, 163, 184, 0.12)" stroke="none" />
      <path d={d} fill="none" stroke="#e5e7eb" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      {profile.features.map((f) => (
        <circle key={`${f.kind}:${f.pct}`} cx={x(f.pct)} cy={y(f.alt)} r={2.5} fill={f.kind === 'crest' ? '#f97316' : '#38bdf8'} vectorEffect="non-scaling-stroke" />
      ))}
    </svg>
  );
});

export default function ElevationAnalysis({
  channels,
  profile,
  lapLabel,
  cursorPct,
  lapLengthM,
  placeLabel,
  onJump,
}: {
  // The lap profiled (the reference lap, or the other when it has no altitude), null when neither has altitude
  channels: LapChannels3D | null;
  profile: ElevationProfile | null;
  lapLabel: string;
  cursorPct: number | null;
  lapLengthM: number;
  placeLabel(pct: number): string;
  // Move the cars to a lap position and mark it on the map
  onJump(pct: number): void;
}) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const units = useUnits();
  const t = dictionary.track3d.analysis.elevation;
  const unit = DISTANCE_UNIT[units];
  const num = (v: number, digits = 0, signed = false) => {
    if (!Number.isFinite(v)) return '—';
    const r = Number(v.toFixed(digits));
    return `${signed && r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  };
  const dist = (m: number, signed = false) => `${num(distanceFromMeters(m, units), 0, signed)} ${unit}`;
  const from = channels?.pcts[0] ?? 0;
  const to = channels ? channels.pcts[channels.pcts.length - 1] : 1;
  const startAlt = useMemo(() => channels?.altitude?.find(Number.isFinite) ?? NaN, [channels]);

  if (!channels || !profile) {
    return (
      <div className="rounded-lg border border-border bg-card px-3 py-2">
        <h4 className="text-xs font-semibold text-foreground">{t.title}</h4>
        <p className="text-[11px] text-muted-foreground">{t.noAltitude}</p>
      </div>
    );
  }
  const here = cursorPct === null ? NaN : valueAtPct(channels.pcts, channels.altitude, cursorPct);
  const gradientHere = cursorPct === null ? NaN : valueAtPct(channels.pcts, channels.gradient, cursorPct);
  const cursorX = cursorPct === null ? null : ((cursorPct - from) / (to - from)) * 100;
  const stat = (label: string, value: string, onClick?: () => void) => (
    <div className="flex flex-col">
      <dt className="tele-label">{label}</dt>
      <dd className="tele-num text-foreground">
        {onClick ? (
          <button type="button" onClick={onClick} className="underline decoration-dotted underline-offset-2 hover:text-primary" title={t.jump}>
            {value}
          </button>
        ) : (
          value
        )}
      </dd>
    </div>
  );

  return (
    <div className="space-y-2 rounded-lg border border-border bg-card px-3 py-2" data-track="track3d-elevation">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h4 className="text-xs font-semibold text-foreground">{t.title}</h4>
        <span className="text-[11px] text-muted-foreground">{fmt(t.lap, { lap: lapLabel })}</span>
      </div>
      <p className="text-[11px] text-muted-foreground">{t.source}</p>
      <div
        className="relative h-24 cursor-crosshair touch-none overflow-hidden rounded border border-border/60 bg-background/40"
        onPointerDown={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          onJump(from + ((e.clientX - box.left) / box.width) * (to - from));
        }}
      >
        <Profile channels={channels} profile={profile} from={from} to={to} />
        {cursorX !== null && cursorX >= 0 && cursorX <= 100 && (
          <div className="pointer-events-none absolute inset-0 border-l border-white/80" style={{ transform: `translateX(${cursorX}%)`, willChange: 'transform' }} />
        )}
      </div>
      <div className="flex flex-wrap gap-3 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-3 rounded-sm bg-orange-500/40" />
          {t.uphill}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-3 rounded-sm bg-sky-400/40" />
          {t.downhill}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-full bg-orange-500" />
          {t.crest}
        </span>
        <span className="flex items-center gap-1">
          <span className="inline-block h-2 w-2 rounded-full bg-sky-400" />
          {t.compression}
        </span>
      </div>
      <dl className="grid grid-cols-3 gap-x-4 gap-y-1.5 text-xs sm:grid-cols-7">
        {stat(t.highest, dist(profile.highest.alt), () => onJump(profile.highest.pct))}
        {stat(t.lowest, dist(profile.lowest.alt), () => onJump(profile.lowest.pct))}
        {stat(t.range, dist(profile.highest.alt - profile.lowest.alt))}
        {stat(t.climb, dist(profile.climb))}
        {stat(t.descent, dist(profile.descent))}
        {stat(t.current, `${dist(here)} (${t.sinceStart} ${dist(here - startAlt, true)})`)}
        {stat(t.gradientNow, `${num(gradientHere, 1, true)}%`)}
      </dl>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <p className="tele-label mb-1">{t.sections}</p>
          {profile.sections.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">{fmt(t.noSections, { n: num(SLOPE_THRESHOLD, 1) })}</p>
          ) : (
            <ul className="max-h-36 space-y-0.5 overflow-y-auto text-[11px]">
              {profile.sections.map((s) => (
                <li key={`${s.kind}:${s.from}`}>
                  <button type="button" onClick={() => onJump(s.from)} className="flex w-full gap-2 text-left hover:text-primary" title={t.jump}>
                    <span className={`w-20 shrink-0 font-semibold ${s.kind === 'uphill' ? 'text-orange-300' : 'text-sky-300'}`}>{s.kind === 'uphill' ? t.uphill : t.downhill}</span>
                    <span className="tele-num w-24 shrink-0 text-muted-foreground">
                      {placeLabel(s.from)}–{lapLengthM > 0 ? placeLabel(s.to) : ''}
                    </span>
                    <span className="tele-num text-foreground">{fmt(t.sectionRow, { rise: num(distanceFromMeters(s.rise, units), 0, true), unit, max: num(s.maxGradient, 1, true) })}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <p className="tele-label mb-1">{t.features}</p>
          {profile.features.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">{t.noFeatures}</p>
          ) : (
            <ul className="max-h-36 space-y-0.5 overflow-y-auto text-[11px]">
              {profile.features.map((f) => (
                <li key={`${f.kind}:${f.pct}`}>
                  <button type="button" onClick={() => onJump(f.pct)} className="flex w-full gap-2 text-left hover:text-primary" title={t.jump}>
                    <span className={`w-24 shrink-0 font-semibold ${f.kind === 'crest' ? 'text-orange-300' : 'text-sky-300'}`}>{f.kind === 'crest' ? t.crest : t.compression}</span>
                    <span className="tele-num w-20 shrink-0 text-muted-foreground">{placeLabel(f.pct)}</span>
                    <span className="tele-num text-foreground">{fmt(t.featureRow, { change: num(Math.abs(f.change), 1) })}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">{t.noCamber}</p>
    </div>
  );
}
