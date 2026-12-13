'use client';

import { useMemo, useState } from 'react';
import { Archive, ArchiveRestore, BarChart3, Download, Pencil, RefreshCw, Star, Target, Trash2 } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { carPictureUrl } from '@/lib/carPictures';
import type { LineSeries } from '@/lib/expertReferences/normalize';
import { OBJECT_KINDS } from '@/lib/expertReferences/schema';
import type { ReferenceView } from '@/lib/expertReferences/store';
import type { Catalog } from './ExpertReferenceWorkspace';
import { LineThumbnail } from './ReferenceCharts';
import ReferenceEditDialog from './ReferenceEditDialog';
import { api, Badge, errorText, fmtDate, fmtNumber, fmtTemp, formatLapTime, inputClass, primaryButton, secondaryButton } from './shared';

// The Reference Library (docs/expert-references.md): every reference the Admin may see (their own, and those other
// Admins shared), filtered, searched and sorted here in the browser (a library is hundreds of laps at most), with each
// reference's actions. Changes are the owner's only: the server refuses anyone else, and the buttons aren't offered.

type SortKey = 'imported' | 'driver' | 'car' | 'track' | 'lapTime' | 'samples' | 'resolution' | 'channels' | 'trackTemp';
type Filters = {
  q: string;
  simulator: string;
  car: string;
  carClass: string;
  track: string;
  trackType: string;
  driver: string;
  provider: string;
  sky: string;
  surface: string;
  setup: string;
  validation: string;
  from: string;
  to: string;
  archived: boolean;
};
const NO_FILTERS: Filters = { q: '', simulator: '', car: '', carClass: '', track: '', trackType: '', driver: '', provider: '', sky: '', surface: '', setup: '', validation: '', from: '', to: '', archived: false };

