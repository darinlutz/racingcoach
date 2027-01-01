'use client';

import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { adminSectionId } from '@/components/AdminSection';
import Button from '@/components/Button';
import { useConfirm } from '@/components/ConfirmProvider';
import { useLanguage } from '@/components/LanguageProvider';
import type { Counted, RaceDirectorMetrics } from '@/lib/raceDirector/metrics';
import {
  RACE_DIRECTOR_ACCESS, RACE_DIRECTOR_BRANDING, RACE_DIRECTOR_VOICES, SETTING_NUMBERS, settingsProblem, VIDEO_LINES, type RaceDirectorSettings, type SettingNumber, type SettingSwitch,
} from '@/lib/raceDirector/settings';
import type { RaceDirectorUsage } from '@/lib/raceDirector/store';
import type { VideoUsage } from '@/lib/raceDirector/videoStore';
import { card, clock, field, send, useErrorText } from './raceWords';

type Loaded = { settings: RaceDirectorSettings; usage: RaceDirectorUsage; videos: VideoUsage; metrics: RaceDirectorMetrics; models: { commentary: string[]; review: string[] } };
const NUMBERS = Object.keys(SETTING_NUMBERS) as SettingNumber[];
const PROVIDERS: Record<string, string> = { elevenlabs: 'ElevenLabs', chirp: 'Google', openai: 'OpenAI' };
const textOf = (settings: RaceDirectorSettings) => Object.fromEntries(NUMBERS.map((key) => [key, settings[key]?.toString() ?? ''])) as Record<SettingNumber, string>;

function Stats({ of }: { of: [string, ReactNode][] }) {
  return <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">{of.map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-lg font-semibold tabular-nums">{value}</dd></div>)}</dl>;
}

// The codes the site and the collector give a problem, as docs/ai-race-director.md's Troubleshooting lists them
function Codes({ title, codes }: { title: string; codes: Counted[] }) {
  const { number } = useLanguage();
  if (codes.length === 0) return null;
  return <p className="mt-3 text-sm"><span className="text-muted-foreground">{title}:</span> {codes.map((c) => <span key={c.name} className="mr-3 whitespace-nowrap"><code>{c.name}</code> {number(c.n)}</span>)}</p>;
}

