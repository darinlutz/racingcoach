'use client';

import dynamic from 'next/dynamic';
import RoadVenueReview, { type VenueReference } from './RoadVenueReview';
import { useEffect, useMemo, useRef, useState } from 'react';
import { DEFAULT_TRACK_CATEGORY, TRACK_CATEGORIES } from '@/lib/trackCategories';
import { installCatalog, VIRTUAL_CIRCUITS } from '@/lib/virtualCircuit/registry';
import { registerLandscape, type LandscapeSource } from '@/lib/virtualCircuit/landscape';
import type { UnbuiltStudioTrack } from '@/lib/virtualCircuit/circuitId';
import { ASSET_SIZES, buildCircuit, footprint, type OutlineInput } from '@/lib/virtualCircuit/generate';
import { poseAt, sideSign } from '@/lib/virtualCircuit/centerline';
import { withMeasuredPit, type MeasuredPit } from '@/lib/virtualCircuit/measuredPit';
import { laneWithinRoad, pitEdges, rulesPitRoad, withinRange } from '@/lib/virtualCircuit/pitRoad';
import { curbColorsFor, DEFAULT_CURB_COLORS, type CurbColors } from '@/lib/virtualCircuit/curbColors';
import { DEFAULT_JUMP, dirtSectionsProblem, JUMP_LIMITS, jumpsProblem, withinSection, type DirtSection, type JumpDef } from '@/lib/virtualCircuit/rallycross';
import type { EnvironmentAssetId, PitRoadDef, Side, VirtualCircuitConfig } from '@/lib/virtualCircuit/types';
import { createLiveCarsStore } from './liveCarsStore';
import Link from 'next/link';

const Preview = dynamic(() => import('./VirtualCircuitTab'), { ssr: false });
const api = '/api/admin/track-studio';
type Proposal = {
  config: VirtualCircuitConfig; corners: number; elevation: boolean; curbs: number; runoff: number; barriers: number;
  plan: { featureCorners: number[]; angle: string; asset: string; pitSource: 'local' | 'rules' | null };
  pitRoad: PitRoadDef | null;
};
type Snapshot = {
  config: VirtualCircuitConfig; expected: number; measuredPit?: MeasuredPit | null;
  history: { factory?: string; revision: number; status: string; created_at: string }[];
};
const button = 'rounded-md border border-border bg-secondary px-3 py-2 font-semibold hover:text-primary disabled:opacity-40';
const input = 'block w-full rounded-md border border-border bg-background px-2 py-1.5 text-foreground';
const panel = 'space-y-3 rounded-xl border border-border bg-card p-4';
const sides: Side[] = ['left', 'right', 'inside', 'outside'];

async function snapshot(url: string, init?: RequestInit): Promise<Snapshot> {
  const response = await fetch(url, init);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? 'Unable to load the layout');
  return data;
}

function NumberField({ label, value, change, min, max, step = 0.1 }: {
  label: string; value: number; change: (value: number) => void; min: number; max: number; step?: number;
}) {
  return <label>{label}<input className={input} type="number" value={value} min={min} max={max} step={step}
    onChange={event => { if (Number.isFinite(event.target.valueAsNumber)) change(Math.min(max, Math.max(min, event.target.valueAsNumber))); }} /></label>;
}

function Choice<Value extends string>({ label, value, options, change }: {
  label: string; value: Value; options: readonly Value[]; change: (value: Value) => void;
}) {
  return <label>{label}<select className={input} value={value} onChange={event => change(event.target.value as Value)}>
    {options.map(option => <option key={option}>{option}</option>)}
  </select></label>;
}

type CatalogEntry = { config: VirtualCircuitConfig; landscape: LandscapeSource };

