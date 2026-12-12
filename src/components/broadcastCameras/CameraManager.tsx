'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { Camera, ClipboardCopy, ClipboardPaste, Crosshair, Eye, Grid2x2, Maximize2, Minimize2, Move3d, RotateCcw, Save, Square, Undo2 } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import CameraCoverageMap from '@/components/broadcastCameras/CameraCoverageMap';
import { CameraEditor, DefaultEditor } from '@/components/broadcastCameras/CameraEditors';
import type { CameraPreviewHandle } from '@/components/broadcastCameras/CameraPreview3D';
import type { QuadCamera } from '@/components/broadcastCameras/CameraQuadPreview';
import {
  CAMERA_COLORS,
  CAMERA_NUMBERS,
  cameraStart,
  configStatus,
  defaultCamera,
  fromLocalCamera,
  fromRelative,
  toLocalCamera,
  toRelative,
  type CameraNumber,
  type CameraSource,
  type ConfigStatus,
  type CustomCamera,
  type DefaultCamera,
  type LocalCamera,
  type RelativeCamera,
} from '@/lib/broadcastCameras/cameraRules';
import type { CameraDefaultsDetail, CameraTrackListItem, TrackCameraDetail } from '@/lib/broadcastCameras/cameraStore';
import { CAMERA_AREAS, heightRange, imageryTiles, outlineGeometry } from '@/lib/liveMap3d';
import { useMapSettings } from '@/lib/satelliteImagery';

// Admin > 3D Camera Manager (docs/broadcast-cameras.md): where the Live Racing 3D map's four broadcast cameras stand on
// each track, and the global defaults every track inherits. The track list on the left (only tracks Live Racing can
// show in 3D: an exact Lat/Lon outline), filtered by Track Type, name and whether their cameras are Default, Partial
// or Custom; then the selected track's cameras: the 3D preview (one camera to edit, or all four side by side), the
// settings of the selected camera, the coverage map and the actions. Every change is a draft in this page until it's
// saved (never a request per movement); leaving with unsaved drafts asks first.

const CameraPreview3D = dynamic(() => import('@/components/broadcastCameras/CameraPreview3D'), { ssr: false });
const CameraQuadPreview = dynamic(() => import('@/components/broadcastCameras/CameraQuadPreview'), { ssr: false });

type Drafts = (CustomCamera | null)[];
const EMPTY: Drafts = [null, null, null, null];
const sameCamera = (a: CustomCamera | null, b: CustomCamera | null) =>
  a === b || (!!a && !!b && (Object.keys(a) as (keyof CustomCamera)[]).every((k) => Math.abs(a[k] - b[k]) < 1e-9));
const NO_TYPE = '';

async function send<T>(url: string, init?: RequestInit): Promise<{ ok: true; data: T } | { ok: false; status: number; code: string; problems?: { camera: number; problems: string[] }[] }> {
  try {
    const response = await fetch(url, { ...init, headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) } });
    const data = await response.json().catch(() => ({}));
    if (response.ok) return { ok: true, data: data as T };
    return { ok: false, status: response.status, code: typeof data.code === 'string' ? data.code : 'failed', problems: data.problems };
  } catch {
    return { ok: false, status: 0, code: 'failed' };
  }
}

