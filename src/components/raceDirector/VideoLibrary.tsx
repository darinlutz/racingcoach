'use client';

import { Check, Copy, Download, Link2, Pencil, Play, Trash2, X } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import Button, { buttonVariants } from '@/components/Button';
import { useConfirm } from '@/components/ConfirmProvider';
import { useLanguage } from '@/components/LanguageProvider';
import LocalTime from '@/components/LocalTime';
import { NAME_LENGTH, SHARE_DAYS, type VideoTarget } from '@/lib/raceDirector/videoRules';
import type { LibraryVideo, VideoLibraryView } from '@/lib/raceDirector/videoStore';
import { card, clock, field, send, useErrorText } from './raceWords';
import VideoPlayer from './VideoPlayer';

// Names, the same in every language
const TARGET_NAMES: Record<Exclude<VideoTarget, 'none'>, string> = { youtube: 'YouTube', shorts: 'YouTube Shorts', reels: 'Instagram Reels', tiktok: 'TikTok', discord: 'Discord' };

// The driver's own uploaded videos (/race-director/videos, docs/ai-race-director.md, Video library and sharing)
export default function VideoLibrary() {
  const { t, fmt, number } = useLanguage();
  const text = t.raceDirector.videos;
  const errorText = useErrorText();
  const [library, setLibrary] = useState<VideoLibraryView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data } = await send<VideoLibraryView>('/api/race-director/videos');
    setError(data ? null : 'load');
    if (data) setLibrary(data);
  }, []);
  useEffect(() => {
    // The first load
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  if (!library)
    return error ? (
      <div className={card} role="alert">
        <p className="mb-3 text-sm">{errorText(error)}</p>
        <Button variant="outline" onClick={() => void load()}>{t.raceDirector.retry}</Button>
      </div>
    ) : <p className="text-sm text-muted-foreground">{t.raceDirector.loading}</p>;

  const gb = (bytes: number) => number(bytes / 1e9, { maximumFractionDigits: 1 });
  const change = (video: LibraryVideo) => setLibrary((was) => was && { ...was, videos: was.videos.map((v) => (v.id === video.id ? video : v)) });
  return (
    <section aria-labelledby="videos-title" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="max-w-3xl">
          <h2 id="videos-title" className="text-xl font-bold">{text.title}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{text.intro}</p>
        </div>
        <div className="w-full max-w-64 text-xs text-muted-foreground">
          <p id="videos-space" className="mb-1 font-semibold tabular-nums text-foreground">{fmt(text.space, { used: gb(library.usedBytes), quota: gb(library.quotaBytes) })}</p>
          <div role="meter" aria-labelledby="videos-space" aria-valuemin={0} aria-valuemax={library.quotaBytes} aria-valuenow={Math.min(library.usedBytes, library.quotaBytes)} className="h-1.5 overflow-hidden rounded-full bg-secondary">
            <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, (library.usedBytes / library.quotaBytes) * 100)}%` }} />
          </div>
          <p className="mt-1">{fmt(text.limit, { n: number(library.maxBytes / 1e6) })} {library.keepDays !== null && fmt(text.keepDays, { n: number(library.keepDays) })}</p>
        </div>
      </div>
      {!library.available && <p className={`${card} text-sm`}>{text.off}</p>}
      {library.videos.length === 0 ? (
        <div className={card}><p className="font-semibold">{text.empty}</p><p className="mt-1 text-sm text-muted-foreground">{text.emptyHelp}</p></div>
      ) : (
        <>
          <ul className="grid items-start gap-4 lg:grid-cols-2">{library.videos.map((video) => <VideoCard key={video.id} video={video} onChange={change} onDeleted={() => void load()} />)}</ul>
          <p className="max-w-3xl text-xs text-muted-foreground">{text.again}</p>
        </>
      )}
    </section>
  );
}

function VideoCard({ video, onChange, onDeleted }: { video: LibraryVideo; onChange: (video: LibraryVideo) => void; onDeleted: () => void }) {
  const { t, fmt, number } = useLanguage();
  const text = t.raceDirector.videos;
  const errorText = useErrorText();
  const ask = useConfirm();
  const [playing, setPlaying] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const url = `/api/race-director/videos/${video.id}`;

  const act = async (method: string, body?: unknown, path = '') => {
    setBusy(true);
    const { data, error } = await send<{ video: LibraryVideo }>(`${url}${path}`, method, body);
    setBusy(false);
    setError(error);
    return data;
  };
  const rename = async () => {
    const name = (await ask.prompt({ title: text.rename, message: text.namePrompt, defaultValue: video.name, tone: 'primary' }))?.trim().slice(0, NAME_LENGTH);
    if (!name || name === video.name) return;
    const data = await act('PUT', { name });
    if (data) onChange(data.video);
  };
  const remove = async () => {
    if (!(await ask.confirm({ message: fmt(text.deleteConfirm, { name: video.name }), action: 'delete' }))) return;
    if (await act('DELETE')) onDeleted();
  };
  const track = video.track && (video.trackConfig ? `${video.track} (${video.trackConfig})` : video.track);
  return (
    <li className={card} aria-label={video.name}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="break-words font-semibold">{video.name}</h3>
          <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
            {[clock(video.seconds), `${number(video.width, { useGrouping: false })} × ${number(video.height, { useGrouping: false })}`, `${number(video.bytes / 1e6, { maximumFractionDigits: 0 })} MB`].join(' · ')}
            {video.target !== 'none' && ` · ${fmt(text.madeFor, { target: TARGET_NAMES[video.target] })}`}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">{track && `${track} · `}{video.car && `${video.car} · `}{text.uploaded} <LocalTime iso={video.uploadedAt} format="dateTime" /></p>
        </div>
        {video.share && <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-primary/15 px-2 py-0.5 text-xs font-semibold text-primary"><Link2 className="size-3" aria-hidden />{text.shared}</span>}
      </div>
      {playing && <div className="mt-3"><VideoPlayer src={`${url}/file`} label={video.name} error={text.playError} width={video.width} height={video.height} autoPlay /></div>}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant={playing ? 'outline' : 'default'} aria-label={playing ? undefined : fmt(text.play, { name: video.name })} onClick={() => setPlaying(!playing)}>{playing ? <><X aria-hidden />{text.close}</> : <Play aria-hidden />}</Button>
        <a href={`${url}/file?download`} className={buttonVariants({ variant: 'outline', size: 'sm' })}><Download aria-hidden />{text.download}</a>
        <Button size="sm" variant="outline" aria-expanded={sharing} onClick={() => setSharing(!sharing)}><Link2 aria-hidden />{text.share}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void rename()}><Pencil aria-hidden />{text.rename}</Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void remove()}><Trash2 aria-hidden />{text.delete}</Button>
        {video.raceId && <Link href={`/race-director/${video.raceId}`} className={buttonVariants({ variant: 'ghost', size: 'sm' })}>{text.race}</Link>}
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-bad-text">{errorText(error)}</p>}
      {sharing && <SharePanel key={video.share?.token ?? 'none'} video={video} busy={busy} act={act} onChange={onChange} />}
    </li>
  );
}

type Act = (method: string, body?: unknown, path?: string) => Promise<{ video: LibraryVideo } | null>;
function SharePanel({ video, busy, act, onChange }: { video: LibraryVideo; busy: boolean; act: Act; onChange: (video: LibraryVideo) => void }) {
  const { t, plural } = useLanguage();
  const text = t.raceDirector.videos;
  const ask = useConfirm();
  const { share } = video;
  const [days, setDays] = useState<number | null>(() => (!share ? 7 : !share.expiresAt ? null : Date.parse(share.expiresAt) - Date.now() > 7 * 86400_000 ? 30 : 7));
  const [download, setDownload] = useState(share?.download ?? false);
  const [copied, setCopied] = useState(false);
  const link = share && `${window.location.origin}/watch/${share.token}`;

  const save = async (fresh = false) => {
    if (fresh && !(await ask.confirm({ message: text.freshConfirm, tone: 'primary' }))) return;
    const data = await act('PUT', { days, download, fresh }, '/share');
    if (data) onChange(data.video);
  };
  const stop = async () => {
    const data = await act('DELETE', undefined, '/share');
    if (data) onChange(data.video);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link!);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The link is there to select by hand
    }
  };
  return (
    <div className="mt-3 space-y-3 rounded-lg border border-border bg-secondary/40 p-3 text-sm">
      <p className="text-xs text-muted-foreground">{text.shareIntro}</p>
      {link && (
        <div>
          <div className="flex gap-2">
            <input readOnly aria-label={text.link} value={link} className={field} onFocus={(e) => e.currentTarget.select()} data-no-track />
            <Button size="sm" variant="outline" className="h-auto" onClick={() => void copy()}>{copied ? <Check aria-hidden /> : <Copy aria-hidden />}{copied ? text.copied : text.copy}</Button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{share.expiresAt ? <>{text.expires} <LocalTime iso={share.expiresAt} format="dateTime" /></> : text.noEnd} · {plural(share.opened, text.opened)}</p>
        </div>
      )}
      <fieldset className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <legend className="mb-1 font-semibold">{text.lasts}</legend>
        {SHARE_DAYS.map((value) => (
          <label key={String(value)} className="flex items-center gap-2"><input type="radio" name={`days-${video.id}`} className="accent-[var(--primary)]" checked={days === value} onChange={() => setDays(value)} />{value === 7 ? text.days7 : value === 30 ? text.days30 : text.always}</label>
        ))}
      </fieldset>
      <label className="flex items-center gap-2"><input type="checkbox" className="accent-[var(--primary)]" checked={download} onChange={(e) => setDownload(e.target.checked)} />{text.allowDownload}</label>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy} onClick={() => void save()}>{share ? text.change : text.makeLink}</Button>
        {share && <Button size="sm" variant="outline" disabled={busy} onClick={() => void save(true)}>{text.fresh}</Button>}
        {share && <Button size="sm" variant="outline" disabled={busy} onClick={() => void stop()}>{text.stop}</Button>}
      </div>
      {share && <p className="text-xs text-muted-foreground">{text.stopNote}</p>}
    </div>
  );
}