export default function TrackStudio({ publishedIds, categories, references, unbuilt: initialUnbuilt = [], catalog: initialCatalog = [] }: {
  references: VenueReference[];
  publishedIds: string[]; categories: Record<string, string>;
  unbuilt?: UnbuiltStudioTrack[];
  catalog?: CatalogEntry[];
}) {
  const [published, setPublished] = useState(() => new Set(publishedIds));
  const [built, setBuilt] = useState<VirtualCircuitConfig[]>(() => initialCatalog.map(row => row.config));
  const [pending, setPending] = useState(initialUnbuilt);
  const unsavedRef = useRef(false);
  const canLeave = () => !unsavedRef.current || confirm('Discard unsaved layout changes?');
  const [category, setCategory] = useState('All');
  const [showPublished, setShowPublished] = useState(true);
  const [showUnpublished, setShowUnpublished] = useState(true);
  const circuits = useMemo(() => [...VIRTUAL_CIRCUITS, ...built], [built]);
  const [id, setId] = useState(VIRTUAL_CIRCUITS[0].id);
  useEffect(() => {
    installCatalog(built, true);
    for (const row of initialCatalog) registerLandscape(row.config.id, row.landscape);
  }, [built, initialCatalog]);
  const matches = (circuit: VirtualCircuitConfig, type: string, live: boolean, unpublished: boolean) =>
    (type === 'All' || (categories[circuit.trackKeys[0]] ?? DEFAULT_TRACK_CATEGORY) === type) &&
    (published.has(circuit.id) ? live : unpublished);
  const visibleCircuits = circuits.filter(c => matches(c, category, showPublished, showUnpublished));
  const visibleUnbuilt = showUnpublished
    ? pending.filter(track => category === 'All' || track.category === category)
    : [];
  // Built and not-yet-built layouts together, in alphabetical order
  const circuitOptions = [
    ...visibleCircuits.map(base => ({ id: base.id, name: base.name, label: `${base.name} · ${published.has(base.id) ? 'Published' : 'Unpublished'}` })),
    ...visibleUnbuilt.map(track => ({ id: track.id, name: track.name, label: `${track.name} · No Track Yet` })),
  ].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
  // The circuit picked, or, when the filters hide it, the first one they show (what the picker shows too), so the
  // editor opens on it rather than saying nothing matches
  const selectedId = circuitOptions.some(option => option.id === id) ? id : circuitOptions[0]?.id;
  const selectedCircuit = visibleCircuits.find(circuit => circuit.id === selectedId);
  const selectedUnbuilt = visibleUnbuilt.find(track => track.id === selectedId);
  function filter(type: string, live: boolean, unpublished: boolean) {
    const current = selectedCircuit;
    if (current && !matches(current, type, live, unpublished) && !canLeave()) return;
    // The picked circuit is kept (not the first one a filter showed in its place), so it's back when the filters show it
    setCategory(type);
    setShowPublished(live);
    setShowUnpublished(unpublished);
  }
  return <div className="space-y-4 text-sm">
    <div className="flex flex-wrap gap-x-10 gap-y-3 rounded-xl border border-border bg-card p-4">
      <fieldset>
        <legend className="mb-2 font-semibold">Track type</legend>
        <div className="flex flex-wrap gap-4">
          {['All', ...TRACK_CATEGORIES].map(type => <label key={type} className="flex items-center gap-2">
            <input type="radio" name="track-type" checked={category === type} onChange={() => filter(type, showPublished, showUnpublished)} />{type}
          </label>)}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-2 font-semibold">Publication status</legend>
        <div className="flex flex-wrap gap-4">
          <label className="flex items-center gap-2"><input type="checkbox" checked={showPublished} onChange={e => filter(category, e.target.checked, showUnpublished)} />Published</label>
          <label className="flex items-center gap-2"><input type="checkbox" checked={showUnpublished} onChange={e => filter(category, showPublished, e.target.checked)} />Unpublished</label>
        </div>
      </fieldset>
    </div>
    {showUnpublished && (category === 'All' || category === 'Road Course') && references.length > 0 &&
      <RoadVenueReview references={references} />}
    {selectedId ? <>
      <label className="block max-w-lg">Circuit<select className={input} value={selectedId} onChange={event => { if (canLeave()) setId(event.target.value); }}>
        {circuitOptions.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select></label>
      {selectedUnbuilt ? <BuildTrackPanel track={selectedUnbuilt} onBuilt={(config, landscape) => {
        registerLandscape(config.id, landscape);
        setBuilt(previous => [...previous.filter(item => item.id !== config.id), config]);
        setPending(previous => previous.filter(item => item.id !== config.id));
        setId(config.id);
      }} /> : selectedCircuit ? <LayoutEditor unsavedRef={unsavedRef} key={selectedCircuit.id} base={selectedCircuit}
        oval={categories[selectedCircuit.trackKeys[0]] === 'Oval'} rallycross={(categories[selectedCircuit.trackKeys[0]] ?? '') === 'Rallycross'} onPublish={() => {
        setPublished(previous => new Set(previous).add(selectedCircuit.id));
        setShowPublished(true);
        setId(selectedCircuit.id);
      }} /> : <p role="status">No circuits match these filters.</p>}
    </> : <p role="status">No circuits match these filters.</p>}
  </div>;
}

function BuildTrackPanel({ track, onBuilt }: {
  track: UnbuiltStudioTrack;
  onBuilt: (config: VirtualCircuitConfig, landscape: LandscapeSource) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function build() {
    if (!confirm(`Build ${track.name}? This downloads satellite imagery if this venue is not already photographed, then places pit lane, curbs, bridges and grandstands once. You can still edit the draft in Track Studio afterwards.`)) return;
    setBusy(true);
    setMessage('Building track…');
    try {
      const response = await fetch(`${api}/build`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: track.key }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'Build failed');
      onBuilt(result.config, result.landscape);
      setMessage(result.downloaded
        ? 'Track built. Satellite imagery downloaded for this venue.'
        : result.sharedFrom
          ? 'Track built using this venue’s existing aerials.'
          : 'Track built.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Build failed');
    } finally { setBusy(false); }
  }
  return <div className={panel}>
    <p>This layout has an approved racing line and 3D cameras, but no Virtual Circuit yet. Build Track is a one-time pass: it uses existing venue aerials when they already cover the outline, otherwise it downloads Esri imagery and elevation, then places pit road, curbs, barriers, bridges and grandstands for review.</p>
    <button className={`${button} text-primary`} disabled={busy} onClick={() => void build()}>Build Track</button>
    {message && <p role="status" className="text-primary">{message}</p>}
  </div>;
}

function LayoutEditor({ base, onPublish, unsavedRef, oval, rallycross = false }: { unsavedRef: React.RefObject<boolean>; base: VirtualCircuitConfig; onPublish: () => void; oval: boolean; rallycross?: boolean }) {
  const [store] = useState(createLiveCarsStore);
  const [saved, setSaved] = useState<Snapshot>();
  const [config, setConfig] = useState(base);
  const [outline, setOutline] = useState<OutlineInput>();
  const [message, setMessage] = useState('Loading layout…');
  const [busy, setBusy] = useState(false);
  const [comparison, setComparison] = useState<{ after: number; revision: number }>();
  const compareRevision = saved && comparison?.after === saved.expected ? comparison.revision : (saved?.expected ?? 1) - 1;
  const [before, setBefore] = useState<VirtualCircuitConfig | null>(null);
  const [newer, setNewer] = useState<Snapshot | null>(null);
  const [preview, setPreview] = useState(false);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [selected, select] = useState(0);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [pct, setPct] = useState(0);
  const [asset, setAsset] = useState<EnvironmentAssetId>('grandstand');
  const [tool, setTool] = useState<'Venue' | 'Road' | 'Pit road' | 'Sections' | 'Rallycross' | 'Landscape'>('Venue');
  // Rallycross layouts get dirt sections and jumps (rallycross.ts); any layout already holding them shows the tool too
  const showRallycross = rallycross || !!config.dirtSections?.length || !!config.jumps?.length;
  const [redrawPit, setRedrawPit] = useState(!base.pitRoad);
  const dirty = saved && config !== saved.config;
  useEffect(() => {
    unsavedRef.current = !!dirty;
    return () => { unsavedRef.current = false; };
  }, [dirty, unsavedRef]);
  const object = config.objects[selected];
  const pit = config.pitRoad;
  const build = useMemo(() => outline ? buildCircuit(config, outline, 'medium') : null, [config, outline]);
  const bounds = build?.line.bounds;
  const cursor = build && poseAt(build.line, pct);
  const update = (patch: Partial<VirtualCircuitConfig>) => {
    setProposal(null);
    setConfig({ ...config, ...patch, status: 'draft' });
    setMessage('Unsaved changes');
  };
  useEffect(() => {
    let active = true;
    Promise.all([snapshot(`${api}?id=${base.id}`), fetch(`/api/live/outline?key=${encodeURIComponent(base.trackKeys[0])}`).then(response => response.json())])
      .then(([data, result]) => {
        if (!active) return;
        setSaved(data);
        const measured = data.config.status === 'draft' && data.config.pitRoad && data.config.pitRoad.provenance !== 'measured' && data.measuredPit
          ? withMeasuredPit(data.config.pitRoad, data.measuredPit)
          : null;
        setConfig(measured ? { ...data.config, pitRoad: measured, status: 'draft' } : data.config);
        const track = result.track;
        if (track?.outline?.kind === 'latlon' && !track.approximate) {
          setOutline(track.outline);
          setMessage(measured ? 'Pit road and pit lane filled from a driven lap. Save the draft to keep them.' : '');
        } else setMessage('No exact outline. Drafts can be saved, but preview and publication need Track Data.');
      }).catch(() => { if (active) setMessage('Unable to load Track Studio. Reload to retry.'); });
    return () => { active = false; };
  }, [base]);

  // Keep an open Studio in sync with approvals without ever replacing local edits.
  useEffect(() => {
    if (!saved || busy || base.id !== 'road-atlanta-full') return;
    let active = true;
    let pending = false;
    async function refresh() {
      if (document.hidden || pending || !saved) return;
      pending = true;
      try {
        const data = await snapshot(`${api}?id=${base.id}`);
        if (!active || data.expected <= saved.expected) return;
        if (dirty || proposal || unsavedRef.current) {
          setNewer(data);
          return;
        }
        setBefore(null);
        setNewer(null);
        setSaved(data);
        setConfig(data.config);
        select(0);
        setMessage(`Loaded revision ${data.expected} · ${data.config.status}`);
      } catch { /* Keep the current preview and retry on the next refresh. */ }
      finally { pending = false; }
    }
    const timer = window.setInterval(refresh, 10000);
    window.addEventListener('focus', refresh);
    return () => { active = false; clearInterval(timer); window.removeEventListener('focus', refresh); };
  }, [saved, busy, dirty, proposal, base.id, unsavedRef]);

  async function comparePrevious() {
    if (!saved?.expected) return;
    setBusy(true);
    try {
      const revision = compareRevision;
      const previous = revision ? (await snapshot(`${api}?id=${base.id}&revision=${revision}`)).config : base;
      setBefore(previous);
    } catch { setMessage('Could not load the previous revision.'); }
    finally { setBusy(false); }
  }

  async function save(action: 'save' | 'validate' | 'publish') {
    if (!saved || (action === 'publish' && !confirm(`Publish validated revision ${saved.expected} to Live Racing?`))) return;
    setBusy(true);
    setProposal(null);
    setMessage('Checking layout…');
    try {
      const data = await snapshot(api, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, expected: saved.expected, id: base.id, config }) });
      setConfig(data.config);
      setSaved(data);
      if (action === 'publish') onPublish();
      setMessage(`Revision ${data.expected} · ${data.config.status}`);
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Save failed'); }
    finally { setBusy(false); }
  }

  async function restore(revision: number) {
    if (dirty && !confirm('Discard unsaved changes?')) return;
    setBusy(true);
    setProposal(null);
    try {
      const source = revision ? (await snapshot(`${api}?id=${base.id}&revision=${revision}`)).config : base;
      setConfig({ ...source, status: 'draft' });
      select(0);
      setMessage('Restored locally. Validate before publishing.');
    } catch { setMessage('Restore failed'); }
    finally { setBusy(false); }
  }

  async function propose(mode: 'local' | 'rules') {
    setBusy(true);
    setProposal(null);
    setMessage(mode === 'local' ? 'Requesting a local AI proposal…' : 'Generating a geometry-only proposal…');
    try {
      const response = await fetch(`${api}/propose`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: base.id, config, mode, pit: redrawPit }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'Proposal failed');
      setProposal(result);
      setMessage('All four quality checks passed. No changes saved.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Builder unavailable'); }
    finally { setBusy(false); }
  }

  const editObject = (patch: Partial<typeof object>) => update({ objects: config.objects.map((item, index) => index === selected ? { ...item, ...patch } : item) });
  const anchor = object && 'pct' in object.at ? object.at : null;
  const section = { from: pct, to: Number(((pct + 0.02) % 1).toFixed(5)), side: 'right', provenance: 'provisional' } as const;
  const lap = (value: number, change: (value: number) => void, label = 'Lap %') => <NumberField label={label} value={Number((value * 100).toFixed(3))} min={0} max={100} step={0.1} change={next => change(next / 100)} />;
  return <div className="space-y-3">
    {newer && <div role="alert" className={panel}>
      Revision {newer.expected} is available. Your local edits are still open.{' '}
      <button className={button} disabled={busy} onClick={() => {
        if (!confirm('Discard local edits and load the latest revision?')) return;
        setConfig(newer.config); setSaved(newer); setNewer(null); setProposal(null); setBefore(null); select(0); setMessage('');
      }}>Load latest revision</button>
    </div>}
    {saved?.history[0]?.factory && <p className={panel}>{saved.history[0].factory}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <strong>{saved?.expected ? `r${saved.expected} · ${saved.config.status}` : 'Built-in layout'}</strong>
      <button className={button} disabled={busy || !!before || !saved} onClick={() => save('save')}>Save draft</button>
      <button className={button} disabled={busy || !!before || !saved || !build} onClick={() => save('validate')}>Validate & save</button>
      <button className={`${button} text-primary`} disabled={busy || !!before || !saved || dirty || saved.config.status !== 'validated'} onClick={() => save('publish')}>Publish</button>
      <select className={`${input} max-w-xs`} aria-label="Restore revision" disabled={busy || !!before || !saved} value="" onChange={event => restore(Number(event.target.value))}>
        <option value="" disabled>Restore as draft…</option><option value="0">Built-in layout</option>
        {saved?.history.map(item => <option key={item.revision} value={item.revision}>r{item.revision} · {item.status} · {new Date(item.created_at).toLocaleString()}</option>)}
      </select>
      <button className={button} disabled={!build || busy} onClick={() => { setBefore(null); setPreview(!preview); }}>{preview ? 'Back to editor' : '3D preview'}</button>
    </div>
    {preview && saved && saved.expected > 0 && !dirty && <div className="flex flex-wrap items-center gap-2">
      <select aria-label="Compare against revision" className={`${input} max-w-xs`} disabled={busy} value={compareRevision}
        onChange={e => { setComparison({ after: saved.expected, revision: Number(e.target.value) }); setBefore(null); }}>
        {saved.history.filter(row => row.revision < saved.expected).map(row => <option key={row.revision} value={row.revision}>
          Compare with r{row.revision} · {row.factory?.split(' · ')[1] ?? row.status}
        </option>)}
        <option value={0}>Compare with built-in layout</option>
      </select>
      <button className={button} aria-pressed={!!before} disabled={busy || !!before} onClick={comparePrevious}>Before · {compareRevision === 0 ? 'Built-in' : `r${compareRevision}`}</button>
      <button className={button} aria-pressed={!before} disabled={busy || !before} onClick={() => setBefore(null)}>After · r{saved.expected}</button>
      <strong>{before ? 'Showing before' : 'Showing after'}</strong>
    </div>}
    <p role="status" className="text-primary">{message}</p>
    {!preview && <details className={panel}>
      <summary className="cursor-pointer font-semibold">AI Track Builder</summary>
      <p>Propose trackside cameras and scenery from the current outline. Generated placements are estimates. Rebuilding replaces builder-generated entries, not manually added entries or the four <Link className="underline" href="/admin/broadcast-cameras" target="_blank">3D Camera Manager</Link> cameras.</p>
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy || !build} onClick={() => propose('local')}>Generate with local AI</button>
        <button className={button} disabled={busy || !build} onClick={() => propose('rules')}>Use geometry rules</button>
        <label className="flex items-center gap-2"><input type="checkbox" checked={redrawPit || !pit} disabled={!pit} onChange={event => setRedrawPit(event.target.checked)} /> Draw pit road and pit lane</label>
      </div>
      {proposal && <div className="space-y-2 border-t border-border pt-3">
        <strong>{proposal.config.builderSource === 'local' ? 'Local AI' : 'Geometry rules'} · provisional layout</strong>
        <p>{proposal.corners} detected corners · {proposal.elevation ? 'Recorded elevation' : 'No recorded elevation'} · {proposal.curbs} curbs · {proposal.runoff} runoff sections · {proposal.barriers} barriers</p>
        <p>{proposal.config.cameras.length} trackside cameras total. Featured corners: {proposal.plan.featureCorners.join(', ')}. Angle: {proposal.plan.angle}. Scenery: {proposal.plan.asset}.</p>
        {proposal.plan.pitSource && proposal.pitRoad && <p>Pit road ({proposal.plan.pitSource === 'local' ? 'drawn by the local AI' : 'geometry rules'}, {proposal.pitRoad.side}): {pctText(proposal.pitRoad.from)} to {pctText(proposal.pitRoad.to)} · pit lane {pctText(proposal.pitRoad.lane.from)} (yellow cone) to {pctText(proposal.pitRoad.lane.to)} (green cone)</p>}
        <div className="flex gap-2"><button className={button} onClick={() => { update(proposal.config); select(0); setTool('Landscape'); }}>Apply to draft</button>
          <button className={button} onClick={() => { setProposal(null); setMessage('Proposal discarded'); }}>Discard</button></div>
      </div>}
    </details>}
    {preview ? <Preview store={store} preview={before ?? config} /> : <fieldset disabled={busy || !!before || !saved} className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_26rem]">
      <div className={panel}>
        <div className="flex flex-wrap justify-between gap-2"><strong>Plan view · north up</strong><span>{build ? `${build.line.length.toFixed(0)} m · ${build.objects.length} objects` : 'Waiting for outline'}</span></div>
        <p>Click the circuit to set the lap cursor. Drag a venue marker to move it along the road. All edits are provisional.</p>
        {build && bounds && cursor && <svg className="w-full touch-none rounded-lg bg-secondary" viewBox={`${bounds.minX - 120} ${-bounds.maxY - 120} ${bounds.maxX - bounds.minX + 240} ${bounds.maxY - bounds.minY + 240}`}
          onPointerCancel={() => { drag.current = null; }} onPointerUp={event => {
            if (busy) return;
            const start = drag.current;
            drag.current = null;
            if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4) return;
            const matrix = event.currentTarget.getScreenCTM();
            if (!matrix) return;
            const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
            const distance = (position: number[]) => Math.hypot(point.x - position[0], point.y + position[1]);
            const nearest = build.line.samples.reduce((best, sample) => distance(sample.position) < distance(best.position) ? sample : best);
            const next = Number(nearest.pct.toFixed(5));
            setPct(next);
            if (start && anchor) editObject({ at: { ...anchor, pct: next } });
          }}>
          <path fill="currentColor" fillRule="evenodd" d={[-1, 1].map(sign => `M${build.line.samples.map(sample => {
            const offset = sign * sample.width / 2;
            return `${sample.position[0] + sample.left[0] * offset},${-sample.position[1] - sample.left[1] * offset}`;
          }).join(' ')}Z`).join(' ')} />
          {(config.dirtSections ?? []).map((section, index) => <polyline key={`dirt-${index}`} fill="none" stroke="#a0703c" strokeOpacity="0.85" strokeWidth={9} strokeLinejoin="round"
            points={build.line.samples.filter(sample => withinSection(sample.pct, section)).map(sample => `${sample.position[0]},${-sample.position[1]}`).join(' ')}><title>Dirt {pctText(section.from)} to {pctText(section.to)}</title></polyline>)}
          {(config.jumps ?? []).map(jump => {
            const at = poseAt(build.line, jump.pct);
            return <g key={jump.id}><title>Jump {jump.height} m at {pctText(jump.pct)}</title>
              <rect x={at.position[0] - 11} y={-at.position[1] - 11} width="22" height="22" transform={`rotate(45 ${at.position[0]} ${-at.position[1]})`} fill="#f97316" stroke="currentColor" strokeWidth="2" /></g>;
          })}
          {build.objects.map(placed => {
            const index = config.objects.findIndex(item => item.id === placed.id);
            if (index < 0) return null;
            return <g key={placed.id} className="cursor-grab" fill={object?.id === placed.id ? 'var(--primary)' : '#518fcb'} onPointerDown={event => {
              if (busy) return;
              drag.current = { x: event.clientX, y: event.clientY };
              select(index); setTool('Venue'); event.currentTarget.ownerSVGElement?.setPointerCapture(event.pointerId);
            }}>
              <title>{placed.id}</title><polygon points={footprint(placed).map(([east,north]) => `${east},${-north}`).join(' ')} />
              <circle cx={placed.position[0]} cy={-placed.position[1]} r="12" />
            </g>;
          })}
          {build.secondaryPit && <PitPlan build={build} pit={build.secondaryPit} />}
          {build.pit && <PitPlan build={build} pit={build.pit} />}
          <circle cx={cursor.position[0]} cy={-cursor.position[1]} r="14" fill="#f59e0b" stroke="currentColor" strokeWidth="3" />
        </svg>}
        <div className="flex items-end gap-4">{lap(pct, setPct, 'Cursor · lap %')}<span>{cursor && `${cursor.position[2].toFixed(1)} m elevation · ${cursor.width.toFixed(1)} m wide`}</span></div>
        {build?.skipped.filter(item => item.reason === 'overlapsTrack' || item.reason === 'outsideTerrain').map(item => <p key={item.id}>{item.id}: {item.reason}</p>)}
      </div>
      <div className={`${panel} max-h-[52rem] overflow-auto`}>
        <Choice label="Editing" value={tool} options={showRallycross ? ['Venue','Road','Pit road','Sections','Rallycross','Landscape'] as const : ['Venue','Road','Pit road','Sections','Landscape'] as const} change={setTool} />
        {tool === 'Venue' && <>
          <Choice label="Asset library" value={asset} options={Object.keys(ASSET_SIZES) as EnvironmentAssetId[]} change={setAsset} />
          <button className={button} onClick={() => {
            select(config.objects.length);
            update({ objects: [...config.objects, { id: `${asset}-${Date.now()}`, asset, at: { pct, side: 'right', offset: 18 }, provenance: 'provisional' }] });
          }}>Place at cursor</button>
          <label>Selected object<select className={input} value={selected} onChange={event => select(Number(event.target.value))}>
            {config.objects.map((item, index) => <option value={index} key={item.id}>{item.id}</option>)}
          </select></label>
          {object && <div className="grid grid-cols-2 gap-3">
            {anchor && <>{lap(anchor.pct, value => editObject({ at: { ...anchor, pct: value } }))}
              <Choice label="Side" value={anchor.side} options={sides} change={side => editObject({ at: { ...anchor, side } })} />
              <NumberField label="Offset (m)" value={anchor.offset} min={0} max={300} change={offset => editObject({ at: { ...anchor, offset } })} /></>}
            <NumberField label="Rotation (°)" value={object.rotation ?? 0} min={-360} max={360} change={rotation => editObject({ rotation })} />
            <NumberField label="Height offset (m)" value={object.elevationOffset ?? 0} min={-10} max={30} change={elevationOffset => editObject({ elevationOffset })} />
            <NumberField label="Uniform scale" value={typeof object.scale === 'number' ? object.scale : 1} min={0.2} max={3} change={scale => editObject({ scale })} />
            <label><input type="checkbox" checked={object.visible !== false} onChange={event => editObject({ visible: event.target.checked })} /> Visible</label>
            <button className={button} onClick={() => { update({ objects: config.objects.filter(item => item !== object) }); select(0); }}>Remove object</button>
          </div>}
        </>}
        {tool === 'Road' && <label><input type="checkbox" checked={!!config.rubberDetail} onChange={event => update({ rubberDetail: event.target.checked })} /> Braking zone rubber</label>}
        {tool === 'Pit road' && <label><input type="checkbox" checked={!!config.pitBoxes} onChange={event => update({ pitBoxes: event.target.checked })} /> Pit box markings</label>}
        {tool === 'Road' && <RoadEditor config={config} update={update} pct={pct} />}
        {tool === 'Pit road' && config.secondaryPitRoad && <details className={panel}>
          <summary>Backstretch pit road</summary>
          <PitEditor oval={oval} secondary config={config} update={update} pct={pct} build={build} />
        </details>}
        {tool === 'Pit road' && <PitEditor oval={oval} config={config} update={update} pct={pct} build={build} />}
        {tool === 'Rallycross' && <RallycrossEditor config={config} update={update} pct={pct} lap={lap} />}
        {tool === 'Sections' && <>
          <p>Additional sections supplement automatic layout. End before start wraps through the finish line.</p>
          <div className="flex flex-wrap gap-2">
            <button className={button} onClick={() => update({ extraCurbs: [...config.extraCurbs ?? [], { ...section, width: 1.2, height: 0.05 }] })}>+ Curb</button>
            <button className={button} onClick={() => update({ extraRunoff: [...config.extraRunoff ?? [], { ...section, outer: 10, surface: 'gravel' }] })}>+ Runoff</button>
            <button className={button} onClick={() => update({ extraBarriers: [...config.extraBarriers ?? [], { ...section, offset: 8, kind: 'armco' }] })}>+ Barrier</button>
          </div>
          {(['extraCurbs','extraRunoff','extraBarriers'] as const).map(key => config[key]?.map((item, index) => {
            const change = (patch: object | null) => update({ [key]: config[key]?.flatMap((entry, row) => row !== index ? [entry] : patch ? [{ ...entry, ...patch }] : []) });
            return <div key={`${key}${index}`} className="grid grid-cols-2 gap-2 border-t border-border pt-2">
              <strong>{key.slice(5)} {index + 1}</strong><button onClick={() => change(null)}>Remove</button>
              {lap(item.from, from => change({ from }), 'From %')}{lap(item.to, to => change({ to }), 'To %')}
              <Choice label="Side" value={item.side} options={sides} change={side => change({ side })} />
              {'kind' in item ? <><Choice label="Barrier" value={item.kind} options={['armco','concrete','tires','fence']} change={kind => change({ kind })} />
                <NumberField label="Offset (m)" value={item.offset} min={0} max={200} change={offset => change({ offset })} /></> :
                'surface' in item ? <><Choice label="Surface" value={item.surface} options={['asphalt','concrete','grass','gravel','dirt']} change={surface => change({ surface })} />
                  <NumberField label="Width (m)" value={item.outer} min={1} max={100} change={outer => change({ outer })} /></> :
                  <><NumberField label="Width (m)" value={item.width ?? 1.2} min={0.1} max={4} change={width => change({ width })} />
                    <NumberField label="Height (m)" step={0.01} value={item.height ?? 0.05} min={0} max={0.25} change={height => change({ height })} /></>}
            </div>;
          }))}
        </>}
        {tool === 'Landscape' && <>
          <NumberField label="Contour detail (0–3)" value={config.terrain.detail ?? 0} min={0} max={3} step={1} change={detail => update({ terrain: { ...config.terrain, detail: Math.round(detail) } })} />
          <NumberField label="Terrain undulation (m)" value={config.terrain.undulation} min={0} max={25} change={undulation => update({ terrain: { ...config.terrain, undulation } })} />
          <NumberField label="Trees per hectare" value={config.vegetation.density} min={0} max={500} change={density => update({ vegetation: { ...config.vegetation, density } })} />
          <NumberField label="Woodland cover (0–1)" value={config.vegetation.cover} min={0} max={1} change={cover => update({ vegetation: { ...config.vegetation, cover } })} />
          <NumberField label="Road clearance (m)" value={config.vegetation.clearance} min={10} max={200} change={clearance => update({ vegetation: { ...config.vegetation, clearance } })} />
          <button className={button} onClick={() => update({ cameras: [...config.cameras, { id: `camera-${Date.now()}`, kind: 'trackside', at: { pct, side: 'right', offset: 8 }, height: 5, provenance: 'provisional' }] })}>+ Trackside camera at cursor</button>
          {config.cameras.map(camera => {
            const change = (patch: Partial<typeof camera>) => update({ cameras: config.cameras.map(item => item === camera ? { ...camera, ...patch } : item) });
            return <div key={camera.id} className="grid grid-cols-2 gap-2">{lap(camera.at.pct, value => change({ at: { ...camera.at, pct: value } }))}
              <Choice label="Side" value={camera.at.side} options={sides} change={side => change({ at: { ...camera.at, side } })} />
              <NumberField label="Height (m)" value={camera.height} min={1} max={100} change={height => change({ height })} />
              <NumberField label="Field of view (°)" value={camera.fov ?? 40} min={10} max={100} change={fov => change({ fov })} />
              <NumberField label="Offset (m)" value={camera.at.offset} min={0} max={300} change={offset => change({ at: { ...camera.at, offset } })} />
              <button onClick={() => update({ cameras: config.cameras.filter(item => item !== camera) })}>Remove camera</button>
            </div>;
          })}
        </>}
      </div>
    </fieldset>}
  </div>;
}