export default function ReferenceLibrary({
  references,
  catalog,
  onChanged,
  onReload,
  onOpen,
}: {
  references: ReferenceView[] | null;
  catalog: Catalog | null;
  onChanged: (ref: ReferenceView) => void;
  onReload: () => Promise<void>;
  onOpen: (a: string, b?: string | null) => void;
}) {
  const { t: dictionary, fmt, locale } = useLanguage();
  const t = dictionary.expertReferences;
  const tl = t.library;
  const units = useUnits();
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'imported', dir: -1 });
  const [selected, setSelected] = useState<string[]>([]);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [editing, setEditing] = useState<ReferenceView | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const classOf = useMemo(() => new Map((catalog?.cars ?? []).map((c) => [c.id, c.discipline ?? ''])), [catalog]);
  const all = useMemo(() => references ?? [], [references]);
  const options = (pick: (r: ReferenceView) => string | null | undefined) => [...new Set(all.map(pick).filter((v): v is string => !!v))].sort();

  const shown = useMemo(() => {
    const q = filters.q.trim().toLowerCase();
    const from = filters.from ? new Date(filters.from).getTime() : null;
    const to = filters.to ? new Date(filters.to).getTime() + 86_400_000 : null;
    const list = all.filter((r) => {
      if (!filters.archived && r.isArchived) return false;
      if (q && ![r.expertDriverName, r.carName, r.trackName, r.notes ?? ''].some((s) => s.toLowerCase().includes(q))) return false;
      if (filters.simulator && r.simulator !== filters.simulator) return false;
      if (filters.car && r.carName !== filters.car) return false;
      if (filters.carClass && (r.carId == null || classOf.get(r.carId) !== filters.carClass)) return false;
      if (filters.track && r.trackName !== filters.track) return false;
      if (filters.trackType && r.trackCategory !== filters.trackType) return false;
      if (filters.driver && r.expertDriverName !== filters.driver) return false;
      if (filters.provider && r.providerId !== filters.provider) return false;
      if (filters.sky && (r.sky ?? '') !== filters.sky) return false;
      if (filters.surface && (r.surface ?? 'unknown') !== filters.surface) return false;
      if (filters.setup && (r.setupType ?? '') !== filters.setup) return false;
      if (filters.validation && r.validationStatus !== filters.validation) return false;
      const at = new Date(r.importedAt).getTime();
      if (from !== null && at < from) return false;
      if (to !== null && at >= to) return false;
      return true;
    });
    const value = (r: ReferenceView): string | number => {
      switch (sort.key) {
        case 'driver':
          return r.expertDriverName.toLowerCase();
        case 'car':
          return r.carName.toLowerCase();
        case 'track':
          return r.trackName.toLowerCase();
        case 'lapTime':
          return r.lapTimeMs ?? Infinity;
        case 'samples':
          return r.sampleCount;
        case 'resolution':
          return r.spatialResolutionM ?? Infinity;
        case 'channels':
          return r.channelCount;
        case 'trackTemp':
          return r.trackTempC ?? -Infinity;
        default:
          return r.importedAt;
      }
    };
    return [...list].sort((a, b) => (value(a) < value(b) ? -sort.dir : value(a) > value(b) ? sort.dir : 0));
  }, [all, filters, sort, classOf]);

  const act = async (ref: ReferenceView, key: string, run: () => Promise<void>) => {
    setBusy(`${ref.id}:${key}`);
    setMessage(null);
    try {
      await run();
    } finally {
      setBusy(null);
    }
  };
  const patch = (ref: ReferenceView, body: Record<string, unknown>) =>
    act(ref, Object.keys(body)[0], async () => {
      const result = await api<{ reference: ReferenceView }>(`/api/admin/expert-references/${ref.id}`, { method: 'PATCH', json: body });
      if (result.ok) {
        onChanged(result.data.reference);
        // Making one preferred can unmark another
        if ('isPreferred' in body) await onReload();
      } else setMessage({ kind: 'error', text: errorText(t, fmt, result) });
    });

  const remove = (ref: ReferenceView) =>
    act(ref, 'delete', async () => {
      if (!window.confirm(tl.confirmDelete)) return;
      const result = await api(`/api/admin/expert-references/${ref.id}`, { method: 'DELETE' });
      if (result.ok) await onReload();
      else setMessage({ kind: 'error', text: errorText(t, fmt, result) });
    });

  const revalidate = (ref: ReferenceView) =>
    act(ref, 'revalidate', async () => {
      const result = await api<{ reference: ReferenceView }>(`/api/admin/expert-references/${ref.id}/revalidate`, { method: 'POST' });
      if (result.ok) {
        onChanged(result.data.reference);
        setMessage({ kind: 'ok', text: fmt(tl.revalidated, { status: t.status[result.data.reference.validationStatus as keyof typeof t.status] }) });
      } else setMessage({ kind: 'error', text: errorText(t, fmt, result) });
    });

  const targetLap = (ref: ReferenceView) =>
    act(ref, 'target', async () => {
      if (!window.confirm(tl.confirmTargetLap)) return;
      const result = await api<{ fileName: string }>(`/api/admin/expert-references/${ref.id}/target-lap`, { method: 'POST' });
      if (result.ok) setMessage({ kind: 'ok', text: fmt(tl.targetLapSet, { file: result.data.fileName }) });
      else setMessage({ kind: 'error', text: errorText(t, fmt, result) });
    });

  const toggleSelected = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s.slice(-1), id]));
  const header = (key: SortKey | null, label: string, align: 'left' | 'right' = 'left') => (
    <th className={`whitespace-nowrap px-2 py-2 ${align === 'right' ? 'text-right' : 'text-left'}`}>
      {key ? (
        <button type="button" className="hover:text-foreground" onClick={() => setSort((s) => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : key === 'imported' ? -1 : 1 }))}>
          {label}
          {sort.key === key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
        </button>
      ) : (
        label
      )}
    </th>
  );
  const select = (key: keyof Filters, label: string, values: [string, string][]) => (
    <label className="text-xs text-muted-foreground">
      {label}
      <select value={filters[key] as string} onChange={(e) => setFilters((f) => ({ ...f, [key]: e.target.value }))} className={`${inputClass} mt-0.5 py-1.5`}>
        <option value="">{tl.all}</option>
        {values.map(([v, text]) => (
          <option key={v} value={v}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
  const same = (vs: string[]) => vs.map((v) => [v, v] as [string, string]);

  if (references === null) return <p className="text-sm text-muted-foreground">{t.loading}</p>;
  if (!references.length) return <p className="rounded-xl border border-dashed border-border p-8 text-center text-muted-foreground">{tl.empty}</p>;

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center gap-3">
          <input value={filters.q} onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))} placeholder={tl.search} className={`${inputClass} max-w-md`} />
          <label className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <input type="checkbox" checked={filters.archived} onChange={(e) => setFilters((f) => ({ ...f, archived: e.target.checked }))} />
            {tl.showArchived}
          </label>
          <button type="button" className={secondaryButton} onClick={() => setFilters(NO_FILTERS)}>
            {tl.clearFilters}
          </button>
          <span className="ml-auto text-sm text-muted-foreground">{fmt(tl.count, { n: shown.length, total: references.length })}</span>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-4 xl:grid-cols-8">
          {select('simulator', tl.simulator, same(options((r) => r.simulator)))}
          {select('car', tl.car, same(options((r) => r.carName)))}
          {select('carClass', tl.carClass, same(options((r) => (r.carId != null ? classOf.get(r.carId) : null))))}
          {select('track', tl.track, same(options((r) => r.trackName)))}
          {select('trackType', tl.trackType, same(options((r) => r.trackCategory)))}
          {select('driver', tl.driver, same(options((r) => r.expertDriverName)))}
          {select('provider', tl.provider, same(options((r) => r.providerId)))}
          {select('validation', tl.validation, (['valid', 'warnings', 'invalid', 'unvalidated'] as const).map((s) => [s, t.status[s]]))}
          {select('sky', tl.weather, (Object.keys(t.sky) as (keyof typeof t.sky)[]).map((s) => [s, t.sky[s]]))}
          {select('surface', tl.surface, (Object.keys(t.surface) as (keyof typeof t.surface)[]).map((s) => [s, t.surface[s]]))}
          {select('setup', tl.setup, (['fixed', 'open'] as const).map((s) => [s, t.setupType[s]]))}
          <label className="text-xs text-muted-foreground">
            {tl.importedFrom}
            <input type="date" value={filters.from} onChange={(e) => setFilters((f) => ({ ...f, from: e.target.value }))} className={`${inputClass} mt-0.5 py-1.5`} />
          </label>
          <label className="text-xs text-muted-foreground">
            {tl.importedTo}
            <input type="date" value={filters.to} onChange={(e) => setFilters((f) => ({ ...f, to: e.target.value }))} className={`${inputClass} mt-0.5 py-1.5`} />
          </label>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" className={primaryButton} disabled={selected.length !== 2} onClick={() => onOpen(selected[0], selected[1])}>
          <BarChart3 className="h-4 w-4" />
          {fmt(tl.actions.compareSelected, { n: selected.length })}
        </button>
        <span className="text-xs text-muted-foreground">{tl.actions.compareHint}</span>
      </div>

      {message && (
        <div className={`rounded-lg border px-3 py-2 text-sm ${message.kind === 'ok' ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700' : 'border-red-500/40 bg-red-500/10 text-red-600'}`}>{message.text}</div>
      )}

      {!shown.length ? (
        <p className="rounded-xl border border-dashed border-border p-8 text-center text-muted-foreground">{tl.noMatches}</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full min-w-[90rem] text-sm">
            <thead className="bg-secondary/60 text-xs uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="px-2 py-2" />
                {header(null, tl.columns.car)}
                {header(null, tl.columns.map)}
                {header('driver', tl.columns.driver)}
                {header('car', tl.columns.car)}
                {header('track', tl.columns.track)}
                {header('lapTime', tl.columns.lapTime, 'right')}
                {header(null, tl.columns.airTemp, 'right')}
                {header('trackTemp', tl.columns.trackTemp, 'right')}
                {header(null, tl.columns.weather)}
                {header(null, tl.columns.surface)}
                {header('samples', tl.columns.samples, 'right')}
                {header('resolution', tl.columns.resolution, 'right')}
                {header('channels', tl.columns.channels, 'right')}
                {header(null, tl.columns.provider)}
                {header('imported', tl.columns.imported)}
                {header(null, tl.columns.validation)}
                {header(null, tl.columns.active)}
                {header(null, tl.columns.actions)}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const picture = carPictureUrl(r.carName);
                const working = (key: string) => busy === `${r.id}:${key}`;
                return (
                  <tr key={r.id} className={`border-t border-border/70 align-middle ${r.isArchived ? 'opacity-60' : ''} ${r.isPublic ? 'outline-2 -outline-offset-2 outline-green-500' : ''}`}>
                    <td className="px-2 py-2">
                      <input type="checkbox" aria-label={tl.actions.compare} checked={selected.includes(r.id)} onChange={() => toggleSelected(r.id)} />
                    </td>
                    <td className="px-2 py-2">
                      {picture ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={picture} alt="" className="h-10 w-16 rounded object-cover" loading="lazy" />
                      ) : (
                        <div className="h-10 w-16 rounded bg-secondary" />
                      )}
                    </td>
                    <td className="px-2 py-2">
                      <LineThumbnail line={r.lineThumbnail as LineSeries} />
                    </td>
                    <td className="px-2 py-2">
                      <button type="button" className="font-semibold text-foreground hover:text-primary" onClick={() => onOpen(r.id)}>
                        {r.expertDriverName}
                      </button>
                      {!r.isOwner && <div className="text-[11px] text-muted-foreground">{fmt(tl.sharedBy, { name: r.ownerName ?? '—' })}</div>}
                      {r.visibility === 'admins' && r.isOwner && <div className="text-[11px] text-muted-foreground">{t.visibility.admins}</div>}
                    </td>
                    <td className="px-2 py-2 text-foreground">{r.carName}</td>
                    <td className="px-2 py-2 text-foreground">
                      {r.trackName}
                      {r.fullLap === false && <div className="text-[11px] text-amber-600">{tl.partial}</div>}
                      {r.isArchived && <div className="text-[11px] text-muted-foreground">{tl.archived}</div>}
                    </td>
                    <td className="px-2 py-2 text-right font-mono tabular-nums">{formatLapTime(r.lapTimeMs)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{fmtTemp(r.airTempC, units, locale)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{fmtTemp(r.trackTempC, units, locale)}</td>
                    <td className="px-2 py-2">{r.sky ? t.sky[r.sky as keyof typeof t.sky] ?? r.sky : '—'}</td>
                    <td className="px-2 py-2">{t.surface[(r.surface ?? 'unknown') as keyof typeof t.surface] ?? r.surface}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{fmtNumber(r.sampleCount, 0, locale)}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.spatialResolutionM == null ? '—' : `${fmtNumber(r.spatialResolutionM, 2, locale)} m`}</td>
                    <td className="px-2 py-2 text-right tabular-nums">{r.channelCount}</td>
                    <td className="px-2 py-2 uppercase">{r.providerId}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">{fmtDate(r.importedAt, locale)}</td>
                    <td className="px-2 py-2">
                      <Badge kind={r.validationStatus}>{t.status[r.validationStatus as keyof typeof t.status] ?? r.validationStatus}</Badge>
                    </td>
                    <td className="px-2 py-2 text-center">
                      {r.isPreferred && <Star className="mx-auto h-4 w-4 fill-amber-400 text-amber-400" aria-label={tl.preferredHint} />}
                    </td>
                    <td className="px-2 py-2">
                      <div className="flex items-center gap-1">
                        {r.isOwner && (
                          <button
                            type="button"
                            className="whitespace-nowrap rounded-md border border-border bg-card px-2 py-1 text-xs font-semibold hover:border-primary disabled:opacity-40"
                            disabled={working('isPublic') || (!r.isPublic && (r.isArchived || !r.hasTargetLapCsv || r.validationStatus === 'invalid'))}
                            onClick={() => {
                              if (!r.isPublic && r.redistribution !== 'authorized') {
                                if (window.confirm(tl.actions.confirmPermission)) void patch(r, { isPublic: true, redistribution: 'authorized' });
                              } else void patch(r, { isPublic: !r.isPublic });
                            }}
                          >
                            {r.isPublic ? tl.actions.makePrivate : tl.actions.makePublic}
                          </button>
                        )}
                        <IconButton label={tl.actions.analyze} onClick={() => onOpen(r.id)}>
                          <BarChart3 className="h-4 w-4" />
                        </IconButton>
                        <IconButton label={tl.actions.targetLap} disabled={!r.hasTargetLapCsv || r.isArchived || working('target')} onClick={() => targetLap(r)}>
                          <Target className="h-4 w-4" />
                        </IconButton>
                        <div className="relative">
                          <IconButton label={tl.actions.download} onClick={() => setDownloading(downloading === r.id ? null : r.id)}>
                            <Download className="h-4 w-4" />
                          </IconButton>
                          {downloading === r.id && (
                            <div className="absolute right-0 z-20 mt-1 w-60 rounded-lg border border-border bg-card p-2 shadow-lg">
                              {OBJECT_KINDS.filter((k) => k !== 'csv' || r.hasTargetLapCsv).map((kind) => (
                                <a key={kind} href={`/api/admin/expert-references/${r.id}/files/${kind}`} className="block rounded px-2 py-1 text-sm text-foreground hover:bg-secondary" onClick={() => setDownloading(null)}>
                                  {tl.downloadKinds[kind]}
                                </a>
                              ))}
                              <p className="mt-1 px-2 text-[11px] text-muted-foreground">{tl.downloadNote}</p>
                            </div>
                          )}
                        </div>
                        {r.isOwner && (
                          <>
                            <IconButton label={r.isPreferred ? tl.actions.unsetPreferred : tl.actions.setPreferred} disabled={r.isArchived || working('isPreferred')} onClick={() => patch(r, { isPreferred: !r.isPreferred })}>
                              <Star className={`h-4 w-4 ${r.isPreferred ? 'fill-amber-400 text-amber-400' : ''}`} />
                            </IconButton>
                            <IconButton label={tl.actions.edit} onClick={() => setEditing(r)}>
                              <Pencil className="h-4 w-4" />
                            </IconButton>
                            <IconButton label={tl.actions.revalidate} disabled={working('revalidate')} onClick={() => revalidate(r)}>
                              <RefreshCw className={`h-4 w-4 ${working('revalidate') ? 'animate-spin' : ''}`} />
                            </IconButton>
                            <IconButton label={r.isArchived ? tl.actions.unarchive : tl.actions.archive} disabled={working('isArchived')} onClick={() => patch(r, { isArchived: !r.isArchived })}>
                              {r.isArchived ? <ArchiveRestore className="h-4 w-4" /> : <Archive className="h-4 w-4" />}
                            </IconButton>
                            <IconButton label={tl.actions.delete} danger disabled={working('delete')} onClick={() => remove(r)}>
                              <Trash2 className="h-4 w-4" />
                            </IconButton>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {editing && (
        <ReferenceEditDialog
          reference={editing}
          catalog={catalog}
          onClose={() => setEditing(null)}
          onSaved={(ref) => {
            onChanged(ref);
            setEditing(null);
          }}
        />
      )}
    </div>
  );
}

function IconButton({ label, onClick, disabled, danger, children }: { label: string; onClick: () => void; disabled?: boolean; danger?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={`rounded-md p-1.5 transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${danger ? 'text-red-500 hover:bg-red-500/10' : 'text-muted-foreground hover:bg-secondary hover:text-foreground'}`}
    >
      {children}
    </button>
  );
}
