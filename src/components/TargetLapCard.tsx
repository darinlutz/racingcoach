'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowUp,
  Car,
  Clock,
  Cloud,
  CloudOff,
  CloudRain,
  CloudSun,
  Cloudy,
  Download,
  Droplets,
  Layers,
  MapPin,
  Sun,
  Target,
  Thermometer,
  ThermometerSun,
  Trash2,
  UploadCloud,
  User,
  Waves,
  Wind,
  type LucideIcon,
} from 'lucide-react';
import ConfirmDialog from '@/components/ConfirmDialog';
import { useLanguage } from '@/components/LanguageProvider';
import SetTargetLapDialog, { type SetTargetLapStep } from '@/components/SetTargetLapDialog';
import { useUnits } from '@/components/UnitsProvider';
import { carPictureUrl } from '@/lib/carPictures';
import { formatLapTime } from '@/lib/lapData';
import { targetLapParts, uploadTargetLap, type SavedTargetLap } from '@/lib/targetLapUpload';
import { hasWeather, type TargetLapWeather } from '@/lib/targetLapWeather';
import { formatSpeed, formatTemperature } from '@/lib/units';

// Debrief Coach's Target Lap card, at its top: one lap CSV saved for the user (racingcoach."Users"."TargetLap").
// Drop a CSV on it or browse for one (confirmed in SetTargetLapDialog), or tick a lap's Target box below and press Set Target. Shows the current
// Target Lap (its time, track, driver and car, with the car's picture when there is one) with Download and Remove, and
// the conditions it was driven in (src/lib/targetLapWeather.ts): a recorded lap's own, the session a theoretical lap
// was built from, or an Expert Reference's (e.g. a VRS lap's). A dropped CSV carries none, and the card says so.
// Loaded again when `version` changes (a Set Target button elsewhere in Debrief Coach); `onChange` tells Debrief Coach
// when this card sets or removes it.
export default function TargetLapCard({ version = 0, onChange }: { version?: number; onChange?: () => void }) {
  const { t, fmt, locale } = useLanguage();
  const c = t.targetLap;
  const [targetLap, setTargetLap] = useState<SavedTargetLap | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  // Stable, so the dialog's Escape listener isn't re-added on every render
  const closeConfirm = useCallback(() => setConfirmingRemove(false), []);
  // The dropped or browsed CSV waiting in the Set Target dialog (kept after it closes, while it fades out)
  const [pendingFile, setPendingFile] = useState<File | null>(null);
  const [setOpen, setSetOpen] = useState(false);
  const [setStep, setSetStep] = useState<SetTargetLapStep>('confirm');
  const [setError, setSetError] = useState('');
  const closeSetTarget = useCallback(() => setSetOpen(false), []);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/account/target-lap?info=1')
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || t.api.failedLoadTargetLap);
        if (!cancelled) setTargetLap(data.targetLap);
      })
      .catch((err: Error) => {
        if (!cancelled) setMessage({ ok: false, text: err.message });
      })
      .finally(() => {
        if (!cancelled) setLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [t, version]);

  // A dropped or browsed CSV is only saved once the user confirms it in SetTargetLapDialog
  const pick = (files: FileList | null | undefined) => {
    if (!files || files.length === 0 || busy) return;
    if (files.length > 1) {
      setMessage({ ok: false, text: c.onlyOne });
      return;
    }
    setMessage(null);
    setPendingFile(files[0]);
    setSetStep('confirm');
    setSetError('');
    setSetOpen(true);
  };

  const save = async () => {
    if (!pendingFile) return;
    setBusy(true);
    setSetError('');
    setSetStep('saving');
    try {
      setTargetLap(await uploadTargetLap(pendingFile, t.api.failedSaveTargetLap));
      setSetStep('saved');
      onChange?.();
    } catch (err) {
      setSetError(err instanceof Error ? err.message : t.api.failedSaveTargetLap);
      setSetStep('confirm');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setConfirmingRemove(false);
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch('/api/account/target-lap', { method: 'DELETE' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || t.api.failedRemoveTargetLap);
      setTargetLap(null);
      setMessage({ ok: true, text: c.removed });
      onChange?.();
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : t.api.failedRemoveTargetLap });
    } finally {
      setBusy(false);
    }
  };

  const parts = targetLap && targetLapParts(targetLap.fileName);
  const weather = targetLap && hasWeather(targetLap.weather) ? targetLap.weather : null;
  // Where the lap came from: its weather says, else a theoretical lap's file name (one saved before the weather was)
  const source: keyof typeof c.sources = weather?.origin ?? (/ - Optimal\.csv$/i.test(targetLap?.fileName ?? '') ? 'optimalLap' : 'file');
  const picture = parts ? carPictureUrl(parts.car) : null;

  return (
    <section className="relative overflow-hidden rounded-xl border border-positive/40 bg-card px-5 py-5 shadow-lg shadow-positive/5">
      {/* A green glow, a racing stripe along the top and a faint checkered flag in the corner */}
      <div aria-hidden className="pointer-events-none absolute -left-24 -top-28 h-64 w-64 rounded-full bg-positive/15 blur-3xl" />
      <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-positive via-positive/50 to-transparent" />
      <div
        aria-hidden
        className="pointer-events-none absolute right-0 top-0 h-20 w-56 bg-[repeating-conic-gradient(var(--foreground)_0_25%,transparent_0_50%)] bg-[length:14px_14px] opacity-[0.06] [mask-image:linear-gradient(to_left,black,transparent)]"
      />

      <header className="relative mb-4 flex items-start gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-positive/15 ring-1 ring-positive/40">
          <Target className="h-5 w-5 text-positive" aria-hidden />
        </span>
        <div className="min-w-0">
          <h2 className="text-lg font-bold uppercase tracking-[0.18em] text-positive">{c.title}</h2>
          <p className="text-sm text-muted-foreground">{c.intro}</p>
        </div>
      </header>

      {/* The current Target Lap with the drop zone to its right, stacked on small screens */}
      <div className="relative grid gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]">
        {targetLap ? (
          <div className="min-w-0 space-y-4 rounded-lg border border-border bg-secondary/70 p-4">
            <div className="flex flex-wrap items-center gap-4">
              {picture && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={picture} alt={parts?.car ?? ''} className="h-16 w-28 shrink-0 rounded-md object-cover ring-1 ring-border" />
              )}
              <div className="min-w-0 flex-1">
                <span className="mb-1 inline-flex items-center rounded-full bg-positive/15 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-positive ring-1 ring-positive/30">
                  {c.sources[source]}
                </span>
                {parts ? (
                  <>
                    <p className="flex items-center gap-1.5 truncate text-base font-semibold text-foreground">
                      <MapPin className="h-4 w-4 shrink-0 text-positive" aria-hidden />
                      <span className="truncate">{parts.track}</span>
                    </p>
                    <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
                      <span className="inline-flex items-center gap-1">
                        <User className="h-3.5 w-3.5" aria-hidden />
                        {parts.driver}
                      </span>
                      <span className="inline-flex min-w-0 items-center gap-1">
                        <Car className="h-3.5 w-3.5 shrink-0" aria-hidden />
                        <span className="truncate">{parts.car}</span>
                      </span>
                    </p>
                  </>
                ) : (
                  <p className="truncate text-sm font-semibold text-foreground">{targetLap.fileName}</p>
                )}
              </div>
              {parts && (
                <div className="text-right">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{c.lapTime}</p>
                  <p className="font-mono text-3xl font-bold tabular-nums text-positive [text-shadow:0_0_18px_color-mix(in_oklch,var(--positive)_45%,transparent)]">
                    {formatLapTime(parts.lapTime)}
                  </p>
                </div>
              )}
            </div>

            <TargetConditions weather={weather} />

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
              <p className="text-xs text-muted-foreground">
                {fmt(c.setOn, { date: new Date(targetLap.setAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })}
              </p>
              <div className="flex gap-2">
                <a
                  href="/api/account/target-lap"
                  download={targetLap.fileName}
                  data-track="download-target-lap"
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:border-positive hover:text-positive"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden />
                  {c.download}
                </a>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmingRemove(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:border-primary hover:text-primary disabled:opacity-50"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  {c.remove}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex min-h-40 flex-col items-center justify-center gap-2 rounded-lg border border-border bg-secondary/70 p-6 text-center">
            <Target className="h-10 w-10 text-positive/40" aria-hidden />
            <p className="text-sm text-muted-foreground">{loaded ? c.none : t.common.loading}</p>
          </div>
        )}

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            pick(e.dataTransfer.files);
          }}
          className={`flex min-h-40 flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed px-4 py-6 text-center transition-colors ${
            dragging ? 'border-positive bg-positive/10' : 'border-border bg-secondary/70 hover:border-positive/50'
          }`}
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-positive/10 ring-1 ring-positive/30">
            <UploadCloud className="h-6 w-6 text-positive" aria-hidden />
          </span>
          <p className="text-sm text-muted-foreground">{busy ? c.saving : c.drop}</p>
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
            className="rounded-lg border border-positive/40 bg-positive/15 px-4 py-2 text-sm font-semibold text-positive transition-colors hover:bg-positive/25 disabled:opacity-50"
          >
            {t.laps.browseFiles}
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="text/csv,.csv"
            className="hidden"
            aria-label={c.title}
            onChange={(e) => {
              pick(e.target.files);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      <ConfirmDialog
        open={confirmingRemove}
        title={c.removeConfirm}
        confirmLabel={c.remove}
        cancelLabel={t.common.cancel}
        onConfirm={() => void remove()}
        onCancel={closeConfirm}
      >
        {targetLap && (parts ? `${parts.driver} • ${parts.car} • ${parts.track} • ${formatLapTime(parts.lapTime)}` : targetLap.fileName)}
      </ConfirmDialog>

      <SetTargetLapDialog
        open={setOpen}
        step={setStep}
        fileName={pendingFile?.name ?? ''}
        error={setError}
        onConfirm={() => void save()}
        onClose={closeSetTarget}
      />

      {message && (
        <p role="status" className={`relative mt-3 text-sm ${message.ok ? 'text-positive' : 'text-red-300'}`}>
          {message.text}
        </p>
      )}
    </section>
  );
}