const pctText = (value: number) => `${(value * 100).toFixed(2)}%`;
const lapField = (label: string, value: number, change: (value: number) => void) =>
  <NumberField label={label} value={Number((value * 100).toFixed(3))} min={0} max={100} step={0.1} change={next => change(next / 100)} />;

// Pit road (where it leaves and rejoins the track) and the pit lane inside it (from the yellow cone to the green one)
function PitEditor({ config, update, pct, build, secondary, oval }: {
  oval: boolean;
  secondary?: boolean;
  config: VirtualCircuitConfig; update: (patch: Partial<VirtualCircuitConfig>) => void; pct: number; build: ReturnType<typeof buildCircuit>;
}) {
  const key = secondary ? 'secondaryPitRoad' : 'pitRoad';
  const pit = config[key];
  if (!pit) return <>
    <p>This layout has no pit road yet. Add one round the start/finish straight from the line&apos;s corners, or use the AI Track Builder above.</p>
    <button className={button} disabled={!build} onClick={() => build && update({ pitRoad: rulesPitRoad(build.line, build.corners, config.startFinish.pct) })}>Add pit road</button>
  </>;
  const change = (patch: Partial<PitRoadDef>) => update({ [key]: { ...pit, ...patch } });
  const lane = (patch: Partial<PitRoadDef['lane']>) => change({ lane: { ...pit.lane, ...patch } });
  const atCursor = (label: string, set: () => void) => <button className="self-end text-left underline" onClick={set}>{label} = cursor</button>;
  const ok = laneWithinRoad(pit);
  return <>
    <p>Pit road runs from where it leaves the track to where it rejoins it. The pit lane lies within it, from the yellow cone and line to the green cone and line, with a yellow dotted line down its middle. Moving cars use the half nearest the track; cars stopped in the pit lane sit on the far half. Ranges wrap through the start/finish line when the end is before the start.{pit.provenance === 'measured' ? ' These percentages were measured from a driven pit lap (car position for pit road, OnPitRoad for the cones).' : ''}</p>
    <div className="grid grid-cols-2 gap-2">
      <strong className="col-span-2">Pit road</strong>
      {lapField('Entry · leaves track %', pit.from, from => change({ from }))}{atCursor('Entry', () => change({ from: pct }))}
      {lapField('Exit · rejoins track %', pit.to, to => change({ to }))}{atCursor('Exit', () => change({ to: pct }))}
      <strong className="col-span-2 border-t border-border pt-2">Pit lane</strong>
      {lapField('Start · yellow cone %', pit.lane.from, from => lane({ from }))}{atCursor('Start', () => lane({ from: pct }))}
      {lapField('End · green cone %', pit.lane.to, to => lane({ to }))}{atCursor('End', () => lane({ to: pct }))}
      <strong className="col-span-2 border-t border-border pt-2">Shape</strong>
      <Choice label="Side of the track" value={pit.side} options={sides} change={side => change({ side })} />
      <NumberField label="Width (m)" value={pit.width} min={4} max={30} change={width => change({ width })} />
      {oval && <label><input type="checkbox" checked={!!pit.straight} onChange={event => change({ straight: event.target.checked })} /> Stright Pit</label>}
      {!pit.straight && <NumberField label="Gap from track (m)" value={pit.offset} min={2} max={100} change={offset => change({ offset })} />}
      <NumberField label="Blend at each end (m)" step={1} value={pit.blend} min={10} max={500} change={blend => change({ blend })} />
    </div>
    {!ok && <p className="text-red-400">The pit lane must start after pit road&apos;s entry and end before its exit.</p>}
    {!secondary && !withinRange(config.startFinish.pct, pit) && <p className="text-amber-500">Pit road doesn&apos;t include the start/finish line.</p>}
  </>;
}

