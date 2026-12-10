'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { errorCodeText, type ImportRow } from './ImportHistory';
import { api, Badge, errorText, fmtDate, fmtNumber, formatBytes, Panel, secondaryButton, Stat } from './shared';

// Diagnostics (docs/expert-references.md): the decoders, whether storage and the database work, and each recent
// import's details: what the file held, what the decoder found, the unit checks, track mapping, storage and errors.

type Diagnostics = {
  decoders: { id: string; decoderVersion: string }[];
  storage: { configured: boolean; provider?: string };
  database: 'ok' | 'failed';
  counts: { references: number; imports: number; failed: number; storedBytes: number };
  imports: ImportRow[];
};

export default function ImportDiagnostics() {
  const { t: dictionary, fmt, locale } = useLanguage();
  const t = dictionary.expertReferences;
  const td = t.diagnostics;
  const [data, setData] = useState<Diagnostics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const load = useCallback(async () => {
    const result = await api<Diagnostics>('/api/admin/expert-references/diagnostics');
    if (result.ok) setData(result.data);
    else setError(errorText(t, fmt, result));
  }, [t, fmt]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads once when the tab opens
    void load();
  }, [load]);

  if (error) return <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-600">{error}</div>;
  if (!data) return <p className="text-sm text-muted-foreground">{t.loading}</p>;
  const list = (v: unknown) => (Array.isArray(v) && v.length ? v.join(', ') : '—');
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 xl:grid-cols-6">
        <Stat label={td.decoders} value={data.decoders.map((d) => `${d.id} ${d.decoderVersion}`).join(', ')} />
        <Stat label={td.storage} value={data.storage.configured ? fmt(td.storageConfigured, { provider: data.storage.provider ?? '' }) : td.storageMissing} />
        <Stat label={td.database} value={data.database === 'ok' ? td.databaseOk : td.databaseFailed} />
        <Stat label={td.references} value={fmtNumber(data.counts.references, 0, locale)} />
        <Stat label={td.imports} value={`${fmtNumber(data.counts.imports, 0, locale)} (${td.failedImports}: ${data.counts.failed})`} />
        <Stat label={td.storedBytes} value={formatBytes(data.counts.storedBytes)} />
      </div>
      <Panel title={td.recent} actions={<button type="button" className={secondaryButton} onClick={() => void load()}>{t.retry}</button>}>
        <ul className="divide-y divide-border">
          {data.imports.map((row) => {
            const d = row.diagnostics as Record<string, unknown>;
            const unitChecks = (d.unitChecks as { id: string; level: string }[] | undefined) ?? [];
            return (
              <li key={row.id} className="py-2">
                <button type="button" className="flex w-full flex-wrap items-center gap-3 text-left text-sm" onClick={() => setOpen(open === row.id ? null : row.id)}>
                  <span className="text-muted-foreground">{fmtDate(row.createdAt, locale)}</span>
                  <span className="font-medium text-foreground">{row.fileName ?? '—'}</span>
                  <Badge kind={row.status}>{t.importStatus[row.status]}</Badge>
                  {row.durationMs != null && <span className="text-muted-foreground">{fmtNumber(row.durationMs, 0, locale)} ms</span>}
                </button>
                {open === row.id && (
                  <dl className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 rounded-lg bg-secondary/50 p-3 text-xs sm:grid-cols-2">
                    {(
                      [
                        [td.details.responseSize, formatBytes(row.fileBytes)],
                        [td.details.decoder, row.decoderVersion],
                        [td.details.requested, row.requestedSamples == null ? '—' : fmtNumber(row.requestedSamples, 0, locale)],
                        [td.details.returned, row.returnedSamples == null ? '—' : fmtNumber(row.returnedSamples, 0, locale)],
                        [td.details.channels, list(d.channels)],
                        [td.details.missing, list(d.missingChannels)],
                        [td.details.unknown, list(d.unknownChannels)],
                        [td.details.duplicates, d.duplicateDatasets == null ? '—' : String(d.duplicateDatasets)],
                        [td.details.units, unitChecks.map((c) => `${c.id}: ${t.checkLevels[c.level as keyof typeof t.checkLevels] ?? c.level}`).join(', ') || '—'],
                        [td.details.weather, td.details.weatherNone],
                        [td.details.track, d.trackId == null ? '—' : `#${d.trackId}`],
                        [td.details.storage, d.storage ? `${d.storage} · ${formatBytes(d.storedBytes as number)} · ${d.objects}` : '—'],
                        [td.details.validation, d.validationStatus ? t.status[d.validationStatus as keyof typeof t.status] ?? String(d.validationStatus) : '—'],
                        [td.details.error, row.errorCode ? `${errorCodeText(t, row.errorCode)}${row.errorMessage ? ` (${row.errorMessage})` : ''}` : '—'],
                      ] as [string, string][]
                    ).map(([k, v]) => (
                      <div key={k} className="flex justify-between gap-3 border-b border-border/40 py-0.5">
                        <dt className="text-muted-foreground">{k}</dt>
                        <dd className="break-all text-right text-foreground">{v}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </li>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}
