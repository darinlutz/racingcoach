'use client';

import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '@/components/LanguageProvider';
import { api, Badge, errorText, fmtDate, fmtNumber, formatBytes, secondaryButton } from './shared';

// Import History (docs/expert-references.md): the Admin's own import attempts, newest first: previews, imports,
// duplicates, failures and discarded previews, with what the decoder found and why one failed.

export type ImportRow = {
  id: number;
  providerId: string;
  method: 'file' | 'url' | 'browserExtension';
  fileName: string | null;
  fileFormat: 'gwtRpc' | 'json' | 'csv' | null;
  fileBytes: number | null;
  decoderVersion: string;
  status: 'previewed' | 'imported' | 'duplicate' | 'failed' | 'cancelled';
  referenceId: string | null;
  requestedSamples: number | null;
  returnedSamples: number | null;
  datasetsFound: number | null;
  distinctDatasets: number | null;
  diagnostics: Record<string, unknown>;
  errorCode: string | null;
  errorMessage: string | null;
  durationMs: number | null;
  createdAt: string;
  completedAt: string | null;
};

export function useImports() {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.expertReferences;
  const [imports, setImports] = useState<ImportRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const result = await api<{ imports: ImportRow[] }>('/api/admin/expert-references/imports');
    if (result.ok) setImports(result.data.imports);
    else setError(errorText(t, fmt, result));
  }, [t, fmt]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loads once when the tab opens
    void load();
  }, [load]);
  return { imports, error, reload: load };
}

export function errorCodeText(t: ReturnType<typeof useLanguage>['t']['expertReferences'], code: string | null) {
  if (!code) return '—';
  return (t.fileErrors as Record<string, string>)[code] ?? (t.errors as Record<string, string>)[code] ?? code;
}

export default function ImportHistory({ onOpenReference }: { onOpenReference: (id: string) => void }) {
  const { t: dictionary, locale } = useLanguage();
  const t = dictionary.expertReferences;
  const th = t.history;
  const { imports, error, reload } = useImports();

  if (error) return <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-600">{error}</div>;
  if (!imports) return <p className="text-sm text-muted-foreground">{t.loading}</p>;
  if (!imports.length) return <p className="rounded-xl border border-dashed border-border p-8 text-center text-muted-foreground">{th.empty}</p>;
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-card">
      <table className="w-full min-w-[64rem] text-sm">
        <thead className="bg-secondary/60 text-xs uppercase tracking-wider text-muted-foreground">
          <tr>
            {[th.columns.when, th.columns.file, th.columns.method, th.columns.format, th.columns.status, th.columns.samples, th.columns.datasets, th.columns.duration, th.columns.error, th.columns.reference].map((h) => (
              <th key={h} className="whitespace-nowrap px-3 py-2 text-left">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {imports.map((row) => (
            <tr key={row.id} className="border-t border-border/70">
              <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{fmtDate(row.createdAt, locale)}</td>
              <td className="max-w-[16rem] truncate px-3 py-2 text-foreground" title={row.fileName ?? ''}>
                {row.fileName ?? '—'}
                <div className="text-[11px] text-muted-foreground">{formatBytes(row.fileBytes)}</div>
              </td>
              <td className="px-3 py-2">{th.methods[row.method]}</td>
              <td className="px-3 py-2">{row.fileFormat ? t.importer.formats[row.fileFormat] : '—'}</td>
              <td className="px-3 py-2">
                <Badge kind={row.status}>{t.importStatus[row.status]}</Badge>
              </td>
              <td className="px-3 py-2 tabular-nums">{fmtNumber(row.returnedSamples, 0, locale)}</td>
              <td className="px-3 py-2 tabular-nums">{row.datasetsFound == null ? '—' : `${row.datasetsFound} → ${row.distinctDatasets}`}</td>
              <td className="px-3 py-2 tabular-nums">{row.durationMs == null ? '—' : `${fmtNumber(row.durationMs, 0, locale)} ms`}</td>
              <td className="max-w-[18rem] px-3 py-2 text-red-600" title={row.errorMessage ?? ''}>
                {errorCodeText(t, row.errorCode)}
              </td>
              <td className="px-3 py-2">
                {row.referenceId ? (
                  <button type="button" className="font-semibold text-primary hover:underline" onClick={() => onOpenReference(row.referenceId!)}>
                    {th.open}
                  </button>
                ) : row.status === 'previewed' ? (
                  <button
                    type="button"
                    className={secondaryButton}
                    onClick={async () => {
                      await api('/api/admin/expert-references/imports', { method: 'POST', json: { cancel: row.id } });
                      await reload();
                    }}
                  >
                    {th.cancel}
                  </button>
                ) : (
                  '—'
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
