'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { FileUp, Link2, Loader2, Puzzle, Upload } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { RESOLUTION_PRESETS, requestedSampleCount, TESTED_SAMPLE_COUNT, type ResolutionPreset } from '@/lib/expertReferences/providers';
import type { PreviewResult } from '@/lib/expertReferences/store';
import type { ParsedSourceUrl } from '@/lib/expertReferences/vrsProvider';
import { conditionsFromVrsLaps, setupFromVrs, setupTypeFromVrsSetup, vrsDefaultConditions, withVrsSetupType, type VrsSetup } from '@/lib/expertReferences/vrsLaps';
import { parseCarSetupYaml } from '@/lib/setupYaml';
import { resolveCar, resolveTrack, vrsCarTrackIds, type IRacingIds } from '@/lib/expertReferences/iracingIdRules';
import type { ReferenceConditions } from '@/lib/expertReferences/conditions';
import ConditionsEditor, { conditionsFromDraft, draftFromConditions, type ConditionsDraft } from './ConditionsEditor';
import ReferenceCharts, { ReferenceLine } from './ReferenceCharts';
import { ChannelsList, ChecksList, SummaryGrid, ZonesTable } from './ReferenceDetails';
import type { Catalog } from './ExpertReferenceWorkspace';
import { api, Badge, errorText, fmtNumber, formatBytes, formatLapTime, inputClass, Panel, parseLapTime, primaryButton, secondaryButton } from './shared';

// Import Expert Lap (docs/expert-references.md). Method C, a file, is what works today: it's decoded, normalized and
// validated by the server and previewed here before anything is saved; the car and track are picked by the Admin
// (suggestions are only suggestions). Method B reads a Driving Analyzer URL for provenance and never fetches it.
// Method A, the browser extension (browser-extension/vrs-importer), opens this tab with ?vrsImport=<id> and hands the
// lap over by window.postMessage from its content script on this page; it's previewed exactly like a dropped file,
// marked as the extension's with the sample count it asked VRS for. With it comes VRS's getLaps answer for the
// lap's session, from which the lap's conditions are filled in (vrsLaps.ts), each marked with where it came from, and
// the lap key's CarTrack id: iRacing's car and track IDs (iracingIdRules.ts), from which the car and track are filled
// in when an earlier import or a collector's session has matched those IDs to Car Data and Track Data; and VRS's
// getCarSetups answer, from which the lap's setup (its file name and iRacing's CarSetup values) is kept with it.

const MAX_FILE_BYTES = 32 * 1024 * 1024;
// The messages exchanged with the extension's content script (site-bridge.js)
const FROM_EXTENSION = 'racingcoach-vrs-extension';
const TO_EXTENSION = 'racingcoach-page';
const EXTENSION_WAIT_MS = 15_000;

// How the file reached the page: chosen or dropped, or from the extension with the sample count it asked VRS for
type Source = { method: 'file' | 'browserExtension'; requestedSamples: number | null };
const FILE_SOURCE: Source = { method: 'file', requestedSamples: null };
const isVrsAddress = (value: unknown): value is string => {
  if (typeof value !== 'string') return false;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && u.hostname === 'app.vrs.racing';
  } catch {
    return false;
  }
};

type Form = {
  trackId: number | null;
  carId: number | null;
  simulator: string;
  expertDriverName: string;
  lapTime: string;
  sourceUrl: string;
  visibility: 'private' | 'admins';
  permissionNotes: string;
  redistribution: 'notAuthorized' | 'authorized' | 'unknown';
  notes: string;
};

const EMPTY_FORM: Form = {
  trackId: null,
  carId: null,
  simulator: '',
  // Defaults for every import (the owner's choice, 2026-12-14); each is still editable before Import
  expertDriverName: 'Expert 1',
  lapTime: '',
  sourceUrl: '',
  visibility: 'admins',
  permissionNotes: 'Officially Approved',
  redistribution: 'authorized',
  notes: '',
};