// Pit road on the plan view: its surface, the pit lane's dotted middle and the two cones
function PitPlan({ build, pit }: { build: NonNullable<ReturnType<typeof buildCircuit>>; pit: PitRoadDef }) {
  const { line } = build;
  const resolved = sideSign(line, pit.side);
  const at = (sample: (typeof line.samples)[number], offset: number) =>
    `${sample.position[0] + sample.left[0] * resolved * offset},${-sample.position[1] - sample.left[1] * resolved * offset}`;
  const road = line.samples.filter(sample => withinRange(sample.pct, pit));
  const laneSamples = road.filter(sample => withinRange(sample.pct, pit.lane));
  const order = (list: typeof road) => [...list].sort((a, b) => ((a.pct - pit.from + 1) % 1) - ((b.pct - pit.from + 1) % 1));
  const sorted = order(road);
  const edges = sorted.map(sample => pitEdges(line, pit, sample.pct, sample.width));
  const outline = [...sorted.map((sample, k) => at(sample, edges[k][0])), ...sorted.map((sample, k) => at(sample, edges[k][1])).reverse()].join(' ');
  const middle = order(laneSamples).map(sample => {
    const [near, far] = pitEdges(line, pit, sample.pct, sample.width);
    return at(sample, (near + far) / 2);
  }).join(' ');
  return <g pointerEvents="none">
    <polygon points={outline} fill="#64748b" fillOpacity="0.85" />
    <polyline points={middle} fill="none" stroke="#facc15" strokeWidth="3" strokeDasharray="12 12" />
    {build.pitCones.map(cone => <circle key={cone.kind} cx={cone.position[0]} cy={-cone.position[1]} r="9" fill={cone.kind === 'laneStart' ? '#facc15' : '#16a34a'} stroke="#0f172a" strokeWidth="2">
      <title>{cone.kind === 'laneStart' ? 'Pit lane start' : 'Pit lane end'}</title></circle>)}
  </g>;
}

