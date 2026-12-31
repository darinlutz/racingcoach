'use client';

import { useEffect, useState } from 'react';
import Button from '@/components/Button';
import { useConfirm } from '@/components/ConfirmProvider';
import { useLanguage } from '@/components/LanguageProvider';
import { RACE_DIRECTOR_ACCESS, RETENTION_DAYS, VIDEO_MAX_MB, VIDEO_QUOTA_GB, type RaceDirectorAccess, type RaceDirectorSettings } from '@/lib/raceDirector/settings';
import type { RaceDirectorUsage } from '@/lib/raceDirector/store';
import type { VideoUsage } from '@/lib/raceDirector/videoStore';
import { card, field, send, useErrorText } from './raceWords';

const daysOf = (text: string) => (text.trim() === '' ? null : Number(text));
const within = (n: number, { min, max }: { min: number; max: number }) => Number.isInteger(n) && n >= min && n <= max;

// AI Race Director's settings (who has it, how long races and videos are kept, how much room videos get) and what's stored. Admins only (/admin/race-director)
export default function RaceDirectorAdmin() {
  const { t, fmt, number } = useLanguage();
  const text = t.raceDirector.admin;
  const errorText = useErrorText();
  const ask = useConfirm();
  const [usage, setUsage] = useState<RaceDirectorUsage | null>(null);
  const [videoUsage, setVideoUsage] = useState<VideoUsage | null>(null);
  const [was, setWas] = useState<RaceDirectorSettings | null>(null);
  const [access, setAccess] = useState<RaceDirectorAccess>('admins');
  const [days, setDays] = useState('');
  const [quota, setQuota] = useState('');
  const [largest, setLargest] = useState('');
  const [videoDays, setVideoDays] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);

  useEffect(() => {
    void send<{ settings: RaceDirectorSettings; usage: RaceDirectorUsage; videos: VideoUsage }>('/api/admin/race-director').then(({ data }) => {
      if (!data) return setMessage({ text: t.raceDirector.errors.load, bad: true });
      setUsage(data.usage);
      setVideoUsage(data.videos);
      setWas(data.settings);
      setAccess(data.settings.access);
      setDays(data.settings.retentionDays?.toString() ?? '');
      setQuota(String(data.settings.videoQuotaGb));
      setLargest(String(data.settings.videoMaxMb));
      setVideoDays(data.settings.videoDays?.toString() ?? '');
    });
  }, [t]);

  const save = async () => {
    const next: RaceDirectorSettings = { access, retentionDays: daysOf(days), videoQuotaGb: Number(quota), videoMaxMb: Number(largest), videoDays: daysOf(videoDays) };
    const bad = (words: string) => setMessage({ text: words, bad: true });
    for (const n of [next.retentionDays, next.videoDays]) if (n !== null && !within(n, RETENTION_DAYS)) return bad(fmt(text.invalid, RETENTION_DAYS));
    if (!within(next.videoQuotaGb, VIDEO_QUOTA_GB)) return bad(`${text.videoQuota}: ${fmt(text.range, VIDEO_QUOTA_GB)}`);
    if (!within(next.videoMaxMb, VIDEO_MAX_MB)) return bad(`${text.videoMax}: ${fmt(text.range, VIDEO_MAX_MB)}`);
    // These delete for good, so they're asked about
    for (const [key, words] of [['retentionDays', text.retentionConfirm], ['videoDays', text.videoDaysConfirm]] as const) {
      const [now, before] = [next[key], was?.[key] ?? null];
      if (now !== null && (before === null || now < before) && !(await ask.confirm({ message: fmt(words, { n: number(now) }) }))) return;
    }
    setBusy(true);
    const { data, error } = await send<{ settings: RaceDirectorSettings }>('/api/admin/race-director', 'PUT', next);
    setBusy(false);
    if (data) setWas(data.settings);
    setMessage(data ? { text: text.saved, bad: false } : { text: errorText(error)!, bad: true });
  };
  const ms = (n: number | null) => (n == null ? t.raceDirector.none : fmt(t.raceDirector.review.ms, { n: number(n) }));
  if (!was || !usage || !videoUsage) return <p role={message ? 'alert' : undefined} className="text-sm text-muted-foreground">{message?.text ?? t.raceDirector.loading}</p>;
  const stats: [string, string][] = [
    [text.races, number(usage.races)], [text.drivers, number(usage.drivers)], [text.events, number(usage.events)], [text.size, `${number(usage.bytes / 1e6, { maximumFractionDigits: 1 })} MB`],
    [text.ready, number(usage.ready)], [text.failed, number(usage.failed)], [text.average, ms(usage.averageMs)], [text.slowest, ms(usage.slowestMs)],
    [text.videos, number(videoUsage.videos)], [text.videoSize, `${number(videoUsage.bytes / 1e9, { maximumFractionDigits: 2 })} GB`], [text.links, number(videoUsage.links)],
  ];
  return (
    <div className="space-y-4">
      <section className={card}>
        <fieldset>
          <legend className="mb-2 font-semibold">{text.access}</legend>
          {RACE_DIRECTOR_ACCESS.map((value) => (
            <label key={value} className="flex items-center gap-2 py-1 text-sm"><input type="radio" name="access" className="accent-[var(--primary)]" checked={access === value} onChange={() => setAccess(value)} />{text[value]}</label>
          ))}
        </fieldset>
        <p className="mt-1 text-xs text-muted-foreground">{text.goldNote}</p>
        <label className="mt-4 block text-sm font-semibold">{text.retention}<input type="number" min={RETENTION_DAYS.min} max={RETENTION_DAYS.max} className={`${field} mt-1 block max-w-32 font-normal`} value={days} onChange={(e) => setDays(e.target.value)} /></label>
        <p className="mt-1 text-xs text-muted-foreground">{text.retentionNote}</p>
        <div className="mt-4 flex flex-wrap gap-4">
          {([[text.videoQuota, quota, setQuota, VIDEO_QUOTA_GB], [text.videoMax, largest, setLargest, VIDEO_MAX_MB], [text.videoDays, videoDays, setVideoDays, RETENTION_DAYS]] as const).map(([label, value, set, range]) => (
            <label key={label} className="block text-sm font-semibold">{label}<input type="number" min={range.min} max={range.max} className={`${field} mt-1 block max-w-32 font-normal`} value={value} onChange={(e) => set(e.target.value)} /></label>
          ))}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{text.videoDaysNote}</p>
        {!videoUsage.available && <p className="mt-2 text-sm text-amber-500">{text.noStorage}</p>}
        <div className="mt-4 flex items-center gap-3"><Button disabled={busy} onClick={() => void save()}>{text.save}</Button>{message && <span role={message.bad ? 'alert' : 'status'} className={`text-sm ${message.bad ? 'text-bad-text' : 'text-positive'}`}>{message.text}</span>}</div>
      </section>
      <section className={card}>
        <h2 className="mb-3 font-semibold">{text.usage}</h2>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{stats.map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-lg font-semibold tabular-nums">{value}</dd></div>)}</dl>
      </section>
    </div>
  );
}
