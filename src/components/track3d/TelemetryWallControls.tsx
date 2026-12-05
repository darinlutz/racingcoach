'use client';

import { useLanguage } from '@/components/LanguageProvider';
import type { WallMode } from '@/lib/track3d/telemetryWalls';

// 3D Track Analysis's display settings (docs/track-3d-analysis.md): what's shown and how. They change only the
// drawing, never a measured value. Kept for the page's life, not stored.
export type WallSettings = {
  mode: WallMode;
  showWalls: boolean;
  wallHeight: number; // m at 100%
  wallOpacity: number; // 0-1
  lineWidth: number; // px
  lineOpacity: number; // 0-1
  intensity: number; // color intensity, 1 as designed
  smoothing: number; // s either side
  offset: number; // m
  showTarget: boolean;
  showCompare: boolean;
  showCorners: boolean;
  showReferences: boolean;
};

export const DEFAULT_WALL_SETTINGS: WallSettings = {
  mode: 'pedals',
  showWalls: true,
  wallHeight: 25,
  wallOpacity: 0.55,
  lineWidth: 4,
  lineOpacity: 1,
  intensity: 1,
  smoothing: 0,
  offset: 0,
  showTarget: true,
  showCompare: true,
  showCorners: true,
  showReferences: false,
};

const SMOOTHING_STEPS = [0, 0.05, 0.1, 0.25, 0.5];

export default function TelemetryWallControls({
  settings,
  onChange,
}: {
  settings: WallSettings;
  onChange: (next: WallSettings) => void;
}) {
  const { t: dictionary, locale } = useLanguage();
  const t = dictionary.track3d.walls.settings;
  const set = <K extends keyof WallSettings>(key: K, value: WallSettings[K]) => onChange({ ...settings, [key]: value });
  const num = (v: number, digits = 0) => v.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });

  const slider = (key: 'wallHeight' | 'wallOpacity' | 'lineWidth' | 'lineOpacity' | 'intensity' | 'offset', label: string, min: number, max: number, step: number, shown: string) => (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="w-28 shrink-0">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={settings[key]}
        onChange={(e) => set(key, Number(e.target.value))}
        className="w-32 accent-primary"
      />
      <span className="tele-num w-14 text-right text-foreground">{shown}</span>
    </label>
  );
  const check = (key: 'showTarget' | 'showCompare' | 'showWalls' | 'showCorners' | 'showReferences', label: string) => (
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <input type="checkbox" checked={settings[key]} onChange={(e) => set(key, e.target.checked)} className="accent-primary" />
      {label}
    </label>
  );
  const disabled = (label: string, why: string) => (
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground/60" title={why}>
      <input type="checkbox" checked={false} disabled className="accent-primary" />
      {label}
    </label>
  );
  const smoothingIndex = Math.max(0, SMOOTHING_STEPS.indexOf(settings.smoothing));

  return (
    <div className="mt-2 grid gap-x-8 gap-y-2 border-t border-border pt-2 md:grid-cols-2">
      <div className="space-y-1.5">
        {slider('wallHeight', t.wallHeight, 5, 80, 1, `${num(settings.wallHeight)} m`)}
        {slider('wallOpacity', t.wallOpacity, 0.1, 0.95, 0.05, `${num(settings.wallOpacity * 100)}%`)}
        {slider('lineWidth', t.lineWidth, 1, 10, 1, `${num(settings.lineWidth)} px`)}
        {slider('lineOpacity', t.lineOpacity, 0.2, 1, 0.05, `${num(settings.lineOpacity * 100)}%`)}
        {slider('intensity', t.intensity, 0.4, 1.6, 0.1, `${num(settings.intensity * 100)}%`)}
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="w-28 shrink-0">{t.smoothing}</span>
          <input
            type="range"
            min={0}
            max={SMOOTHING_STEPS.length - 1}
            step={1}
            value={smoothingIndex}
            onChange={(e) => set('smoothing', SMOOTHING_STEPS[Number(e.target.value)])}
            className="w-32 accent-primary"
          />
          <span className="tele-num w-14 text-right text-foreground">{settings.smoothing === 0 ? t.smoothingOff : `±${num(settings.smoothing, 2)} s`}</span>
        </label>
        {slider('offset', t.offset, 0, 20, 0.5, `${num(settings.offset, 1)} m`)}
      </div>
      <div className="space-y-1.5">
        <p className="tele-label">{t.show}</p>
        <div className="grid grid-cols-2 gap-1.5">
          {check('showTarget', t.showTarget)}
          {check('showCompare', t.showCompare)}
          {check('showWalls', t.showWalls)}
          {check('showCorners', t.showCorners)}
          {check('showReferences', t.showReferences)}
          {disabled(t.showCars, t.carsLater)}
          {disabled(t.showBoundaries, t.noBoundaries)}
        </div>
        <p className="pt-1 text-[11px] text-muted-foreground">{t.note}</p>
        <button
          type="button"
          onClick={() => onChange({ ...DEFAULT_WALL_SETTINGS, mode: settings.mode })}
          className="rounded-md border border-border bg-card px-2.5 py-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
        >
          {t.reset}
        </button>
      </div>
    </div>
  );
}