function RoadEditor({ config, update, pct }: { config: VirtualCircuitConfig; update: (patch: Partial<VirtualCircuitConfig>) => void; pct: number }) {
  const widths = typeof config.width === 'number' ? [{ pct: 0, width: config.width }] : config.width;
  const banking = config.banking ?? [];
  const adjustments = config.adjustments ?? [];
  return <>
    <p>Width and banking interpolate between markers. East, north and elevation corrections fade over 60 m on either side. Track Data remains unchanged.</p>
    <label><input type="checkbox" checked={config.edgeLines} onChange={event => update({ edgeLines: event.target.checked })} /> Paint boundary lines</label>
    <CurbColorsEditor config={config} update={update} />
    <div className="flex flex-wrap gap-2">
      <button className={button} onClick={() => update({ width: [...widths, { pct, width: widths[0].width }] })}>+ Width</button>
      <button className={button} onClick={() => update({ banking: [...banking, { pct, degrees: 0 }] })}>+ Banking</button>
      <button className={button} onClick={() => update({ adjustments: [...adjustments, { pct, east: 0, north: 0, up: 0 }] })}>+ Centerline / elevation</button>
    </div>
    {([...widths, ...banking, ...adjustments]).map((item, index) => {
      const key = 'width' in item ? 'width' : 'degrees' in item ? 'banking' : 'adjustments';
      const entries = key === 'width' ? widths : key === 'banking' ? banking : adjustments;
      const change = (patch: object) => update({ [key]: entries.map(entry => entry === item ? { ...entry, ...patch } : entry) });
      return <div key={index} className="grid grid-cols-2 gap-2 border-t border-border pt-2">
        <NumberField label="Lap %" min={0} max={100} value={Number((item.pct * 100).toFixed(3))} change={value => change({ pct: value / 100 })} />
        {'width' in item ? <NumberField label="Width (m)" min={4} max={40} value={item.width} change={width => change({ width })} /> :
          'degrees' in item ? <NumberField label="Banking (°)" min={-35} max={35} value={item.degrees} change={degrees => change({ degrees })} /> :
            (['east','north','up'] as const).map(axis => <NumberField key={axis} label={`${axis} (m)`} min={-5} max={5} value={item[axis]} change={value => change({ [axis]: value })} />)}
        {(key !== 'width' || widths.length > 1) && <button onClick={() => update({ [key]: entries.filter(entry => entry !== item) })}>Remove</button>}
      </div>;
    })}
  </>;
}