const SKY_ICONS: Record<NonNullable<TargetLapWeather['sky']>, LucideIcon> = {
  clear: Sun,
  partlyCloudy: CloudSun,
  mostlyCloudy: Cloud,
  overcast: Cloudy,
};

// The Target Lap's conditions as tiles, each with an icon, in the user's units; or why there are none
function TargetConditions({ weather }: { weather: TargetLapWeather | null }) {
  const { t, fmt, locale } = useLanguage();
  const units = useUnits();
  const c = t.targetLap;
  const headings = t.weather.headings;

  if (!weather) {
    return (
      <div className="flex items-start gap-3 rounded-lg border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
        <CloudOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <p>{c.noWeather}</p>
      </div>
    );
  }

  const w = weather;
  const tiles: { icon: LucideIcon; label: string; value: string; arrow?: number }[] = [];
  if (w.airTempC !== null) tiles.push({ icon: Thermometer, label: headings.airTemp, value: formatTemperature(w.airTempC, units) });
  if (w.trackTempC !== null) tiles.push({ icon: ThermometerSun, label: headings.trackTemp, value: formatTemperature(w.trackTempC, units) });
  if (w.humidityPct !== null) tiles.push({ icon: Droplets, label: headings.humidity, value: `${Math.round(w.humidityPct)}%` });
  if (w.windSpeedMs !== null) {
    // iRacing's and VRS's wind direction is where it blows from; the arrow points where it blows to
    const point = w.windDirectionDeg !== null ? ` ${t.weather.compass[Math.round(w.windDirectionDeg / 45) % 8]}` : '';
    tiles.push({
      icon: Wind,
      label: headings.wind,
      value: `${formatSpeed(w.windSpeedMs, units, 0)}${point}`,
      arrow: w.windDirectionDeg !== null ? (w.windDirectionDeg + 180) % 360 : undefined,
    });
  }
  if (w.sky) tiles.push({ icon: SKY_ICONS[w.sky], label: c.sky, value: c.skies[w.sky] });
  if (w.precipitationPct !== null) tiles.push({ icon: CloudRain, label: c.rain, value: `${Math.round(w.precipitationPct)}%` });
  if (w.surface) tiles.push({ icon: Waves, label: c.surface, value: c.surfaces[w.surface] });
  if (w.trackUsage) {
    tiles.push({ icon: Layers, label: headings.trackUsage, value: t.weather.trackUsageStates[w.trackUsage.toLowerCase()] ?? w.trackUsage });
  } else if (w.trackUsagePct !== null) {
    tiles.push({ icon: Layers, label: headings.trackUsage, value: `${Math.round(w.trackUsagePct)}%` });
  }
  if (w.simulatedDate || w.simulatedTimeOfDay) {
    const date = w.simulatedDate
      ? new Date(`${w.simulatedDate}T00:00:00Z`).toLocaleDateString(locale, { dateStyle: 'medium', timeZone: 'UTC' })
      : '';
    tiles.push({ icon: Clock, label: c.simTime, value: [date, w.simulatedTimeOfDay].filter(Boolean).join(' · ') });
  }

  return (
    <div>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h3 className="text-[11px] font-semibold uppercase tracking-wider text-positive">{c.conditions}</h3>
        <p className="text-xs text-muted-foreground">
          {c.conditionsFrom[w.origin]}
          {w.drivenAt && (
            <> {fmt(c.driven, { date: new Date(w.drivenAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) })}</>
          )}
        </p>
      </div>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
        {tiles.map(({ icon: Icon, label, value, arrow }) => (
          <li key={label} className="flex items-center gap-2.5 rounded-lg border border-border bg-card/80 px-3 py-2" title={`${label}: ${value}`}>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-positive/10">
              <Icon className="h-4 w-4 text-positive" aria-hidden />
            </span>
            <span className="min-w-0">
              <span className="block text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
              <span className="flex items-center gap-1 text-sm font-semibold text-foreground">
                <span className="truncate">{value}</span>
                {arrow !== undefined && (
                  <ArrowUp className="h-3.5 w-3.5 shrink-0 text-positive" style={{ transform: `rotate(${arrow}deg)` }} aria-hidden />
                )}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
