'use client';

import { useLanguage } from '@/components/LanguageProvider';
import { CAMERA_FOLLOWS, CAMERA_LIMITS, CAMERA_MODES, DEFAULT_CAMERA, type CameraMode, type CameraSettings } from '@/lib/track3d/cameraRig';
import { CAR_SCALES, type CarDisplay } from '@/lib/track3d/viewPreferences';

// The camera mode and who it follows, always on the toolbar
export function CameraModeBar({
  settings,
  onChange,
  disabled,
}: {
  settings: CameraSettings;
  onChange: (next: CameraSettings) => void;
  // The 2D view is always seen from above
  disabled: boolean;
}) {
  const { t: dictionary } = useLanguage();
  const t = dictionary.track3d.cameras;
  const followDisabled = disabled || settings.mode === 'free' || settings.mode === 'comparison' || settings.mode === 'corner';
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <label className="flex items-center gap-1.5 text-xs" title={disabled ? t.only3d : undefined}>
        <span className="tele-label">{t.label}</span>
        <select
          value={settings.mode}
          disabled={disabled}
          onChange={(e) => onChange({ ...settings, mode: e.target.value as CameraMode })}
          className="rounded-md border border-border bg-background px-1.5 py-1 text-xs text-foreground disabled:opacity-50"
          data-track="track3d-camera-mode"
        >
          {CAMERA_MODES.map((m) => (
            <option key={m} value={m}>
              {t.modes[m]}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center gap-1" role="group" aria-label={t.follow}>
        <span className="tele-label mr-1">{t.follow}</span>
        {CAMERA_FOLLOWS.map((f) => (
          <button
            key={f}
            type="button"
            disabled={followDisabled}
            aria-pressed={settings.follow === f}
            onClick={() => onChange({ ...settings, follow: f })}
            className={`rounded-md px-2 py-1 text-xs font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
              settings.follow === f ? 'bg-primary text-white' : 'border border-border bg-card text-muted-foreground hover:text-foreground'
            }`}
          >
            {t.follows[f]}
          </button>
        ))}
      </div>
    </div>
  );
}

// The camera's adjustments and the cars' display (drawing only: a display scale above 1 says so), in the Camera &
// cars panel
export default function CameraControls({
  camera,
  onCamera,
  cars,
  onCars,
  onSave,
  saved,
}: {
  camera: CameraSettings;
  onCamera: (next: CameraSettings) => void;
  cars: CarDisplay;
  onCars: (next: CarDisplay) => void;
  onSave: () => void;
  saved: boolean;
}) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const t = dictionary.track3d.cameras;
  const c = dictionary.track3d.cars;
  const num = (v: number, digits = 0) => v.toLocaleString(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits });
  const slider = (key: keyof typeof CAMERA_LIMITS, label: string, shown: string) => (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <span className="w-24 shrink-0">{label}</span>
      <input
        type="range"
        min={CAMERA_LIMITS[key].min}
        max={CAMERA_LIMITS[key].max}
        step={CAMERA_LIMITS[key].step}
        value={camera[key]}
        disabled={camera.mode === 'free'}
        onChange={(e) => onCamera({ ...camera, [key]: Number(e.target.value) })}
        className="w-32 accent-primary disabled:opacity-40"
      />
      <span className="tele-num w-14 text-right text-foreground">{shown}</span>
    </label>
  );
  const check = (key: 'show' | 'labels' | 'speeds' | 'trails', label: string) => (
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <input type="checkbox" checked={cars[key]} onChange={(e) => onCars({ ...cars, [key]: e.target.checked })} className="accent-primary" />
      {label}
    </label>
  );
  const scaleIndex = Math.max(0, CAR_SCALES.indexOf(cars.scale));

  return (
    <div className="mt-2 grid gap-x-8 gap-y-2 border-t border-border pt-2 md:grid-cols-2">
      <div className="space-y-1.5">
        {slider('distance', t.distance, `${num(camera.distance, 1)}×`)}
        {slider('height', t.height, `${camera.height > 0 ? '+' : ''}${num(camera.height)} m`)}
        {slider('pitch', t.pitch, `${camera.pitch > 0 ? '+' : ''}${num(camera.pitch)}°`)}
        {slider('heading', t.heading, `${camera.heading > 0 ? '+' : ''}${num(camera.heading)}°`)}
        {camera.mode === 'free' && <p className="text-[11px] text-muted-foreground">{t.freeNote}</p>}
        <button
          type="button"
          onClick={() => onCamera({ ...DEFAULT_CAMERA, mode: camera.mode, follow: camera.follow })}
          className="rounded-md border border-border bg-card px-2.5 py-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
        >
          {t.reset}
        </button>
      </div>
      <div className="space-y-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          {check('show', c.show)}
          {check('labels', c.labels)}
          {check('speeds', c.speeds)}
          {check('trails', c.trails)}
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <span className="w-24 shrink-0">{c.scale}</span>
          <input
            type="range"
            min={0}
            max={CAR_SCALES.length - 1}
            step={1}
            value={scaleIndex}
            onChange={(e) => onCars({ ...cars, scale: CAR_SCALES[Number(e.target.value)] })}
            className="w-32 accent-primary"
          />
          <span className={`tele-num w-24 text-right ${cars.scale === 1 ? 'text-foreground' : 'text-amber-300'}`}>
            {cars.scale === 1 ? c.trueScale : `${num(cars.scale)}×`}
          </span>
        </label>
        {cars.scale !== 1 && <p className="text-[11px] text-amber-200/90">{fmt(c.scaleNote, { n: num(cars.scale) })}</p>}
        <p className="text-[11px] text-muted-foreground">{c.pitchNote}</p>
        <div className="flex items-center gap-2 pt-1">
          <button
            type="button"
            onClick={onSave}
            className="rounded-md border border-border bg-card px-2.5 py-1 text-xs font-semibold text-muted-foreground hover:text-foreground"
            data-track="track3d-save-preferences"
          >
            {t.save}
          </button>
          {saved && <span className="text-[11px] text-emerald-300">{t.saved}</span>}
        </div>
      </div>
    </div>
  );
}