// Rallycross (rallycross.ts): the stretches of road that are dirt rather than pavement, which Circuit Factory's
// Improve Track Surface agent proposes from the satellite map and can be fine-tuned here, and the jumps: where each
// crest is and how high. Part of the draft: saved, validated and published with the rest of the layout.
function RallycrossEditor({ config, update, pct, lap }: {
  config: VirtualCircuitConfig; update: (patch: Partial<VirtualCircuitConfig>) => void; pct: number;
  lap: (value: number, change: (value: number) => void, label?: string) => React.ReactNode;
}) {
  const sections = config.dirtSections ?? [];
  const jumps = config.jumps ?? [];
  const problem = dirtSectionsProblem(sections) ?? jumpsProblem(jumps);
  const setSections = (next: DirtSection[]) => update({ dirtSections: next.length ? next : undefined });
  const setJumps = (next: JumpDef[]) => update({ jumps: next.length ? next : undefined });
  return <>
    <fieldset className="space-y-2 rounded-md border border-border p-3">
      <legend className="px-1 font-semibold">Dirt sections</legend>
      <p>Rallycross mixes pavement and dirt. The road is paved except in these stretches. End before start wraps through the finish line.</p>
      <button className={button} onClick={() => setSections([...sections, { from: pct, to: Number(((pct + 0.05) % 1).toFixed(5)), provenance: 'provisional' }])}>+ Dirt section at cursor</button>
      {sections.map((section, index) => <div key={index} className="grid grid-cols-2 gap-2 border-t border-border pt-2">
        {lap(section.from, from => setSections(sections.map(item => item === section ? { ...item, from } : item)), 'From %')}
        {lap(section.to, to => setSections(sections.map(item => item === section ? { ...item, to } : item)), 'To %')}
        <button onClick={() => setSections(sections.filter(item => item !== section))}>Remove</button>
      </div>)}
    </fieldset>
    <fieldset className="space-y-2 rounded-md border border-border p-3">
      <legend className="px-1 font-semibold">Jumps</legend>
      <p>The road rises over the ramp length to the jump&apos;s height at its crest, then lands over 60% of that. Cars on the map ride over it.</p>
      <button className={button} disabled={jumps.length >= JUMP_LIMITS.count} onClick={() => setJumps([...jumps, { id: `jump-${Date.now()}`, pct, ...DEFAULT_JUMP, provenance: 'provisional' }])}>+ Jump at cursor</button>
      {jumps.map(jump => <div key={jump.id} className="grid grid-cols-2 gap-2 border-t border-border pt-2">
        {lap(jump.pct, value => setJumps(jumps.map(item => item === jump ? { ...item, pct: value } : item)), 'Crest · lap %')}
        <NumberField label="Height (m)" min={JUMP_LIMITS.height.min} max={JUMP_LIMITS.height.max} value={jump.height} change={height => setJumps(jumps.map(item => item === jump ? { ...item, height } : item))} />
        <NumberField label="Ramp length (m)" step={1} min={JUMP_LIMITS.length.min} max={JUMP_LIMITS.length.max} value={jump.length} change={length => setJumps(jumps.map(item => item === jump ? { ...item, length } : item))} />
        <button onClick={() => setJumps(jumps.filter(item => item !== jump))}>Remove</button>
      </div>)}
    </fieldset>
    {problem && <p role="alert" className="text-red-500">{problem}</p>}
  </>;
}

