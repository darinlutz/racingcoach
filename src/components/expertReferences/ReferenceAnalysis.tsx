'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import type { BrakingZone } from '@/lib/expertReferences/features';
import type { ChartSeries, LineSeries, ReferenceSummary } from '@/lib/expertReferences/normalize';
import type { ReferenceSetupView, ReferenceView } from '@/lib/expertReferences/store';
import { keyLabel } from '@/lib/setupYaml';
import ConditionsComparison from './ConditionsComparison';
import { ConditionsView } from './ConditionsEditor';
import ReferenceCharts, { ReferenceLine } from './ReferenceCharts';
import { ChannelsList, ChecksList, SummaryGrid, ZonesTable } from './ReferenceDetails';
import { api, Badge, errorText, fmtDate, formatLapTime, inputClass, Panel } from './shared';

// Reference Analysis (docs/expert-references.md): one reference's telemetry, braking zones, checks, conditions and
// provenance, or two compared by distance from the line, with their conditions compared field by field. Measured
// differences only: nothing corrects a lap time for the conditions.

type Analysis = {
  reference: ReferenceView;
  summary: ReferenceSummary;
  zones: BrakingZone[];
  chart: ChartSeries;
  line: LineSeries;
  // The lap's setup, when its provider gave it (VRS's getCarSetups)
  setup: ReferenceSetupView | null;
  channels: { canonical: string; providerChannel: string; unit: string; kind: string; validation: 'validated' | 'observed' | 'unverified' }[];
};

function useAnalysis(id: string | null) {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.expertReferences;
  const [state, setState] = useState<{ id: string; data: Analysis | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!id) return;
    let live = true;
    void api<Analysis>(`/api/admin/expert-references/${id}/analysis`).then((result) => {
      if (live) setState({ id, data: result.ok ? result.data : null, error: result.ok ? null : errorText(t, fmt, result) });
    });
    return () => {
      live = false;
    };
  }, [id, t, fmt]);
  if (!id) return { data: null, error: null, loading: false };
  if (state?.id !== id) return { data: null, error: null, loading: true };
  return { data: state.data, error: state.error, loading: false };
}

