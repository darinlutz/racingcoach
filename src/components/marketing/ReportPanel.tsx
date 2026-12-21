import type { MarketingReport } from '@/lib/marketing/reportTypes';

const card = 'rounded-xl border border-border bg-card';
const caption = 'text-sm text-muted-foreground';
const percent = (value: number | null) => value === null ? '—' : `${Number(value.toFixed(2))}%`;

function Funnel({ stages }: { stages: MarketingReport['funnel'] }) {
  return (
    <div className={`${card} p-5`}>
      <p className={caption}>Ad impressions and clicks are aggregate totals, not identified people. Attributable stages use recorded site activity. A dash means unavailable, not zero.</p>
      <ol className="mt-3 divide-y divide-border">
        {stages.map(stage => (
          <li key={stage.label} className="grid items-center gap-3 py-4 md:grid-cols-2">
            <div>
              <div className="flex justify-between gap-3 font-semibold">
                <span>{stage.label}</span><span className="tabular-nums">{stage.count?.toLocaleString('en-US') ?? '—'}</span>
              </div>
              <p className={`mt-1 ${caption}`}>{stage.detail}</p>
            </div>
            <div className="md:pl-8">
              <div className="flex flex-wrap justify-between gap-2 text-xs tabular-nums">
                <span>Conversion {percent(stage.conversion)}</span>
                <span className="text-muted-foreground">Abandonment {percent(stage.abandonment)}</span>
              </div>
              {stage.conversion !== null && (
                <div aria-hidden="true" className="mt-2 h-2 overflow-hidden rounded-full bg-secondary">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${stage.conversion}%` }} />
                </div>
              )}
            </div>
          </li>
        ))}
      </ol>
      {!stages.length && <p className="py-4">No stages available for these filters.</p>}
    </div>
  );
}

function ReportTable({ title, table }: { title: string; table: MarketingReport['tables'][string] }) {
  if (!table) return <p role="status">This report is unavailable.</p>;
  return (
    <div className={`${card} overflow-hidden`}>
      {table.note && <p className={`p-4 ${caption}`}>{table.note}</p>}
      {table.rows.length ? (
        <div className="overflow-x-auto focus-visible:outline-primary" tabIndex={0} role="region" aria-label={`${title} data`}>
          <table className="w-full text-left text-sm tabular-nums">
            <caption className="sr-only">{title}</caption>
            <thead className="bg-secondary text-xs text-muted-foreground">
              <tr>{table.columns.map((name, index) => <th className="whitespace-nowrap px-4 py-3" scope="col" key={index}>{name}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-border">
              {table.rows.map((row, index) => (
                <tr key={index} className="hover:bg-secondary/60">
                  {row.map((value, column) => <td key={column} className="max-w-xs break-words px-4 py-3 first:font-medium">{value}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="p-6 text-center">No records match these filters. Try a wider date range or reset the filters.</p>}
    </div>
  );
}

export default function ReportPanel({ report, view, title }: { report: MarketingReport; view: string; title: string }) {
  return (
    <section aria-label={title} className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{title}</h2>
        {view !== 'configuration' && (
          <details className={`${caption} max-w-xl`}>
            <summary className="cursor-pointer text-primary">Metric definitions</summary>
            <dl className="mt-2 space-y-1">
              <div><dt className="inline font-semibold">CAC: </dt><dd className="inline">Cost to acquire a customer.</dd></div>
              <div><dt className="inline font-semibold">ROAS: </dt><dd className="inline">Attributed revenue divided by advertising spend.</dd></div>
              <div><dt className="inline font-semibold">ROI: </dt><dd className="inline">Return after costs as a percentage of investment.</dd></div>
              <div><dt className="inline font-semibold">Attribution: </dt><dd className="inline">Credit assigned to a recorded source, not proof that an ad caused a purchase.</dd></div>
            </dl>
          </details>
        )}
      </div>
      {view === 'overview' ? (
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {report.overview.map(metric => (
            <div key={metric.label} className={`${card} p-4`}>
              <dt className="text-sm font-medium">{metric.label}</dt>
              <dd className="my-2 break-words font-display text-2xl font-bold tabular-nums text-primary">{metric.value}</dd>
              <dd className={caption}>{metric.detail}</dd>
            </div>
          ))}
          {!report.overview.length && <div><dt>Overview unavailable</dt><dd className={caption}>Try a wider date range.</dd></div>}
        </dl>
      ) : view === 'funnel' ? <Funnel stages={report.funnel} />
        : view === 'configuration' ? (
          <dl className={`${card} divide-y divide-border px-5`}>
            {Object.entries(report.configuration).map(([label, value]) => (
              <div key={label} className="grid gap-1 py-4 text-sm md:grid-cols-3">
                <dt className="font-medium">{label}</dt><dd className="break-words text-muted-foreground md:col-span-2">{value}</dd>
              </div>
            ))}
          </dl>
        ) : <ReportTable title={title} table={report.tables[view]} />}
    </section>
  );
}