export default function ImportExpertLap({ catalog, onImported, onOpenReference }: { catalog: Catalog | null; onImported: (id: string) => void; onOpenReference: (id: string) => void }) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const t = dictionary.expertReferences;
  const ti = t.importer;
  const units = useUnits();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const [form, setForm] = useState<Form>(EMPTY_FORM);
  const [conditions, setConditions] = useState<ConditionsDraft>({});
  const [done, setDone] = useState<{ id: string; status: string; csvError: string | null } | null>(null);
  const [url, setUrl] = useState('');
  const [parsedUrl, setParsedUrl] = useState<ParsedSourceUrl | null>(null);
  const [preset, setPreset] = useState<ResolutionPreset>('precision');
  const input = useRef<HTMLInputElement | null>(null);
  const [source, setSource] = useState<Source>(FILE_SOURCE);
  // The extension's version when its content script answered on this page
  const [extension, setExtension] = useState<string | null>(null);
  const [receiving, setReceiving] = useState(false);
  // Whether the conditions were filled in from VRS (the extension's import), couldn't be, or weren't offered
  const [vrsConditions, setVrsConditions] = useState<'filled' | 'missing' | null>(null);
  // iRacing's car and track IDs VRS gave with the lap, and whether the car and track were filled in from them
  const [vrsIds, setVrsIds] = useState<IRacingIds | null>(null);
  const [vrsIdsMatched, setVrsIdsMatched] = useState<{ car: boolean; track: boolean } | null>(null);
  // The lap's setup from VRS, with how many values it has; null when VRS gave none (or not the extension)
  const [vrsSetup, setVrsSetup] = useState<(VrsSetup & { count: number }) | null>(null);
  const resolveIds = (ids: IRacingIds | null) => {
    if (!ids || !catalog) return null;
    const mappings = catalog.iracingIds ?? [];
    return {
      carId: resolveCar(ids.carId, mappings, catalog.cars)?.siteId ?? null,
      trackId: resolveTrack(ids.trackId, mappings, catalog.tracks)?.siteId ?? null,
    };
  };

  const runPreview = async (chosen: File, options: { datasetKey?: string | null; trackId?: number | null; source?: Source } = {}) => {
    const from = options.source ?? source;
    setBusy('preview');
    setError(null);
    setDone(null);
    const body = new FormData();
    body.append('file', chosen);
    body.append('meta', JSON.stringify({ datasetKey: options.datasetKey ?? null, trackId: options.trackId ?? null, method: from.method, requestedSamples: from.requestedSamples }));
    const result = await api<PreviewResult>('/api/admin/expert-references/preview', { method: 'POST', body });
    setBusy(null);
    if (!result.ok) {
      setPreview(null);
      setError(errorText(t, fmt, result, MAX_FILE_BYTES));
      return;
    }
    setPreview(result.data);
  };

  const choose = (chosen: File | undefined, from: Source = FILE_SOURCE, sourceUrl?: string, prefill?: { simulator: string; conditions: ReferenceConditions; fromVrs: boolean; ids?: IRacingIds | null; setup?: VrsSetup | null }) => {
    if (!chosen) return;
    if (chosen.size > MAX_FILE_BYTES) {
      setError(fmt(t.errors.tooLarge, { size: formatBytes(MAX_FILE_BYTES) }));
      return;
    }
    setFile(chosen);
    setSource(from);
    const ids = prefill?.ids ?? null;
    const resolved = resolveIds(ids);
    setVrsIds(ids);
    setVrsIdsMatched(resolved ? { car: resolved.carId !== null, track: resolved.trackId !== null } : null);
    setForm((f) => ({ ...EMPTY_FORM, simulator: prefill?.simulator ?? '', sourceUrl: sourceUrl ?? f.sourceUrl, carId: resolved?.carId ?? null, trackId: resolved?.trackId ?? null }));
    const setup = prefill?.setup ?? null;
    setConditions(prefill ? draftFromConditions(withVrsSetupType(prefill.conditions, setup), units) : {});
    setVrsConditions(from.method !== 'browserExtension' ? null : prefill?.fromVrs ? 'filled' : 'missing');
    setVrsSetup(setup ? { ...setup, count: parseCarSetupYaml(setup.values).parameters.length } : null);
    // The track's length and outline go into the preview, as when it's picked
    void runPreview(chosen, { source: from, trackId: resolved?.trackId ?? null });
  };
  const chooseRef = useRef(choose);
  useEffect(() => {
    chooseRef.current = choose;
  });

  // The browser extension: is it installed (it answers a ping), and did it open this tab with a lap?
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get('vrsImport');
    let waitTimer: ReturnType<typeof setTimeout> | null = null;
    let readyTimer: ReturnType<typeof setInterval> | null = null;
    const stopWaiting = () => {
      if (waitTimer) clearTimeout(waitTimer);
      if (readyTimer) clearInterval(readyTimer);
      waitTimer = readyTimer = null;
      setReceiving(false);
    };
    const onMessage = (event: MessageEvent) => {
      // Only this page's own content script, never another frame or site
      if (event.source !== window || event.origin !== window.location.origin) return;
      const data = event.data as { source?: string; type?: string; id?: string; version?: string; text?: unknown; laps?: unknown; setups?: unknown; error?: string; meta?: Record<string, unknown> } | null;
      if (!data || data.source !== FROM_EXTENSION) return;
      if (data.type === 'pong' && typeof data.version === 'string') setExtension(data.version.slice(0, 20));
      if (data.type === 'vrs-import' && id && data.id === id) {
        stopWaiting();
        const url = new URL(window.location.href);
        url.searchParams.delete('vrsImport');
        window.history.replaceState(null, '', url);
        if (typeof data.text !== 'string' || data.error) {
          setError(data.error === 'expired' || data.error === 'notSite' ? t.importer.extensionExpired : t.importer.extensionFailed);
          return;
        }
        const meta = data.meta ?? {};
        const name = typeof meta.fileName === 'string' && /^[\w.-]{1,200}$/.test(meta.fileName) ? meta.fileName : 'vrs-telemetry.txt';
        const requestedSamples = typeof meta.requestedSamples === 'number' && Number.isInteger(meta.requestedSamples) ? meta.requestedSamples : null;
        // The lap's conditions, from the session's laps VRS gave beside it; none when it didn't or they can't be read
        const lapId = typeof meta.lapId === 'string' ? meta.lapId : null;
        const fromVrs = typeof data.laps === 'string' && lapId ? conditionsFromVrsLaps(data.laps, lapId) : null;
        const simulator = meta.simulator === 'iracing' || meta.simulator === 'lmu' ? meta.simulator : '';
        const ids = simulator === 'iracing' ? vrsCarTrackIds(meta.carTrack) : null;
        // The lap's setup: the one its CarSetup key names (or the session's only one)
        const fromSetups = typeof data.setups === 'string' ? setupFromVrs(data.setups, fromVrs?.ok ? fromVrs.lap : null) : null;
        const setup = fromSetups?.ok ? fromSetups.setup : null;
        chooseRef.current(
          new File([data.text], name, { type: 'text/plain' }),
          { method: 'browserExtension', requestedSamples },
          isVrsAddress(meta.pageUrl) ? meta.pageUrl : undefined,
          // A VRS lap always gets VRS's 50 % track usage, even when its weather couldn't be read
          fromVrs?.ok ? { conditions: fromVrs.conditions, fromVrs: true, simulator, ids, setup } : { conditions: vrsDefaultConditions(), fromVrs: false, simulator, ids, setup }
        );
      }
    };
    window.addEventListener('message', onMessage);
    window.postMessage({ source: TO_EXTENSION, type: 'ping' }, window.location.origin);
    if (id && /^[0-9a-f-]{36}$/.test(id)) {
      // The content script may load after this page: ask until it answers, for a while
      const ready = () => window.postMessage({ source: TO_EXTENSION, type: 'vrs-import-ready', id }, window.location.origin);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- shows that the extension's lap is on its way
      setReceiving(true);
      ready();
      readyTimer = setInterval(ready, 500);
      waitTimer = setTimeout(() => {
        stopWaiting();
        setError(t.importer.extensionExpired);
      }, EXTENSION_WAIT_MS);
    }
    return () => {
      window.removeEventListener('message', onMessage);
      if (waitTimer) clearTimeout(waitTimer);
      if (readyTimer) clearInterval(readyTimer);
    };
  }, [t]);

  const discard = async () => {
    if (preview) await api('/api/admin/expert-references/imports', { method: 'POST', json: { cancel: preview.importId } });
    setPreview(null);
    setFile(null);
    setSource(FILE_SOURCE);
    setForm(EMPTY_FORM);
    setConditions({});
    setVrsConditions(null);
    setVrsIds(null);
    setVrsIdsMatched(null);
    setVrsSetup(null);
    setError(null);
  };

  const pickTrack = (trackId: number | null) => {
    setForm((f) => ({ ...f, trackId }));
    // The track's length and outline change the lap's coverage and driving line: preview again with it
    if (file && trackId) void runPreview(file, { datasetKey: preview?.datasetKey, trackId });
  };

  // The extension's lap can arrive before the catalog: match its car and track once the catalog is here
  const pickTrackRef = useRef(pickTrack);
  useEffect(() => {
    pickTrackRef.current = pickTrack;
  });
  useEffect(() => {
    if (!vrsIds || !catalog || vrsIdsMatched) return;
    const mappings = catalog.iracingIds ?? [];
    const carId = resolveCar(vrsIds.carId, mappings, catalog.cars)?.siteId ?? null;
    const trackId = resolveTrack(vrsIds.trackId, mappings, catalog.tracks)?.siteId ?? null;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fills in what the catalog now says, once
    setVrsIdsMatched({ car: carId !== null, track: trackId !== null });
    setForm((f) => ({ ...f, carId: f.carId ?? carId }));
    if (trackId !== null && form.trackId === null) pickTrackRef.current(trackId);
  }, [vrsIds, catalog, vrsIdsMatched, form.trackId]);

  const submit = async () => {
    if (!file || !preview) return;
    if (!form.simulator) {
      setProblems(['simulator']);
      setError(t.importer.simulator + ' — ' + t.errors.invalidInput);
      return;
    }
    const lapTimeMs = form.lapTime.trim() ? parseLapTime(form.lapTime) : null;
    if (form.lapTime.trim() && lapTimeMs === null) {
      setError(t.errors.invalidInput);
      setProblems(['lapTime']);
      return;
    }
    setBusy('import');
    setError(null);
    setProblems([]);
    const body = new FormData();
    body.append('file', file);
    body.append(
      'meta',
      JSON.stringify({
        importId: preview.importId,
        datasetKey: preview.datasetKey,
        trackId: form.trackId,
        carId: form.carId,
        simulator: form.simulator,
        expertDriverName: form.expertDriverName,
        lapTimeMs,
        sourceUrl: form.sourceUrl || null,
        conditions: conditionsFromDraft(conditions, units),
        visibility: form.visibility,
        permissionNotes: form.permissionNotes || null,
        redistribution: form.redistribution,
        notes: form.notes || null,
        method: source.method,
        requestedSamples: source.requestedSamples,
        // Remembered with the car and track picked, for the next import of the same car or track
        iracingCarId: vrsIds?.carId ?? null,
        iracingTrackId: vrsIds?.trackId ?? null,
        // Kept with the reference; the Setup type stays the Admin's to choose
        setup: vrsSetup ? { name: vrsSetup.fileName, sha1: vrsSetup.sha1, values: vrsSetup.values } : null,
      })
    );
    const result = await api<{ id: string; validation: { status: string }; csvError: string | null }>('/api/admin/expert-references', { method: 'POST', body });
    setBusy(null);
    if (!result.ok) {
      setError(errorText(t, fmt, result, MAX_FILE_BYTES));
      const fields = [result.details.field, ...((result.details.conditions as { field: string }[] | undefined) ?? []).map((p) => p.field)].filter(Boolean) as string[];
      setProblems(fields);
      if (result.code === 'duplicate' && typeof result.details.existingId === 'string') setPreview((p) => (p ? { ...p, duplicateOf: result.details.existingId as string } : p));
      return;
    }
    setDone({ id: result.data.id, status: t.status[result.data.validation.status as keyof typeof t.status] ?? result.data.validation.status, csvError: result.data.csvError });
    onImported(result.data.id);
  };

  const parseUrl = async () => {
    const result = await api<ParsedSourceUrl>('/api/admin/expert-references/parse-url', { method: 'POST', json: { url } });
    setParsedUrl(result.ok ? result.data : { ok: false, reason: 'invalid' });
  };

  const suggestions = useMemo(() => new Map((preview?.trackSuggestions ?? []).map((s) => [s.trackId, s])), [preview]);
  const tracksSorted = useMemo(() => {
    const tracks = catalog?.tracks ?? [];
    return [...tracks].sort((a, b) => Number(suggestions.has(b.id)) - Number(suggestions.has(a.id)) || a.name.localeCompare(b.name));
  }, [catalog, suggestions]);
  const presetLength = (form.trackId && catalog?.tracks.find((x) => x.id === form.trackId)?.lengthM) || preview?.coverage.lapDistanceM || null;

  const lapTimeHint = preview?.lapTime.source === 'timeChannelExtrapolated' ? ti.lapTimeEstimated : preview?.lapTime.source === 'timeChannelLastSample' ? ti.lapTimeLastSample : undefined;
  const ready = !!preview && !!form.trackId && !!form.carId && form.expertDriverName.trim().length > 0 && !preview.duplicateOf && preview.validation.status !== 'invalid';

  return (
    <div className="space-y-4">
      {/* The three methods */}
      <div className="grid gap-3 lg:grid-cols-3">
        <Panel title={<span className="inline-flex items-center gap-2"><FileUp className="h-4 w-4 text-primary" />{ti.methodFile}</span>} className="border-primary/50">
          <p className="text-sm text-muted-foreground">{ti.methodFileHelp}</p>
        </Panel>
        <Panel title={<span className="inline-flex items-center gap-2"><Link2 className="h-4 w-4 text-primary" />{ti.methodUrl}</span>}>
          <p className="text-sm text-muted-foreground">{ti.methodUrlHelp}</p>
          <div className="mt-2 flex gap-2">
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://app.vrs.racing/#/DrivingAnalyzer/…" aria-label={ti.urlLabel} className={inputClass} />
            <button type="button" className={secondaryButton} onClick={parseUrl} disabled={!url.trim()}>
              {ti.urlParse}
            </button>
          </div>
          {parsedUrl && (
            <div className="mt-2 space-y-1 text-xs">
              {parsedUrl.ok ? (
                <>
                  <div className="text-foreground">{fmt(ti.urlParsed, { host: parsedUrl.host, route: parsedUrl.route ?? '—' })}</div>
                  {parsedUrl.tokens.length > 0 && <div className="break-all font-mono text-muted-foreground">{fmt(ti.urlTokens, { tokens: parsedUrl.tokens.join(' · ') })}</div>}
                  <div className="text-muted-foreground">{ti.urlNotMapped}</div>
                  <button type="button" className="text-primary hover:underline" onClick={() => setForm((f) => ({ ...f, sourceUrl: parsedUrl.normalized }))}>
                    {ti.urlUse}
                  </button>
                </>
              ) : (
                <div className="text-red-500">{parsedUrl.reason === 'notHttps' ? ti.urlNotHttps : ti.urlInvalid}</div>
              )}
            </div>
          )}
        </Panel>
        <Panel
          title={<span className="inline-flex items-center gap-2"><Puzzle className="h-4 w-4 text-muted-foreground" />{ti.methodExtension}</span>}
          className={extension ? 'border-primary/50' : undefined}
          actions={extension ? <Badge kind="pass">{fmt(ti.extensionInstalled, { version: extension })}</Badge> : <Badge kind="unvalidated">{ti.extensionNotInstalled}</Badge>}
        >
          <p className="text-sm text-muted-foreground">{ti.methodExtensionHelp}</p>
          {!extension && (
            <details className="mt-2 text-xs text-muted-foreground">
              <summary className="cursor-pointer font-semibold text-foreground">{ti.extensionInstallTitle}</summary>
              <p className="mt-1">{ti.extensionInstallSteps}</p>
            </details>
          )}
        </Panel>
      </div>

      <details className="rounded-xl border border-border bg-card p-4">
        <summary className="cursor-pointer text-sm font-semibold text-foreground">{ti.captureTitle}</summary>
        <p className="mt-2 text-sm text-muted-foreground">{ti.captureSteps}</p>
      </details>

      {/* The drop zone */}
      {!preview && (
        <div
          role="button"
          tabIndex={0}
          onClick={() => input.current?.click()}
          onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            choose(e.dataTransfer.files?.[0]);
          }}
          className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-12 text-center transition-colors ${dragging ? 'border-primary bg-primary/5' : 'border-border bg-card hover:border-primary/60'}`}
        >
          {busy === 'preview' || receiving ? <Loader2 className="h-8 w-8 animate-spin text-primary" /> : <Upload className="h-8 w-8 text-primary" />}
          <div className="font-semibold text-foreground">{receiving ? ti.extensionReceiving : busy === 'preview' ? ti.reading : dragging ? ti.dropActive : ti.drop}</div>
          <div className="text-xs text-muted-foreground">{fmt(ti.maxSize, { size: formatBytes(MAX_FILE_BYTES) })} · .txt · .json · .csv</div>
          <input ref={input} type="file" accept=".txt,.json,.csv,text/plain,application/json,text/csv" className="hidden" onChange={(e) => choose(e.target.files?.[0] ?? undefined)} />
        </div>
      )}

      {error && <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-600">{error}</div>}

      {done && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700">
          <span>{fmt(ti.imported, { status: done.status })}</span>
          {done.csvError && <span className="text-amber-700">{ti.noCsv}</span>}
          <button type="button" className="font-semibold hover:underline" onClick={() => onOpenReference(done.id)}>
            {t.library.actions.view}
          </button>
          <button
            type="button"
            className="font-semibold hover:underline"
            onClick={() => {
              setDone(null);
              setPreview(null);
              setFile(null);
              setForm(EMPTY_FORM);
              setConditions({});
              setVrsConditions(null);
            }}
          >
            {ti.another}
          </button>
        </div>
      )}

      {preview && !done && (
        <div className="space-y-4">
          <Panel
            title={`${ti.preview}: ${file?.name ?? ''}`}
            actions={
              <div className="flex items-center gap-2">
                {busy === 'preview' && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
                <Badge kind={preview.validation.status}>{t.status[preview.validation.status]}</Badge>
                <button type="button" className={secondaryButton} onClick={discard}>
                  {ti.cancelPreview}
                </button>
              </div>
            }
          >
            <div className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted-foreground">
              <span>
                {ti.format}: <span className="text-foreground">{ti.formats[preview.format]}</span>
              </span>
              {preview.rpc && <span>{fmt(ti.rpcInfo, { version: preview.rpc.version ?? '—', fragments: preview.rpc.fragmentsJoined })}</span>}
              <span>
                {ti.datasets}: <span className="text-foreground">{fmt(ti.datasetsInfo, { found: preview.datasetsFound, distinct: preview.datasets.length })}</span>
              </span>
              <span>
                {ti.sampleBasis}: <span className="text-foreground">{preview.sampleBasis === 'distance' ? ti.basisDistance : preview.sampleBasis === 'time' ? ti.basisTime : ti.basisUnknown}</span>
              </span>
              <span>
                {ti.coverage}:{' '}
                <span className="text-foreground">
                  {preview.coverage.fullLap === null
                    ? ti.coverageUnknown
                    : preview.coverage.fullLap
                      ? ti.fullLap
                      : fmt(ti.partialLap, { start: fmtNumber(preview.coverage.startM, 0, locale), end: `${fmtNumber(preview.coverage.endM, 0, locale)} m` })}
                </span>
              </span>
            </div>
            {preview.duplicateOf && (
              <div className="mb-3 flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-700">
                {ti.duplicateOf}
                <button type="button" className="font-semibold hover:underline" onClick={() => onOpenReference(preview.duplicateOf!)}>
                  {ti.viewExisting}
                </button>
              </div>
            )}
            {preview.datasets.length > 1 && (
              <label className="mb-3 block text-sm">
                <span className="text-foreground">{ti.datasetChoice}</span>
                <select
                  value={preview.datasetKey}
                  onChange={(e) => file && void runPreview(file, { datasetKey: e.target.value, trackId: form.trackId })}
                  className={`${inputClass} mt-1 max-w-xl`}
                >
                  {preview.datasets.map((d) => (
                    <option key={d.key} value={d.key}>
                      {fmt(ti.datasetOption, { key: d.key, samples: d.sampleCount, channels: d.channelCount })}
                      {d.duplicateKeys.length ? ` (${fmt(ti.datasetDuplicates, { keys: d.duplicateKeys.join(', ') })})` : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <SummaryGrid
              summary={preview.summary}
              lapTimeText={preview.lapTime.seconds == null ? '—' : formatLapTime(preview.lapTime.seconds * 1000)}
              lapTimeHint={lapTimeHint}
            />
          </Panel>

          <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
            <Panel title={t.charts.speed + ' · ' + t.charts.pedals + ' · …'}>
              <ReferenceCharts laps={[{ label: ti.preview, series: preview.chart, line: preview.line }]} />
            </Panel>
            <div className="space-y-4">
              <Panel title={t.charts.line}>
                <ReferenceLine lines={[preview.line]} labels={[ti.preview]} />
                <p className="mt-2 text-xs text-muted-foreground">
                  {preview.positions.source === 'provider'
                    ? ti.positionsProvider
                    : preview.positions.source === 'fittedToOutline'
                      ? fmt(ti.positionsFitted, { rms: fmtNumber(preview.positions.fit?.rmsMeters, 1, locale) })
                      : fmt(ti.positionsNone, { reason: preview.positions.reason ? ti.positionReasons[preview.positions.reason] : '—' })}
                </p>
              </Panel>
              <Panel title={ti.channelsTitle}>
                <ChannelsList channels={preview.channels} missing={preview.summary.missingChannels} unknown={preview.unknownChannels} />
              </Panel>
            </div>
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <Panel title={ti.checksTitle}>
              <ChecksList checks={preview.validation.checks} />
            </Panel>
            <Panel title={ti.zonesTitle}>
              <ZonesTable zones={preview.zones} />
            </Panel>
          </div>

          <Panel title={ti.mappingTitle}>
            <p className="mb-3 text-sm text-muted-foreground">{ti.mappingHelp}</p>
            {vrsIds && (
              <p
                className={`mb-3 rounded-lg border px-3 py-2 text-sm ${vrsIdsMatched?.car && vrsIdsMatched.track ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700' : 'border-amber-500/40 bg-amber-500/10 text-amber-700'}`}
              >
                {vrsIdsMatched?.car && vrsIdsMatched.track
                  ? fmt(ti.vrsIdsFilled, { car: vrsIds.carId, track: vrsIds.trackId })
                  : vrsIdsMatched?.car || vrsIdsMatched?.track
                    ? fmt(ti.vrsIdsPartial, { car: vrsIds.carId, track: vrsIds.trackId, missing: vrsIdsMatched.car ? ti.vrsIdsTrack : ti.vrsIdsCar })
                    : fmt(ti.vrsIdsNone, { car: vrsIds.carId, track: vrsIds.trackId })}
              </p>
            )}
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              <label className="text-sm">
                <span className="text-foreground">{t.library.track}</span>
                <select value={form.trackId ?? ''} onChange={(e) => pickTrack(e.target.value ? Number(e.target.value) : null)} className={`${inputClass} mt-1 ${problems.includes('trackId') ? 'border-red-500' : ''}`}>
                  <option value="">{ti.chooseTrack}</option>
                  {tracksSorted.map((track) => {
                    const s = suggestions.get(track.id);
                    return (
                      <option key={track.id} value={track.id}>
                        {s ? `★ ${track.name} (${s.reasons.map((r) => ti.suggestionReason[r]).join(', ')})` : track.name}
                      </option>
                    );
                  })}
                </select>
              </label>
              <label className="text-sm">
                <span className="text-foreground">{t.library.car}</span>
                <select value={form.carId ?? ''} onChange={(e) => setForm((f) => ({ ...f, carId: e.target.value ? Number(e.target.value) : null }))} className={`${inputClass} mt-1`}>
                  <option value="">{ti.chooseCar}</option>
                  {(catalog?.cars ?? []).map((car) => (
                    <option key={car.id} value={car.id}>
                      {car.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                <span className="text-foreground">{ti.simulator}</span>
                <select value={form.simulator} onChange={(e) => {
                  const simulator = e.target.value;
                  if (vrsIds && simulator !== 'iracing') {
                    setVrsIds(null);
                    setVrsIdsMatched(null);
                    pickTrack(null);
                    setForm((f) => ({ ...f, carId: null, simulator }));
                  } else setForm((f) => ({ ...f, simulator }));
                }} className={`${inputClass} mt-1`}>
                  <option value="">—</option>
                  {(catalog?.simulators ?? [form.simulator]).filter(Boolean).map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                <span className="text-foreground">{ti.driverName}</span>
                <input value={form.expertDriverName} maxLength={120} onChange={(e) => setForm((f) => ({ ...f, expertDriverName: e.target.value }))} className={`${inputClass} mt-1 ${problems.includes('expertDriverName') ? 'border-red-500' : ''}`} />
              </label>
              <label className="text-sm">
                <span className="text-foreground">{ti.officialLapTime}</span>
                <input value={form.lapTime} placeholder={ti.lapTimePlaceholder} onChange={(e) => setForm((f) => ({ ...f, lapTime: e.target.value }))} className={`${inputClass} mt-1 font-mono ${problems.includes('lapTime') || problems.includes('lapTimeMs') ? 'border-red-500' : ''}`} />
              </label>
              <label className="text-sm">
                <span className="text-foreground">{ti.sourceUrl}</span>
                <input value={form.sourceUrl} maxLength={2048} onChange={(e) => setForm((f) => ({ ...f, sourceUrl: e.target.value }))} className={`${inputClass} mt-1 ${problems.includes('sourceUrl') ? 'border-red-500' : ''}`} />
              </label>
              <label className="text-sm">
                <span className="text-foreground">{ti.visibility}</span>
                <select value={form.visibility} onChange={(e) => setForm((f) => ({ ...f, visibility: e.target.value as Form['visibility'] }))} className={`${inputClass} mt-1`}>
                  <option value="private">{t.visibility.private}</option>
                  <option value="admins">{t.visibility.admins}</option>
                </select>
              </label>
              <label className="text-sm">
                <span className="text-foreground">{ti.redistribution}</span>
                <select value={form.redistribution} onChange={(e) => setForm((f) => ({ ...f, redistribution: e.target.value as Form['redistribution'] }))} className={`${inputClass} mt-1`}>
                  {(['notAuthorized', 'authorized', 'unknown'] as const).map((r) => (
                    <option key={r} value={r}>
                      {t.redistribution[r]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                <span className="text-foreground">{ti.permissionNotes}</span>
                <input value={form.permissionNotes} maxLength={2000} placeholder={ti.permissionNotesPlaceholder} onChange={(e) => setForm((f) => ({ ...f, permissionNotes: e.target.value }))} className={`${inputClass} mt-1`} />
              </label>
              <label className="text-sm md:col-span-2 xl:col-span-3">
                <span className="text-foreground">{ti.notes}</span>
                <textarea value={form.notes} maxLength={4000} rows={2} onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))} className={`${inputClass} mt-1`} />
              </label>
            </div>

            <h4 className="mb-1 mt-5 font-display text-sm font-bold uppercase tracking-wider text-foreground">{ti.conditionsTitle}</h4>
            <p className="mb-3 text-sm text-muted-foreground">{ti.conditionsHelp}</p>
            {vrsConditions && (
              <p className={`mb-3 rounded-lg border px-3 py-2 text-sm ${vrsConditions === 'filled' ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700' : 'border-amber-500/40 bg-amber-500/10 text-amber-700'}`}>
                {vrsConditions === 'filled' ? ti.conditionsFromVrs : ti.conditionsFromVrsMissing}
              </p>
            )}
            {vrsSetup && (
              <p className="mb-3 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700">
                {fmt(setupTypeFromVrsSetup(vrsSetup.fileName) ? ti.vrsSetupFixed : ti.vrsSetup, { name: vrsSetup.fileName, count: vrsSetup.count })}
              </p>
            )}
            <ConditionsEditor draft={conditions} onChange={setConditions} problems={problems} />

            <div className="mt-5 flex flex-wrap items-center gap-3">
              <button type="button" className={primaryButton} disabled={!ready || busy !== null} onClick={submit}>
                {busy === 'import' && <Loader2 className="h-4 w-4 animate-spin" />}
                {busy === 'import' ? ti.importing : ti.import}
              </button>
              <button type="button" className={secondaryButton} onClick={discard} disabled={busy !== null}>
                {ti.cancelPreview}
              </button>
            </div>
          </Panel>
        </div>
      )}

      {/* Resolution presets, for the browser extension */}
      <Panel title={ti.resolutionTitle}>
        <p className="mb-2 text-sm text-muted-foreground">{ti.resolutionHelp}</p>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(RESOLUTION_PRESETS) as ResolutionPreset[]).map((p) => {
            const samples = presetLength ? requestedSampleCount(presetLength, p) : null;
            return (
              <button
                key={p}
                type="button"
                onClick={() => setPreset(p)}
                className={`rounded-lg border px-3 py-1.5 text-left text-sm ${preset === p ? 'border-primary bg-primary/10 text-foreground' : 'border-border bg-secondary text-muted-foreground hover:text-foreground'}`}
              >
                <div className="font-semibold">{ti.resolutionPresets[p]}</div>
                <div className="text-xs">{fmt(ti.resolutionRow, { spacing: RESOLUTION_PRESETS[p], samples: samples ? fmtNumber(samples, 0, locale) : '—' })}</div>
              </button>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{fmt(ti.resolutionTested, { n: fmtNumber(TESTED_SAMPLE_COUNT, 0, locale) })}</p>
      </Panel>
    </div>
  );
}
