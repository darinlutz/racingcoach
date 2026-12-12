'use client';

import { useEffect, useState } from 'react';
import type { MarketingReport } from '@/lib/marketing/reportTypes';
import AdsControls from './AdsControls';
import ReportPanel from './ReportPanel';

const views = {
  overview: 'Overview', campaigns: 'Campaign Performance', funnel: 'Acquisition Funnel',
  customers: 'Customer Attribution', revenue: 'Revenue & ROI', geography: 'Geographic Performance',
  events: 'Conversion Events', configuration: 'Configuration',
};
const dimensions = {
  campaign: 'Campaign', country: 'Country', source: 'Source', tier: 'Tier', simulator: 'Simulator', currency: 'Currency',
};
const field = 'mt-1 block min-h-10 w-full min-w-0 rounded-lg border border-border bg-card px-2 text-sm text-foreground';
const button = 'rounded-lg border border-border px-3 py-2 text-sm font-medium hover:border-primary';

function period(today: string, days: number) {
  const start = new Date(today);
  start.setUTCDate(start.getUTCDate() - days + 1);
  return { from: start.toISOString().slice(0, 10), to: today };
}

type Result = { request: URLSearchParams; data?: MarketingReport; error?: string };

export default function MarketingDashboard({ today, csvHeader }: { today: string; csvHeader: string }) {
  const [view, setView] = useState('overview');
  const [preset, setPreset] = useState('30');
  const [dates, setDates] = useState(() => period(today, 30));
  const [filters, setFilters] = useState<Record<string, string>>({ currency: 'USD' });
  const [request, setRequest] = useState(() => new URLSearchParams({ ...dates, ...filters }));
  const [result, setResult] = useState<Result>();
  const [options, setOptions] = useState<MarketingReport['filters']>({});
  const loading = request !== result?.request;
  const refresh = () => setRequest(current => new URLSearchParams(current));

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/admin/marketing?${request}`, { signal: controller.signal, cache: 'no-store' });
        if (!response.ok) throw new Error((await response.json().catch(() => null))?.error || 'Could not load the report.');
        const data: MarketingReport = await response.json();
        if (!controller.signal.aborted) {
          setOptions(data.filters);
          setResult({ request, data });
        }
      } catch (error) {
        if (!controller.signal.aborted) setResult({ request, error: error instanceof Error ? error.message : 'Report unavailable.' });
      }
    }
    void load();
    return () => controller.abort();
  }, [request]);

  return (
    <div className="mt-6 space-y-5">
      <form className="space-y-4 rounded-xl border border-border bg-secondary p-4" onSubmit={(event) => {
        event.preventDefault();
        setRequest(new URLSearchParams({ ...dates, ...filters }));
      }}>
        <div className="flex flex-wrap items-end gap-3 text-xs text-muted-foreground">
          <label className="grow">Date range · UTC, inclusive
            <select className={field} value={preset} onChange={(event) => {
              const value = event.target.value;
              setPreset(value);
              if (value !== 'custom') setDates(period(today, Number(value)));
            }}>
              {[1, 7, 30, 90].map(days => <option key={days} value={days}>{days === 1 ? 'Today' : `Last ${days} days`}</option>)}
              <option value="custom">Custom</option>
            </select>
          </label>
          {(['from', 'to'] as const).map(key => (
            <label key={key} className="min-w-0 grow">{key === 'from' ? 'From' : 'To'}
              <input type="date" required className={field} value={dates[key]} max={key === 'from' ? dates.to : today}
                onChange={event => { setPreset('custom'); setDates({ ...dates, [key]: event.target.value }); }} />
            </label>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {Object.entries(dimensions).map(([key, label]) => (
            <label key={key} className="min-w-0 text-xs text-muted-foreground">{label}
              <select value={filters[key] || ''} className={field} onChange={event => setFilters({ ...filters, [key]: event.target.value })}>
                {key !== 'currency' && <option value="">All</option>}
                {[...new Set([...(options[key] || []), filters[key], key === 'currency' ? 'USD' : ''])].filter(Boolean).map(value => (
                  <option key={value} value={value}>{value}</option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className={`${button} bg-primary text-primary-foreground`}>Apply filters</button>
          <button type="button" className={button} onClick={() => {
            const range = period(today, 30);
            setPreset('30'); setDates(range); setFilters({ currency: 'USD' });
            setRequest(new URLSearchParams({ ...range, currency: 'USD' }));
          }}>Reset</button>
          <span className="ml-auto text-xs text-muted-foreground">Report: {[...request.values()].filter(Boolean).join(' · ')}</span>
        </div>
      </form>
      <nav aria-label="Marketing reports" className="flex flex-wrap gap-2">
        {Object.entries(views).map(([key, label]) => (
          <button key={key} aria-pressed={view === key} onClick={() => setView(key)}
            className={`${button} aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-primary`}>{label}</button>
        ))}
      </nav>
      <div hidden={view !== 'configuration'}><AdsControls csvHeader={csvHeader} onSuccess={refresh} /></div>
      {loading ? <p role="status" className="py-8 text-center text-muted-foreground">Loading marketing report…</p>
        : result.error ? <div role="alert">{result.error} <button className={button} onClick={refresh}>Retry</button></div>
        : result.data && <ReportPanel view={view} title={views[view as keyof typeof views]} report={result.data} />}
    </div>
  );
}
