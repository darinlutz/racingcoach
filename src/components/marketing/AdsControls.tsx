import { useState } from 'react';

const button = 'rounded-lg border border-primary/60 px-4 py-2 text-sm font-medium text-primary hover:bg-primary/10 disabled:opacity-50';

export default function AdsControls({ csvHeader, onSuccess }: { csvHeader: string; onSuccess: () => void }) {
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function update(action: 'sync' | 'import') {
    setBusy(true);
    setError('');
    setMessage(action === 'sync' ? 'Syncing advertising data…' : 'Importing CSV…');
    try {
      if (action === 'import' && file && file.size > 2 * 1024 * 1024) throw new Error('Upload exceeds 2 MiB.');
      const csv = action === 'import' ? await file?.text() : undefined;
      if (action === 'import' && !csv?.trim()) throw new Error('Choose a non-empty CSV file.');
      const response = await fetch('/api/admin/marketing/ads', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, csv }),
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.message) throw new Error(data?.error || 'Advertising update failed. Please retry.');
      setMessage(data.message);
      onSuccess();
    } catch (reason) {
      setMessage('');
      setError(reason instanceof Error ? reason.message : 'Advertising update failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-5">
      <h2 className="text-lg font-semibold">Advertising data</h2>
      <p className="text-sm text-muted-foreground">Sync Google Ads or import a CSV manually. Report filters don’t limit these updates. Synced rows take priority.</p>
      <p className="text-sm text-muted-foreground">
        <a className="text-primary underline underline-offset-2" download="campaigns.csv" href={`data:text/csv;charset=utf-8,${encodeURIComponent(csvHeader + '\n')}`}>Download CSV template</a>
        {' · '}One row per campaign per day (YYYY-MM-DD). Enter spend in millionths of a currency unit. Upload limit: 2 MiB including JSON.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button className={button} disabled={busy} onClick={() => update('sync')}>Sync now</button>
        <input aria-label="Advertising CSV file" type="file" accept=".csv,text/csv" disabled={busy}
          className="min-w-0 max-w-full text-sm file:mr-3 file:rounded-lg file:bg-secondary file:px-3 file:py-2 file:text-foreground"
          onChange={event => setFile(event.target.files?.[0])} />
        <button className={button} disabled={busy || !file} onClick={() => update('import')}>Import CSV</button>
      </div>
      <p role="status" className="text-sm empty:hidden">{message}</p>
      {error && <p role="alert" className="text-sm font-medium">{error}</p>}
    </section>
  );
}