// The curbs' two paint colors (curbColors.ts): red and white by default, or the track's own, picked by hand or read
// from the satellite imagery by Qwen3-VL on the Mac (POST /api/admin/track-studio/curb-colors). Part of the draft:
// saved, validated and published with the rest of the layout.
function CurbColorsEditor({ config, update }: { config: VirtualCircuitConfig; update: (patch: Partial<VirtualCircuitConfig>) => void }) {
  const colors = curbColorsFor(config);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const set = (index: 0 | 1, value: string) => {
    const next: CurbColors = [...colors];
    next[index] = value.toLowerCase();
    update({ curbColors: next });
  };
  async function detect() {
    setBusy(true);
    setNote('Asking Qwen3-VL to read the curbs from the satellite imagery…');
    try {
      const response = await fetch(`${api}/curb-colors`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: config.id }) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? 'Curb color detection failed');
      update({ curbColors: result.colors });
      setNote(`Qwen3-VL (${result.confidence} confidence, ${result.images} corner photos)${result.notes ? `: ${result.notes}` : ''}. Check the preview, then save.`);
    } catch (error) { setNote(error instanceof Error ? error.message : 'Curb color detection failed'); }
    finally { setBusy(false); }
  }
  return <fieldset className="space-y-2 rounded-md border border-border p-3">
    <legend className="px-1 font-semibold">Curb colors</legend>
    <div className="flex flex-wrap items-center gap-4">
      {([0, 1] as const).map(index => <label key={index} className="flex items-center gap-2">
        {index === 0 ? 'First' : 'Second'}
        <input type="color" aria-label={`Curb color ${index + 1}`} value={colors[index]} onChange={event => set(index, event.target.value)}
          className="h-8 w-12 cursor-pointer rounded border border-border bg-transparent" />
        <span className="font-mono text-xs text-muted-foreground">{colors[index]}</span>
      </label>)}
      <button className={button} onClick={() => update({ curbColors: [...DEFAULT_CURB_COLORS] })}>Red and white</button>
      <button className={button} disabled={busy} onClick={detect}>{busy ? 'Detecting…' : 'Detect from satellite map (Qwen3-VL)'}</button>
    </div>
    {note && <p role="status" className="text-xs text-muted-foreground">{note}</p>}
  </fieldset>;
}