export default function CameraManager() {
  const { t: dictionary, fmt, locale } = useLanguage();
  const t = dictionary.broadcastCameras;

  // The track list and the global defaults
  const [list, setList] = useState<{ tracks: CameraTrackListItem[]; defaults: CameraDefaultsDetail } | null>(null);
  const [listFailed, setListFailed] = useState(false);
  const loadList = useCallback(async () => {
    setListFailed(false);
    const result = await send<{ tracks: CameraTrackListItem[]; defaults: CameraDefaultsDetail }>('/api/admin/broadcast-cameras');
    if (result.ok) setList(result.data);
    else setListFailed(true);
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading from the server
    void loadList();
  }, [loadList]);

  // Filters
  const [search, setSearch] = useState('');
  const [hiddenTypes, setHiddenTypes] = useState<Set<string>>(() => new Set());
  const [configFilter, setConfigFilter] = useState<'all' | ConfigStatus>('all');
  const [descending, setDescending] = useState(false);
  const types = useMemo(() => [...new Set((list?.tracks ?? []).map((tr) => tr.category ?? NO_TYPE))].sort((a, b) => a.localeCompare(b)), [list]);
  const shownTracks = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const tracks = (list?.tracks ?? []).filter(
      (tr) =>
        !hiddenTypes.has(tr.category ?? NO_TYPE) &&
        (!needle || tr.name.toLowerCase().includes(needle) || tr.trackKey.toLowerCase().includes(needle)) &&
        (configFilter === 'all' || configStatus(tr.customCameras.length) === configFilter)
    );
    tracks.sort((a, b) => a.name.localeCompare(b.name, locale) * (descending ? -1 : 1));
    return tracks;
  }, [list, search, hiddenTypes, configFilter, descending, locale]);

  // The selected track and its cameras: saved (detail) and being edited (drafts; null where the camera inherits)
  const [detail, setDetail] = useState<TrackCameraDetail | null>(null);
  const [drafts, setDrafts] = useState<Drafts>(EMPTY);
  const [loadingTrack, setLoadingTrack] = useState(false);
  const [selected, setSelected] = useState<CameraNumber>(1);
  const [tab, setTab] = useState<'track' | 'defaults'>('track');
  const [mode, setMode] = useState<'inspect' | 'edit'>('edit');
  const [layout, setLayout] = useState<'single' | 'quad'>('single');
  const [previewDefault, setPreviewDefault] = useState(false);
  const [hillChoice, setHillChoice] = useState(1);
  const [imagery, setImagery] = useState(60);
  const [clipboard, setClipboard] = useState<{ relative: RelativeCamera; track: string; number: CameraNumber } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string; reload?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copySource, setCopySource] = useState('');
  const [previewFailed, setPreviewFailed] = useState(false);
  const [defaultsDraft, setDefaultsDraft] = useState<DefaultCamera[] | null>(null);
  const previewRef = useRef<CameraPreviewHandle>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [fullScreen, setFullScreen] = useState(false);

  const savedDefaults = list?.defaults.defaults ?? null;
  const dirtyCameras = detail ? CAMERA_NUMBERS.filter((n) => !sameCamera(drafts[n - 1], detail.custom[n - 1])) : [];
  const defaultsDirty = !!defaultsDraft && !!savedDefaults && defaultsDraft.some((d, i) => JSON.stringify(d) !== JSON.stringify(savedDefaults[i]));
  const anyDirty = dirtyCameras.length > 0 || defaultsDirty;

  // Leaving with unsaved drafts asks first
  useEffect(() => {
    if (!anyDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [anyDirty]);

  useEffect(() => {
    const changed = () => setFullScreen(document.fullscreenElement === stageRef.current && stageRef.current !== null);
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  const openTrack = async (trackId: number) => {
    if (detail?.track.id === trackId) return;
    if (dirtyCameras.length > 0 && !window.confirm(t.confirmLeave)) return;
    setLoadingTrack(true);
    setMessage(null);
    const result = await send<TrackCameraDetail>(`/api/admin/broadcast-cameras/${trackId}`);
    setLoadingTrack(false);
    if (!result.ok) {
      setMessage({ ok: false, text: result.code === 'noTrack' ? t.errors.noTrack : t.loadFailed });
      return;
    }
    setDetail(result.data);
    setDrafts(result.data.custom);
    setPreviewDefault(false);
    setPreviewFailed(false);
  };

  const geometry = useMemo(() => (detail ? outlineGeometry(detail.track.outline, detail.track.alts) : null), [detail]);
  const settings = useMapSettings();
  const tiles = useMemo(() => (detail && settings?.available ? imageryTiles(detail.track.outline) : []), [detail, settings]);
  const hilly = !!geometry && geometry.heights !== null && heightRange(geometry) > 0.5;
  const hs = hilly ? hillChoice : 0;

  // Each camera as it'd be on air with the drafts: its own, else the default (the draft defaults on the defaults tab)
  const defaultsInView = tab === 'defaults' ? defaultsDraft ?? savedDefaults : savedDefaults;
  const sourceOf = (n: CameraNumber): CameraSource => (tab === 'track' && drafts[n - 1] ? 'custom' : list?.defaults.saved || defaultsDirty ? 'default' : 'builtIn');
  const cameras = useMemo(() => {
    if (!geometry || !defaultsInView) return null;
    return CAMERA_NUMBERS.map((n) => {
      const draft = tab === 'track' && !(previewDefault && n === selected) ? drafts[n - 1] : null;
      const camera: LocalCamera = draft ? toLocalCamera(geometry, draft) : defaultCamera(geometry, n, defaultsInView[n - 1], undefined, hs);
      return { number: n, camera };
    });
  }, [geometry, defaultsInView, tab, previewDefault, selected, drafts, hs]);
  const current = cameras?.find((c) => c.number === selected)?.camera ?? null;

  const setCameraStart = () => {
    if (!geometry || !detail || (dirtyCameras.length && !window.confirm(fmt(t.confirmDiscard, { track: detail.track.name })))) return;
    setPreviewDefault(false);
    setMode('edit');
    setMessage(null);
    setDrafts(CAMERA_NUMBERS.map((number) => cameraStart(geometry, number, hs)));
  };

  const editCamera = (camera: LocalCamera) => {
    if (!geometry || tab !== 'track') return;
    setPreviewDefault(false);
    setMessage(null);
    setDrafts((d) => d.map((c, i) => (i === selected - 1 ? fromLocalCamera(geometry, camera) : c)));
  };

  // Saving and resetting
  const failure = (result: { status: number; code: string; problems?: { camera: number; problems: string[] }[] }) => {
    if (result.code === 'conflict') return { ok: false, text: t.errors.conflict, reload: true };
    if (result.code === 'noTrack' || result.code === 'notEligible') return { ok: false, text: t.errors.noTrack };
    const far = result.problems?.find((p) => p.problems.includes('tooFar'));
    if (far) return { ok: false, text: fmt(t.errors.tooFar, { n: far.camera }) };
    return { ok: false, text: result.code === 'invalid' ? t.errors.invalid : t.errors.failed };
  };
  const afterChange = (next: TrackCameraDetail, changed: CameraNumber[], text: string) => {
    setDetail(next);
    // The cameras changed take what was saved; the others keep their drafts
    setDrafts((d) => d.map((c, i) => (changed.includes((i + 1) as CameraNumber) ? next.custom[i] : c)));
    setList((l) =>
      l && {
        ...l,
        tracks: l.tracks.map((tr) =>
          tr.trackId === next.track.id ? { ...tr, customCameras: CAMERA_NUMBERS.filter((n) => next.custom[n - 1] !== null) } : tr
        ),
      }
    );
    setMessage({ ok: true, text });
  };
  const save = async (numbers: CameraNumber[]) => {
    if (!detail) return;
    const cameras = numbers.flatMap((n) => (drafts[n - 1] ? [{ number: n, camera: drafts[n - 1] }] : []));
    if (cameras.length === 0) return;
    setBusy(true);
    const result = await send<TrackCameraDetail>(`/api/admin/broadcast-cameras/${detail.track.id}`, {
      method: 'PUT',
      body: JSON.stringify({ action: 'save', expectedRevision: detail.revision, cameras }),
    });
    setBusy(false);
    if (result.ok) afterChange(result.data, cameras.map((c) => c.number), t.saved);
    else setMessage(failure(result));
  };
  const reset = async (numbers: CameraNumber[], confirmText: string) => {
    if (!detail || !window.confirm(confirmText)) return;
    const onServer = numbers.filter((n) => detail.custom[n - 1] !== null);
    if (onServer.length === 0) {
      // Only drafts: nothing saved to take away
      setDrafts((d) => d.map((c, i) => (numbers.includes((i + 1) as CameraNumber) ? null : c)));
      return;
    }
    setBusy(true);
    const result = await send<TrackCameraDetail>(`/api/admin/broadcast-cameras/${detail.track.id}`, {
      method: 'PUT',
      body: JSON.stringify({ action: 'reset', expectedRevision: detail.revision, cameras: onServer }),
    });
    setBusy(false);
    if (result.ok) afterChange(result.data, numbers, t.resetDone);
    else setMessage(failure(result));
  };
  const reload = async () => {
    const id = detail?.track.id;
    setMessage(null);
    await loadList();
    if (!id) return;
    const result = await send<TrackCameraDetail>(`/api/admin/broadcast-cameras/${id}`);
    if (result.ok) {
      setDetail(result.data);
      setDrafts(result.data.custom);
    }
  };

  // Copying: relative to each camera's quarter (cameraRules.ts' toRelative and fromRelative)
  const copy = () => {
    if (!geometry || !detail || !current) return;
    setClipboard({ relative: toRelative(geometry, selected, fromLocalCamera(geometry, current)), track: detail.track.name, number: selected });
  };
  const paste = () => {
    if (!geometry || !clipboard) return;
    setPreviewDefault(false);
    setDrafts((d) => d.map((c, i) => (i === selected - 1 ? fromRelative(geometry, selected, clipboard.relative) : c)));
  };
  const copyFromTrack = async () => {
    if (!geometry || !detail || !copySource) return;
    const source = list?.tracks.find((tr) => String(tr.trackId) === copySource);
    if (!source) return;
    const result = await send<TrackCameraDetail>(`/api/admin/broadcast-cameras/${source.trackId}`);
    if (!result.ok) {
      setMessage({ ok: false, text: t.loadFailed });
      return;
    }
    const sourceGeometry = outlineGeometry(result.data.track.outline, result.data.track.alts);
    const theirs = result.data.custom;
    const count = theirs.filter(Boolean).length;
    if (!sourceGeometry || count === 0) {
      setMessage({ ok: false, text: fmt(t.copyFromNone, { track: source.name }) });
      return;
    }
    if (!window.confirm(fmt(t.confirmCopyFrom, { track: source.name }))) return;
    setDrafts((d) => d.map((c, i) => (theirs[i] ? fromRelative(geometry, (i + 1) as CameraNumber, toRelative(sourceGeometry, (i + 1) as CameraNumber, theirs[i]!)) : c)));
    setMessage({ ok: true, text: fmt(t.copyFromDone, { n: count, track: source.name }) });
  };
  const capture = () => {
    const camera = previewRef.current?.captureView();
    if (camera) editCamera(camera);
  };
  const toggleFullScreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stageRef.current?.requestFullscreen?.();
  };

  // The global defaults
  const openDefaults = () => {
    setTab('defaults');
    setMode('inspect');
    if (!defaultsDraft && savedDefaults) setDefaultsDraft(savedDefaults.map((d) => ({ ...d })));
  };
  const saveDefaults = async (action: 'save' | 'reset') => {
    if (!list || (action === 'save' && !defaultsDraft)) return;
    if (action === 'reset' && !window.confirm(t.confirmResetDefaults)) return;
    setBusy(true);
    const result = await send<CameraDefaultsDetail>('/api/admin/broadcast-cameras/defaults', {
      method: 'PUT',
      body: JSON.stringify({ action, expectedRevision: list.defaults.revision, defaults: action === 'save' ? defaultsDraft : undefined }),
    });
    setBusy(false);
    if (result.ok) {
      setList({ ...list, defaults: result.data });
      setDefaultsDraft(result.data.defaults.map((d) => ({ ...d })));
      setMessage({ ok: true, text: action === 'save' ? t.saved : t.resetDone });
    } else setMessage(failure(result));
  };

  if (listFailed) {
    return (
      <div className="mt-6 rounded-xl border border-border bg-card p-6 text-sm">
        <p className="text-red-300">{t.loadFailed}</p>
        <button type="button" onClick={() => void loadList()} className="mt-3 rounded-lg bg-primary px-4 py-2 font-semibold text-white">
          {t.retry}
        </button>
      </div>
    );
  }
  if (!list) return <p className="mt-6 text-muted-foreground">{t.loading}</p>;

  const pill = 'rounded-md px-2.5 py-1 text-xs font-semibold transition-colors';
  const pillOn = 'bg-primary text-white';
  const pillOff = 'text-muted-foreground hover:text-foreground';
  const action =
    'inline-flex items-center gap-1.5 rounded-lg border border-border bg-secondary px-3 py-1.5 text-xs font-semibold text-foreground hover:border-primary disabled:cursor-not-allowed disabled:opacity-40';
  const statusClass: Record<ConfigStatus, string> = {
    default: 'bg-slate-500/20 text-slate-300',
    partial: 'bg-amber-500/20 text-amber-300',
    custom: 'bg-emerald-500/20 text-emerald-300',
  };
  const totalCameras = list.tracks.length * CAMERA_NUMBERS.length;
  const inheritedCameras = totalCameras - list.tracks.reduce((sum, tr) => sum + tr.customCameras.length, 0);
  const meta = detail?.meta[selected - 1];
  const selectedDraft = drafts[selected - 1];

  return (
    <div className="mt-6 grid gap-4 xl:grid-cols-[18rem_minmax(0,1fr)]" data-testid="camera-manager">
      {/* Tracks */}
      <aside className="space-y-3 rounded-xl border border-border bg-card p-3 xl:max-h-[calc(100vh-8rem)] xl:overflow-y-auto">
        <div className="flex items-center justify-between">
          <h2 className="font-display text-sm font-bold uppercase tracking-wide text-foreground">{t.tracks}</h2>
          <span className="text-[11px] text-muted-foreground" data-testid="camera-track-count">
            {fmt(t.trackCount, { shown: shownTracks.length, total: list.tracks.length })}
          </span>
        </div>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t.search}
          aria-label={t.search}
          className="w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground focus:border-primary focus:outline-none"
          data-testid="camera-track-search"
          data-no-track
        />
        <fieldset className="space-y-1">
          <legend className="flex w-full items-center justify-between font-mono text-[10px] font-semibold uppercase tracking-widest text-muted-foreground">
            {t.trackTypes}
            <span className="flex gap-2 normal-case tracking-normal">
              <button type="button" className="hover:text-primary" onClick={() => setHiddenTypes(new Set())}>
                {t.selectAll}
              </button>
              <button type="button" className="hover:text-primary" onClick={() => setHiddenTypes(new Set(types))}>
                {t.clearAll}
              </button>
            </span>
          </legend>
          {types.map((type) => (
            <label key={type || 'none'} className="flex items-center gap-2 text-xs text-foreground">
              <input
                type="checkbox"
                className="accent-primary"
                checked={!hiddenTypes.has(type)}
                onChange={() =>
                  setHiddenTypes((s) => {
                    const next = new Set(s);
                    if (next.has(type)) next.delete(type);
                    else next.add(type);
                    return next;
                  })
                }
                data-testid={`camera-type-${type || 'none'}`}
              />
              {type || t.noType}
            </label>
          ))}
        </fieldset>
        <div className="flex items-center gap-2">
          <select
            value={configFilter}
            onChange={(e) => setConfigFilter(e.target.value as 'all' | ConfigStatus)}
            aria-label={t.configFilter}
            className="flex-1 rounded-lg border border-border bg-background px-2 py-1 text-xs text-foreground"
            data-testid="camera-config-filter"
          >
            <option value="all">
              {t.configFilter}: {t.configAll}
            </option>
            {(['default', 'partial', 'custom'] as ConfigStatus[]).map((s) => (
              <option key={s} value={s}>
                {t.configFilter}: {t.status[s]}
              </option>
            ))}
          </select>
          <button type="button" className={`${pill} border border-border ${pillOff}`} onClick={() => setDescending(!descending)}>
            {descending ? t.sortDescending : t.sortAscending}
          </button>
        </div>
        <ul className="space-y-1" data-testid="camera-track-list">
          {shownTracks.length === 0 && <li className="text-xs text-muted-foreground">{t.noTracks}</li>}
          {shownTracks.map((tr) => {
            const status = configStatus(tr.customCameras.length);
            const active = detail?.track.id === tr.trackId;
            return (
              <li key={tr.trackId}>
                <button
                  type="button"
                  onClick={() => void openTrack(tr.trackId)}
                  aria-current={active ? 'true' : undefined}
                  className={`w-full rounded-lg border px-2.5 py-2 text-left transition-colors ${active ? 'border-primary bg-primary/10' : 'border-transparent hover:border-border hover:bg-secondary'}`}
                  data-testid="camera-track-item"
                >
                  <span className="block truncate text-sm font-medium text-foreground">{tr.name}</span>
                  <span className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground">
                    <span className={`rounded px-1.5 py-0.5 font-semibold ${statusClass[status]}`}>{t.status[status]}</span>
                    <span>{fmt(t.customCount, { n: tr.customCameras.length })}</span>
                    <span className="truncate">{tr.category ?? t.noType}</span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      {/* The workstation */}
      <section className="min-w-0 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
          <div className="min-w-0">
            <h2 className="truncate font-display text-xl font-bold uppercase tracking-wide text-foreground" data-testid="camera-track-name">
              {detail?.track.name ?? t.pickTrack}
            </h2>
            {detail && <p className="text-xs text-muted-foreground">{detail.track.category ?? t.noType} · {detail.track.key}</p>}
          </div>
          <div className="flex rounded-lg border border-border p-0.5" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'track'} className={`${pill} ${tab === 'track' ? pillOn : pillOff}`} onClick={() => setTab('track')}>
              {t.tabTrack}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'defaults'} className={`${pill} ${tab === 'defaults' ? pillOn : pillOff}`} onClick={openDefaults} data-testid="camera-tab-defaults">
              {t.tabDefaults}
            </button>
          </div>
        </div>

        {message && (
          <div role="status" className={`flex items-center justify-between gap-3 rounded-lg px-3 py-2 text-sm ${message.ok ? 'bg-emerald-500/15 text-emerald-200' : 'bg-red-500/15 text-red-200'}`} data-testid="camera-message">
            <span>{message.text}</span>
            {message.reload && (
              <button type="button" className="rounded bg-white/10 px-2 py-1 text-xs font-semibold" onClick={() => void reload()}>
                {t.reload}
              </button>
            )}
          </div>
        )}

        {tab === 'defaults' && (
          <div className="rounded-xl border border-border bg-card p-4 text-sm">
            <p className="text-muted-foreground">{t.defaultsIntro}</p>
            <p className="mt-2 text-xs text-foreground">
              {list.defaults.saved
                ? fmt(t.defaultsSaved, { when: list.defaults.updatedAt ? new Date(list.defaults.updatedAt).toLocaleString(locale) : '', who: list.defaults.updatedBy ?? t.someone })
                : t.defaultsBuiltIn}
              {' · '}
              {fmt(t.defaultsInheritedBy, { n: inheritedCameras, total: totalCameras })}
            </p>
            {!detail && <p className="mt-2 text-xs text-amber-300">{t.defaultsNeedTrack}</p>}
            {detail && <p className="mt-2 text-xs text-muted-foreground">{fmt(t.defaultsPreviewOn, { track: detail.track.name })}</p>}
          </div>
        )}

        {!detail && tab === 'track' && <p className="rounded-xl border border-dashed border-border p-10 text-center text-muted-foreground">{loadingTrack ? t.loading : t.pickTrack}</p>}

        {/* Camera tabs */}
        {(detail || tab === 'defaults') && (
          <div className="flex flex-wrap gap-2" role="tablist" aria-label={t.title}>
            {CAMERA_NUMBERS.map((n) => {
              const source = sourceOf(n);
              const isDirty = tab === 'track' ? dirtyCameras.includes(n) : false;
              return (
                <button
                  key={n}
                  type="button"
                  role="tab"
                  aria-selected={selected === n}
                  onClick={() => {
                    setSelected(n);
                    setPreviewDefault(false);
                  }}
                  title={fmt(t.cameraArea, { n, from: ((n - 1) * 100) / CAMERA_AREAS, to: (n * 100) / CAMERA_AREAS })}
                  className={`flex min-w-[9rem] flex-1 items-center gap-2 rounded-lg border px-3 py-2 text-left transition-colors ${selected === n ? 'bg-secondary' : 'border-border hover:bg-secondary/60'}`}
                  style={selected === n ? { borderColor: CAMERA_COLORS[n] } : undefined}
                  data-testid={`camera-tab-${n}`}
                >
                  <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: CAMERA_COLORS[n] }} />
                  <span className="min-w-0">
                    <span className="block text-sm font-bold text-foreground">{fmt(t.camera, { n })}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {tab === 'defaults' ? fmt(t.cameraArea, { n, from: ((n - 1) * 100) / CAMERA_AREAS, to: (n * 100) / CAMERA_AREAS }) : t.source[source]}
                      {isDirty && <span className="ml-1 text-amber-300">· {t.unsaved}</span>}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}

        {detail && geometry && cameras && (
          <div className="grid gap-4 2xl:grid-cols-[minmax(0,1fr)_23rem]">
            <div className="min-w-0 space-y-4">
              {/* Preview */}
              <div ref={stageRef} className={`relative overflow-hidden rounded-xl border border-border bg-slate-800 ${fullScreen ? 'h-screen w-screen' : 'aspect-[4/3] w-full'}`}>
                {previewFailed ? (
                  <p className="p-4 text-sm text-white">{t.previewFailed}</p>
                ) : layout === 'quad' ? (
                  <CameraQuadPreview
                    geometry={geometry}
                    tiles={tiles}
                    imageryOpacity={imagery / 100}
                    areas={detail.track.areas}
                    heightScale={hs}
                    cameras={cameras.map<QuadCamera>((c) => ({ ...c, source: sourceOf(c.number), dirty: tab === 'track' && dirtyCameras.includes(c.number) }))}
                    selected={selected}
                    onSelect={(n) => {
                      setSelected(n);
                      setLayout('single');
                      if (tab === 'track') setMode('edit');
                    }}
                    onError={() => setPreviewFailed(true)}
                  />
                ) : (
                  <CameraPreview3D
                    handle={previewRef}
                    geometry={geometry}
                    tiles={tiles}
                    imageryOpacity={imagery / 100}
                    areas={detail.track.areas}
                    heightScale={hs}
                    markers={cameras}
                    selected={selected}
                    mode={tab === 'track' && !previewDefault ? mode : previewDefault ? 'edit' : 'inspect'}
                    onEdit={editCamera}
                    onSelect={setSelected}
                    onError={() => setPreviewFailed(true)}
                  />
                )}
                {/* Toolbar */}
                <div className="absolute left-2 top-2 flex flex-wrap items-center gap-1 rounded-lg border border-border bg-card/90 p-1 shadow">
                  <button type="button" className={`${pill} ${layout === 'single' ? pillOn : pillOff} inline-flex items-center gap-1`} onClick={() => setLayout('single')} aria-pressed={layout === 'single'}>
                    <Square className="h-3 w-3" /> {t.layoutSingle}
                  </button>
                  <button type="button" className={`${pill} ${layout === 'quad' ? pillOn : pillOff} inline-flex items-center gap-1`} onClick={() => setLayout('quad')} aria-pressed={layout === 'quad'} data-testid="camera-layout-quad">
                    <Grid2x2 className="h-3 w-3" /> {t.layoutQuad}
                  </button>
                  {layout === 'single' && tab === 'track' && (
                    <>
                      <span className="mx-1 h-4 w-px bg-border" />
                      <button type="button" title={t.modeInspectHelp} className={`${pill} ${mode === 'inspect' && !previewDefault ? pillOn : pillOff} inline-flex items-center gap-1`} onClick={() => { setMode('inspect'); setPreviewDefault(false); }} aria-pressed={mode === 'inspect'} data-testid="camera-mode-inspect">
                        <Eye className="h-3 w-3" /> {t.modeInspect}
                      </button>
                      <button type="button" title={t.modeEditHelp} className={`${pill} ${mode === 'edit' && !previewDefault ? pillOn : pillOff} inline-flex items-center gap-1`} onClick={() => { setMode('edit'); setPreviewDefault(false); }} aria-pressed={mode === 'edit'} data-testid="camera-mode-edit">
                        <Move3d className="h-3 w-3" /> {t.modeEdit}
                      </button>
                    </>
                  )}
                </div>
                <div className="absolute right-2 top-2 flex items-center gap-1 rounded-lg border border-border bg-card/90 p-1 shadow">
                  <button type="button" className={`${pill} ${pillOff}`} onClick={toggleFullScreen} title={fullScreen ? t.exitFullScreen : t.fullScreen} aria-label={fullScreen ? t.exitFullScreen : t.fullScreen}>
                    {fullScreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
                  </button>
                </div>
                {previewDefault && (
                  <p className="absolute bottom-2 left-2 rounded bg-black/70 px-2 py-1 text-xs text-white">{fmt(t.previewingDefault, { n: selected })}</p>
                )}
                {layout === 'single' && mode === 'edit' && tab === 'track' && !previewDefault && (
                  <p className="pointer-events-none absolute bottom-2 left-2 max-w-[70%] rounded bg-black/60 px-2 py-1 text-[11px] text-white/90">{t.modeEditHelp}</p>
                )}
              </div>

              {/* View settings */}
              <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
                {hilly && (
                  <label className="flex items-center gap-2">
                    {t.hills}
                    <select value={hillChoice} onChange={(e) => setHillChoice(Number(e.target.value))} className="rounded border border-border bg-background px-1 py-0.5 text-foreground">
                      {[0, 1, 2].map((n) => (
                        <option key={n} value={n}>
                          {n === 0 ? t.hillsFlat : fmt(t.hillsTimes, { n })}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {tiles.length > 0 && (
                  <label className="flex items-center gap-2">
                    {t.imagery}
                    <input type="range" min={0} max={100} value={imagery} onChange={(e) => setImagery(Number(e.target.value))} className="accent-primary" data-no-track />
                    <span className="w-8 tabular-nums">{imagery}%</span>
                  </label>
                )}
              </div>

              <CameraCoverageMap geometry={geometry} cameras={cameras} selected={selected} heightScale={hs} onSelect={setSelected} />
            </div>

            {/* Settings and actions */}
            <div className="space-y-3">
              <div className="rounded-xl border bg-card p-3" style={{ borderColor: CAMERA_COLORS[selected] }}>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h3 className="font-display text-sm font-bold uppercase tracking-wide text-foreground">
                    {fmt(t.camera, { n: selected })} · {tab === 'defaults' ? t.tabDefaults : t.source[sourceOf(selected)]}
                  </h3>
                </div>
                {tab === 'track' && meta && (
                  <p className="mb-2 text-[11px] text-muted-foreground">{fmt(t.lastChanged, { when: new Date(meta.updatedAt).toLocaleString(locale), who: meta.updatedBy ?? t.someone })}</p>
                )}
                {tab === 'track' && !selectedDraft && <p className="mb-2 text-[11px] text-amber-200">{fmt(t.inherits, { n: selected })}</p>}
                {tab === 'track' && current && (
                  <CameraEditor geometry={geometry} number={selected} camera={current} heightScale={hs} disabled={busy} onChange={editCamera} />
                )}
                {tab === 'defaults' && defaultsDraft && (
                  <DefaultEditor
                    geometry={geometry}
                    number={selected}
                    value={defaultsDraft[selected - 1]}
                    heightScale={hs}
                    onChange={(value) => setDefaultsDraft(defaultsDraft.map((d, i) => (i === selected - 1 ? value : d)))}
                  />
                )}
              </div>

              {tab === 'track' ? (
                <div className="space-y-2 rounded-xl border border-border bg-card p-3">
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={`${action} border-primary bg-primary text-white`} disabled={busy || !selectedDraft || !dirtyCameras.includes(selected)} onClick={() => void save([selected])} data-testid="camera-save-selected">
                      <Save className="h-3.5 w-3.5" /> {fmt(t.saveSelected, { n: selected })}
                    </button>
                    <button type="button" className={action} disabled={busy || !dirtyCameras.some((n) => drafts[n - 1])} onClick={() => void save([...CAMERA_NUMBERS])} data-testid="camera-save-all">
                      <Save className="h-3.5 w-3.5" /> {t.saveAll}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={action} disabled={busy || (!selectedDraft && !detail.custom[selected - 1])} onClick={() => void reset([selected], fmt(t.confirmReset, { n: selected, track: detail.track.name }))} data-testid="camera-reset-selected">
                      <RotateCcw className="h-3.5 w-3.5" /> {fmt(t.resetSelected, { n: selected })}
                    </button>
                    <button type="button" className={action} disabled={busy || (drafts.every((d) => !d) && detail.custom.every((c) => !c))} onClick={() => void reset([...CAMERA_NUMBERS], fmt(t.confirmResetAll, { track: detail.track.name }))} data-testid="camera-reset-all">
                      <RotateCcw className="h-3.5 w-3.5" /> {t.resetAll}
                    </button>
                    <button type="button" className={action} disabled={busy || dirtyCameras.length === 0} onClick={() => window.confirm(fmt(t.confirmDiscard, { track: detail.track.name })) && setDrafts(detail.custom)} data-testid="camera-discard">
                      <Undo2 className="h-3.5 w-3.5" /> {t.discard}
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={action} onClick={copy} disabled={!current} data-testid="camera-copy">
                      <ClipboardCopy className="h-3.5 w-3.5" /> {t.copy}
                    </button>
                    <button type="button" className={action} onClick={paste} disabled={!clipboard} title={clipboard ? fmt(t.copiedFrom, { n: clipboard.number, track: clipboard.track }) : undefined} data-testid="camera-paste">
                      <ClipboardPaste className="h-3.5 w-3.5" /> {t.paste}
                    </button>
                    <button type="button" className={action} onClick={capture} disabled={layout !== 'single' || mode !== 'inspect' || previewDefault} title={t.captureHelp} data-testid="camera-capture">
                      <Camera className="h-3.5 w-3.5" /> {t.capture}
                    </button>
                    <button type="button" className={`${action} ${previewDefault ? 'border-primary text-primary' : ''}`} aria-pressed={previewDefault} onClick={() => setPreviewDefault(!previewDefault)} title={t.previewDefaultHelp} data-testid="camera-preview-default">
                      <Crosshair className="h-3.5 w-3.5" /> {t.previewDefault}
                    </button>
                    <button type="button" className={action} disabled={busy} onClick={setCameraStart} data-testid="camera-set-start">
                      <Move3d className="h-3.5 w-3.5" /> {t.setCameraStart}
                    </button>
                  </div>
                  {clipboard && <p className="text-[11px] text-muted-foreground">{fmt(t.copiedFrom, { n: clipboard.number, track: clipboard.track })}</p>}
                  <div className="flex items-center gap-2 border-t border-border pt-2">
                    <select value={copySource} onChange={(e) => setCopySource(e.target.value)} aria-label={t.copyFromTrack} className="min-w-0 flex-1 rounded border border-border bg-background px-2 py-1 text-xs text-foreground">
                      <option value="">{t.copyFromTrack}</option>
                      {list.tracks
                        .filter((tr) => tr.trackId !== detail.track.id && tr.customCameras.length > 0)
                        .map((tr) => (
                          <option key={tr.trackId} value={tr.trackId}>
                            {tr.name} ({tr.customCameras.length}/4)
                          </option>
                        ))}
                    </select>
                    <button type="button" className={action} disabled={!copySource} onClick={() => void copyFromTrack()}>
                      {t.copyFromApply}
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2 rounded-xl border border-border bg-card p-3">
                  <button type="button" className={`${action} border-primary bg-primary text-white`} disabled={busy || !defaultsDirty} onClick={() => void saveDefaults('save')} data-testid="camera-save-defaults">
                    <Save className="h-3.5 w-3.5" /> {t.saveDefaults}
                  </button>
                  <button type="button" className={action} disabled={busy || !list.defaults.saved} onClick={() => void saveDefaults('reset')} data-testid="camera-reset-defaults">
                    <RotateCcw className="h-3.5 w-3.5" /> {t.resetDefaults}
                  </button>
                  <button type="button" className={action} disabled={busy || !defaultsDirty} onClick={() => setDefaultsDraft(savedDefaults?.map((d) => ({ ...d })) ?? null)}>
                    <Undo2 className="h-3.5 w-3.5" /> {t.discard}
                  </button>
                </div>
              )}
              <p className="text-[11px] leading-relaxed text-muted-foreground">{t.conventions}</p>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