export default function ReferenceAnalysis({
  references,
  selection,
  onSelect,
}: {
  references: ReferenceView[];
  selection: { a: string | null; b: string | null };
  onSelect: (s: { a: string | null; b: string | null }) => void;
}) {
  const { t: dictionary, locale } = useLanguage();
  const t = dictionary.expertReferences;
  const ta = t.analysis;
  const a = useAnalysis(selection.a);
  const b = useAnalysis(selection.b);
  const label = (r: ReferenceView) => `${r.expertDriverName} · ${r.carName} · ${r.trackName} · ${formatLapTime(r.lapTimeMs)}`;

  const picker = (value: string | null, onChange: (id: string | null) => void, title: string, optional: boolean) => (
    <label className="text-sm">
      <span className="text-foreground">{title}</span>
      <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} className={`${inputClass} mt-1`}>
        <option value="">{optional ? '—' : ta.noneSelected}</option>
        {references.map((r) => (
          <option key={r.id} value={r.id}>
            {label(r)}
          </option>
        ))}
      </select>
    </label>
  );

  const ref = a.data?.reference;
  const other = b.data?.reference;
  const mismatch = ref && other && (ref.trackId !== other.trackId || ref.carId !== other.carId);

  return (
    <div className="space-y-4">
      <div className="grid gap-3 md:grid-cols-2">
        {picker(selection.a, (id) => onSelect({ ...selection, a: id }), ta.pick, false)}
        {picker(selection.b, (id) => onSelect({ ...selection, b: id }), ta.pickCompare, true)}
      </div>
      {!selection.a && <p className="rounded-xl border border-dashed border-border p-8 text-center text-muted-foreground">{ta.noneSelected}</p>}
      {(a.loading || b.loading) && <Loader2 className="h-6 w-6 animate-spin text-primary" />}
      {(a.error || b.error) && <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-600">{a.error ?? b.error}</div>}

      {a.data && ref && (
        <>
          <Panel title={`${ta.overview}: ${ref.expertDriverName}`} actions={<Badge kind={ref.validationStatus}>{t.status[ref.validationStatus as keyof typeof t.status]}</Badge>}>
            <p className="mb-3 text-sm text-muted-foreground">
              {ref.carName} · {ref.trackName} · {ref.simulator}
            </p>
            <SummaryGrid summary={a.data.summary} lapTimeText={formatLapTime(ref.lapTimeMs)} />
            {b.data && other && (
              <div className="mt-3">
                <p className="mb-2 text-sm text-red-500">
                  {ta.pickCompare}: {label(other)}
                </p>
                <SummaryGrid summary={b.data.summary} lapTimeText={formatLapTime(other.lapTimeMs)} />
              </div>
            )}
          </Panel>

          {b.data && (
            <p className={`text-sm ${mismatch ? 'text-amber-600' : 'text-muted-foreground'}`}>{mismatch ? ta.differentTrack : ta.compareNote}</p>
          )}

          <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
            <Panel title={t.tabs.analysis}>
              <ReferenceCharts
                laps={[
                  { label: ref.expertDriverName, series: a.data.chart, line: a.data.line },
                  ...(b.data && other ? [{ label: other.expertDriverName, series: b.data.chart, line: b.data.line }] : []),
                ]}
              />
            </Panel>
            <div className="space-y-4">
              <Panel title={t.charts.line}>
                <ReferenceLine lines={[a.data.line, ...(b.data ? [b.data.line] : [])]} labels={[ref.expertDriverName, other?.expertDriverName ?? '']} />
              </Panel>
              <Panel title={t.importer.conditionsTitle}>
                {other ? (
                  <ConditionsComparison reference={ref.conditions} other={other.conditions} />
                ) : (
                  <ConditionsView conditions={ref.conditions} />
                )}
              </Panel>
            </div>
          </div>

          {a.data.setup && <SetupPanel setup={a.data.setup} />}

          <Panel title={t.importer.zonesTitle}>
            <ZonesTable zones={a.data.zones} compare={b.data?.zones ?? null} />
          </Panel>

          <div className="grid gap-4 xl:grid-cols-2">
            <Panel title={t.importer.checksTitle}>
              <ChecksList checks={ref.validation.checks ?? []} />
            </Panel>
            <div className="space-y-4">
              <Panel title={t.importer.channelsTitle}>
                <ChannelsList channels={a.data.channels} missing={a.data.summary.missingChannels} unknown={[]} />
              </Panel>
              <Panel title={ta.provenance}>
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  {(
                    [
                      [ta.provenanceFields.provider, ref.providerId.toUpperCase()],
                      [ta.provenanceFields.decoder, ref.decoderVersion],
                      [ta.provenanceFields.dataset, ref.datasetKey],
                      [ta.provenanceFields.imported, fmtDate(ref.importedAt, locale)],
                      [ta.provenanceFields.owner, ref.ownerName ?? '—'],
                      [ta.provenanceFields.source, ref.sourceUrl ?? '—'],
                      [ta.provenanceFields.identifiers, ((ref.sourceIdentifiers?.tokens as string[] | undefined) ?? []).join(' · ') || '—'],
                      [ta.provenanceFields.permission, `${ta.permissionScope[ref.permissionScope as keyof typeof ta.permissionScope] ?? ref.permissionScope}${ref.permissionNotes ? ` · ${ref.permissionNotes}` : ''}`],
                      [ta.provenanceFields.redistribution, t.redistribution[ref.redistribution as keyof typeof t.redistribution] ?? ref.redistribution],
                      [ta.provenanceFields.hash, `${ref.contentHash.slice(0, 16)}…`],
                    ] as [string, string][]
                  ).map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-muted-foreground">{k}</dt>
                      <dd className="break-all text-foreground">{v}</dd>
                    </div>
                  ))}
                </dl>
              </Panel>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

// The lap's setup as iRacing's garage writes it, by garage tab and box; values exactly as recorded
function SetupPanel({ setup }: { setup: ReferenceSetupView }) {
  const { t: dictionary, fmt } = useLanguage();
  const ta = dictionary.expertReferences.analysis;
  const sections = new Map<string, ReferenceSetupView['parameters']>();
  for (const p of setup.parameters) sections.set(p.section, [...(sections.get(p.section) ?? []), p]);
  return (
    <Panel title={`${ta.setupTitle}: ${setup.name}`}>
      <p className="mb-3 text-sm text-muted-foreground">{fmt(ta.setupHelp, { name: setup.name })}</p>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {[...sections].map(([section, parameters]) => (
          <div key={section}>
            <h4 className="mb-1 font-display text-sm font-bold uppercase tracking-wider text-foreground">{keyLabel(section)}</h4>
            <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-sm">
              {parameters.map((p) => (
                <div key={p.path} className="contents">
                  <dt className="text-muted-foreground">
                    {[p.group && p.group !== section ? keyLabel(p.group) : null, keyLabel(p.key)].filter(Boolean).join(' · ')}
                    {p.inCar && <span className="ml-1 text-xs text-primary">({ta.setupInCar})</span>}
                    {p.kind === 'reading' && <span className="ml-1 text-xs">({ta.setupReading})</span>}
                  </dt>
                  <dd className="text-right tabular-nums text-foreground">{p.raw}</dd>
                </div>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </Panel>
  );
}