// AI Race Director's settings (who has it, what it may use and how long things are kept), what's stored, and what it did
// over the last 30 days. Admins only (/admin/race-director)
export default function RaceDirectorAdmin() {
  const { t, fmt, number } = useLanguage();
  const text = t.raceDirector.admin;
  const errorText = useErrorText();
  const ask = useConfirm();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [now, setNow] = useState<RaceDirectorSettings | null>(null); // as being changed, but for its numbers
  const [typed, setTyped] = useState<Record<SettingNumber, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; bad: boolean } | null>(null);

  useEffect(() => {
    void send<Loaded>('/api/admin/race-director').then(({ data }) => {
      if (!data) return setMessage({ text: t.raceDirector.errors.load, bad: true });
      setLoaded(data);
      setNow(data.settings);
      setTyped(textOf(data.settings));
    });
  }, [t]);
  if (!loaded || !now || !typed) return <p role={message ? 'alert' : undefined} className="text-sm text-muted-foreground">{message?.text ?? t.raceDirector.loading}</p>;
  const { settings: was, usage, videos, metrics, models } = loaded;

  const labels: Record<SettingNumber, string> = {
    retentionDays: text.retention, timelineQuotaGb: text.timelineQuota, maxMinutes: text.maxMinutes, videosPerMonth: text.videosPerMonth, videoQuotaGb: text.videoQuota, videoMaxMb: text.videoMax, videoDays: text.videoDays,
  };
  const save = async () => {
    const numbers = Object.fromEntries(NUMBERS.map((key) => [key, typed[key].trim() === '' ? null : Number(typed[key])]));
    const next = { ...now, ...numbers } as RaceDirectorSettings;
    const wrong = settingsProblem(next);
    if (wrong && wrong in labels) {
      const key = wrong as SettingNumber;
      const { min, max } = SETTING_NUMBERS[key];
      return setMessage({ text: `${labels[key]}: ${fmt(key === 'retentionDays' || key === 'videoDays' ? text.invalid : text.range, { min, max })}`, bad: true });
    }
    // These delete for good, so they're asked about
    for (const [key, words] of [['retentionDays', text.retentionConfirm], ['videoDays', text.videoDaysConfirm]] as const) {
      const [days, before] = [next[key], was[key]];
      if (days !== null && (before === null || days < before) && !(await ask.confirm({ message: fmt(words, { n: number(days) }) }))) return;
    }
    setBusy(true);
    const { data, error } = await send<{ settings: RaceDirectorSettings }>('/api/admin/race-director', 'PUT', next);
    setBusy(false);
    if (data) {
      setLoaded({ ...loaded, settings: data.settings });
      setNow(data.settings);
      setTyped(textOf(data.settings));
    }
    setMessage(data ? { text: text.saved, bad: false } : { text: errorText(error)!, bad: true });
  };

  const set = (change: Partial<RaceDirectorSettings>) => setNow({ ...now, ...change });
  const numberBox = (key: SettingNumber) => (
    <label key={key} className="block text-sm font-semibold">{labels[key]}
      <input type="number" min={SETTING_NUMBERS[key].min} max={SETTING_NUMBERS[key].max} className={`${field} mt-1 block max-w-32 font-normal`} value={typed[key]} onChange={(e) => setTyped({ ...typed, [key]: e.target.value })} />
    </label>
  );
  const tick = (key: SettingSwitch, label: string) => (
    <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" className="accent-[var(--primary)]" checked={now[key]} onChange={(e) => set({ [key]: e.target.checked })} />{label}</label>
  );
  const radios = <K extends 'access' | 'branding' | 'voices'>(key: K, legend: string, options: readonly (readonly [RaceDirectorSettings[K], string])[]) => (
    <fieldset>
      <legend className="mb-1 text-sm font-semibold">{legend}</legend>
      {options.map(([value, label]) => <label key={value} className="flex items-center gap-2 py-1 text-sm"><input type="radio" name={key} className="accent-[var(--primary)]" checked={now[key] === value} onChange={() => set({ [key]: value } as Partial<RaceDirectorSettings>)} />{label}</label>)}
    </fieldset>
  );
  const note = (words: string) => <p className="mt-1 text-xs text-muted-foreground">{words}</p>;
  const heading = (words: string) => <h2 className="mb-3 font-semibold">{words}</h2>;

  const none = t.raceDirector.none;
  const ms = (n: number | null) => (n == null ? none : fmt(t.raceDirector.review.ms, { n: number(n) }));
  const size = (bytes: number) => (bytes >= 1e9 ? `${number(bytes / 1e9, { maximumFractionDigits: 2 })} GB` : `${number(bytes / 1e6, { maximumFractionDigits: 1 })} MB`);
  const length = (millis: number | null) => (millis == null ? none : clock(millis / 1000));
  const branding = { off: text.brandingOff, closing: text.brandingClosing, always: text.brandingAlways };
  const voices = { all: text.voicesAll, standard: text.voicesStandard, off: text.voicesOff };
  const made = metrics.videos;
  const replays = metrics.matched + metrics.unmatched;
  return (
    <div className="space-y-4">
      <section className={card}>
        {radios('access', text.access, RACE_DIRECTOR_ACCESS.map((value) => [value, text[value]] as const))}
        {note(text.goldNote)}
        {note(text.memberNote)}
      </section>
      <section className={card}>
        {heading(text.sectionRaces)}
        {tick('recording', text.recording)}
        {note(text.recordingNote)}
        <div className="mt-4 flex flex-wrap gap-4">{numberBox('timelineQuotaGb')}{numberBox('retentionDays')}</div>
        {note(text.retentionNote)}
      </section>
      <section className={card}>
        {heading(text.sectionVideos)}
        <div className="flex flex-wrap gap-4">
          {numberBox('maxMinutes')}
          <label className="block text-sm font-semibold">{text.maxLines}
            <select className={`${field} mt-1 block max-w-32 font-normal`} value={now.maxLines} onChange={(e) => set({ maxLines: Number(e.target.value) as RaceDirectorSettings['maxLines'] })}>{VIDEO_LINES.map((n) => <option key={n} value={n}>{n}p</option>)}</select>
          </label>
          {numberBox('videosPerMonth')}
        </div>
        {note(text.maxMinutesNote)}
        {note(text.videosPerMonthNote)}
        <div className="mt-4">{radios('branding', text.branding, RACE_DIRECTOR_BRANDING.map((value) => [value, branding[value]] as const))}</div>
        {note(text.brandingNote)}
      </section>
      <section className={card}>
        {heading(text.sectionLibrary)}
        <div className="flex flex-wrap gap-4">{numberBox('videoQuotaGb')}{numberBox('videoMaxMb')}{numberBox('videoDays')}</div>
        {note(text.videoDaysNote)}
        {!videos.available && <p className="mt-2 text-sm text-amber-500">{text.noStorage}</p>}
      </section>
      <section className={card}>
        {heading(text.sectionAi)}
        <div className="space-y-2">{tick('commentary', text.commentary)}{tick('assessment', text.assessment)}</div>
        <div className="mt-4">{radios('voices', text.voices, RACE_DIRECTOR_VOICES.map((value) => [value, voices[value]] as const))}</div>
        {note(text.voicesNote)}
        <p className="mt-4 text-sm"><strong>{text.models}:</strong> {fmt(text.modelsNote, { commentary: models.commentary.join(', '), review: models.review.join(', ') })} <Link href={`/admin#${adminSectionId('aiModels')}`} className="text-primary underline">{text.modelsLink}</Link></p>
      </section>
      <section className={card}>
        {tick('diagnostics', text.diagnostics)}
        {note(text.diagnosticsNote)}
        <div className="mt-4 flex items-center gap-3"><Button disabled={busy} onClick={() => void save()}>{text.save}</Button>{message && <span role={message.bad ? 'alert' : 'status'} className={`text-sm ${message.bad ? 'text-bad-text' : 'text-positive'}`}>{message.text}</span>}</div>
        {note(text.soon)}
      </section>
      <section className={card} aria-label={fmt(text.metrics, { n: number(metrics.days) })}>
        {heading(fmt(text.metrics, { n: number(metrics.days) }))}
        <Stats of={[
          [text.racesRecorded, number(metrics.races)], [text.eventsFound, number(metrics.events)], [text.timelinesSent, size(metrics.timelineBytes)], [text.refused, number(metrics.refusals.reduce((n, r) => n + r.n, 0))],
          [text.matched, replays === 0 ? none : fmt(text.matchedOf, { ok: number(metrics.matched), all: number(replays) })], [text.started, number(made.started)], [text.made, number(made.done)], [text.notMade, number(made.failed)],
          [text.unmade, number(made.unfilmed + made.filming)], [text.madeLength, clock(made.seconds)], [text.filming, length(made.averageFilmMs)], [text.editing, length(made.averageEditMs)],
          ...(was.branding === 'off' && made.unbranded === 0 ? [] : [[text.unbranded, number(made.unbranded)] as [string, string]]), [text.uploaded, `${number(metrics.uploaded.videos)} (${size(metrics.uploaded.bytes)})`],
        ]} />
        <Codes title={text.whyRefused} codes={metrics.refusals} />
        <Codes title={text.whyNot} codes={made.problems} />
        <h3 className="mb-2 mt-5 text-sm font-semibold">{text.aiUse}</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm tabular-nums">
            <thead className="text-xs text-muted-foreground"><tr>{[text.feature, text.calls, text.callsFailed, text.callsRefused, text.tokensIn, text.tokensOut, text.cost].map((label) => <th key={label} scope="col" className="py-1 pr-3 font-medium">{label}</th>)}</tr></thead>
            <tbody>
              {metrics.ai.map((row) => (
                <tr key={row.feature} className="border-t border-border">
                  <th scope="row" className="py-1.5 pr-3 font-medium">{row.feature === 'raceDirectorCommentary' ? text.writing : text.assessing}</th>
                  {[row.calls, row.failed, row.refused, row.inputTokens, row.outputTokens].map((n, i) => <td key={i} className="pr-3">{number(n)}</td>)}
                  <td>{number(row.usd, { style: 'currency', currency: 'USD', maximumFractionDigits: row.usd > 0 && row.usd < 1 ? 4 : 2 })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-sm"><strong className="font-semibold">{text.speaking}:</strong> {metrics.voices.length === 0 ? text.nothing : metrics.voices.map((v) => fmt(text.spokenBy, { provider: PROVIDERS[v.provider] ?? v.provider, clips: number(v.clips), length: clock(v.seconds) })).join(' · ')}</p>
        {note(text.metricsNote)}
      </section>
      <section className={card}>
        {heading(text.usage)}
        <Stats of={[
          [text.races, number(usage.races)], [text.drivers, number(usage.drivers)], [text.events, number(usage.events)], [text.size, size(usage.bytes)],
          [text.ready, number(usage.ready)], [text.failed, number(usage.failed)], [text.average, ms(usage.averageMs)], [text.slowest, ms(usage.slowestMs)],
          [text.videos, number(videos.videos)], [text.videoSize, size(videos.bytes)], [text.links, number(videos.links)],
        ]} />
      </section>
    </div>
  );
}
