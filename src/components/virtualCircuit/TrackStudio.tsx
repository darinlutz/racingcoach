'use client';

import dynamic from 'next/dynamic';
import { useEffect, useMemo, useRef, useState } from 'react';
import { VIRTUAL_CIRCUITS } from '@/lib/virtualCircuit/registry';
import { ASSET_SIZES, buildCircuit, footprint, type OutlineInput } from '@/lib/virtualCircuit/generate';
import { poseAt } from '@/lib/virtualCircuit/centerline';
import type { EnvironmentAssetId, Side, VirtualCircuitConfig } from '@/lib/virtualCircuit/types';
import { createLiveCarsStore } from './liveCarsStore';
import Link from 'next/link';

const Preview = dynamic(() => import('./VirtualCircuitTab'), { ssr: false });
const api = '/api/admin/track-studio';
type Proposal = {
  config: VirtualCircuitConfig; corners: number; elevation: boolean; curbs: number; runoff: number; barriers: number;
  plan: { featureCorners: number[]; angle: string; asset: string };
};
type Snapshot = { config: VirtualCircuitConfig; expected: number; history: { revision: number; status: string; created_at: string }[] };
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

export default function TrackStudio() {
  const [id, setId] = useState(VIRTUAL_CIRCUITS[0].id);
  return <div className="space-y-4 text-sm">
    <label className="block max-w-md">Circuit<select className={input} value={id} onChange={event => setId(event.target.value)}>
      {VIRTUAL_CIRCUITS.map(base => <option key={base.id} value={base.id}>{base.name}</option>)}
    </select></label>
    <LayoutEditor key={id} base={VIRTUAL_CIRCUITS.find(base => base.id === id)!} />
  </div>;
}

function LayoutEditor({ base }: { base: VirtualCircuitConfig }) {
  const [store] = useState(createLiveCarsStore);
  const [saved, setSaved] = useState<Snapshot>();
  const [config, setConfig] = useState(base);
  const [outline, setOutline] = useState<OutlineInput>();
  const [message, setMessage] = useState('Loading layout…');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [selected, select] = useState(0);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [pct, setPct] = useState(0);
  const [asset, setAsset] = useState<EnvironmentAssetId>('grandstand');
  const [tool, setTool] = useState<'Venue' | 'Road' | 'Sections' | 'Landscape'>('Venue');
  const dirty = saved && config !== saved.config;
  const object = config.objects[selected];
  const pit = config.pitLane;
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
        setConfig(data.config);
        const track = result.track;
        if (track?.outline?.kind === 'latlon' && !track.approximate) {
          setOutline(track.outline);
          setMessage('');
        } else setMessage('No exact outline. Drafts can be saved, but preview and publication need Track Data.');
      }).catch(() => { if (active) setMessage('Unable to load Track Studio. Reload to retry.'); });
    return () => { active = false; };
  }, [base]);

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
      const response = await fetch(`${api}/propose`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: base.id, config, mode }) });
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
    <div className="flex flex-wrap items-center gap-2">
      <strong>{saved?.expected ? `r${saved.expected} · ${saved.config.status}` : 'Built-in layout'}</strong>
      <button className={button} disabled={busy || !saved} onClick={() => save('save')}>Save draft</button>
      <button className={button} disabled={busy || !saved || !build} onClick={() => save('validate')}>Validate & save</button>
      <button className={`${button} text-primary`} disabled={busy || !saved || dirty || saved.config.status !== 'validated'} onClick={() => save('publish')}>Publish</button>
      <select className={`${input} max-w-xs`} aria-label="Restore revision" disabled={busy || !saved} value="" onChange={event => restore(Number(event.target.value))}>
        <option value="" disabled>Restore as draft…</option><option value="0">Built-in layout</option>
        {saved?.history.map(item => <option key={item.revision} value={item.revision}>r{item.revision} · {item.status} · {new Date(item.created_at).toLocaleString()}</option>)}
      </select>
      <button className={button} disabled={!build || busy} onClick={() => setPreview(!preview)}>{preview ? 'Back to editor' : '3D preview'}</button>
    </div>
    <p role="status" className="text-primary">{message}</p>
    {!preview && <details className={panel}>
      <summary className="cursor-pointer font-semibold">AI Track Builder</summary>
      <p>Propose trackside cameras and scenery from the current outline. Generated placements are estimates. Rebuilding replaces builder-generated entries, not manually added entries or the four <Link className="underline" href="/admin/broadcast-cameras" target="_blank">3D Camera Manager</Link> cameras.</p>
      <div className="flex flex-wrap gap-2">
        <button className={button} disabled={busy || !build} onClick={() => propose('local')}>Generate with local AI</button>
        <button className={button} disabled={busy || !build} onClick={() => propose('rules')}>Use geometry rules</button>
      </div>
      {proposal && <div className="space-y-2 border-t border-border pt-3">
        <strong>{proposal.config.builderSource === 'local' ? 'Local AI' : 'Geometry rules'} · provisional layout</strong>
        <p>{proposal.corners} detected corners · {proposal.elevation ? 'Recorded elevation' : 'No recorded elevation'} · {proposal.curbs} curbs · {proposal.runoff} runoff sections · {proposal.barriers} barriers</p>
        <p>{proposal.config.cameras.length} trackside cameras total. Featured corners: {proposal.plan.featureCorners.join(', ')}. Angle: {proposal.plan.angle}. Scenery: {proposal.plan.asset}.</p>
        <div className="flex gap-2"><button className={button} onClick={() => { update(proposal.config); select(0); setTool('Landscape'); }}>Apply to draft</button>
          <button className={button} onClick={() => { setProposal(null); setMessage('Proposal discarded'); }}>Discard</button></div>
      </div>}
    </details>}
    {preview ? <Preview store={store} preview={config} /> : <fieldset disabled={busy || !saved} className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_26rem]">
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
          <circle cx={cursor.position[0]} cy={-cursor.position[1]} r="14" fill="#f59e0b" stroke="currentColor" strokeWidth="3" />
        </svg>}
        <div className="flex items-end gap-4">{lap(pct, setPct, 'Cursor · lap %')}<span>{cursor && `${cursor.position[2].toFixed(1)} m elevation · ${cursor.width.toFixed(1)} m wide`}</span></div>
        {build?.skipped.filter(item => item.reason === 'overlapsTrack' || item.reason === 'outsideTerrain').map(item => <p key={item.id}>{item.id}: {item.reason}</p>)}
      </div>
      <div className={`${panel} max-h-[52rem] overflow-auto`}>
        <Choice label="Editing" value={tool} options={['Venue','Road','Sections','Landscape'] as const} change={setTool} />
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
        {tool === 'Road' && <RoadEditor config={config} update={update} pct={pct} />}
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
          {pit && <div className="grid grid-cols-2 gap-2"><strong className="col-span-2">Pit lane</strong>
            {lap(pit.from, from => update({ pitLane: { ...pit, from } }), 'Entry %')}{lap(pit.to, to => update({ pitLane: { ...pit, to } }), 'Exit %')}
            <NumberField label="Width (m)" value={pit.width} min={4} max={30} change={width => update({ pitLane: { ...pit, width } })} />
            <NumberField label="Offset (m)" value={pit.offset} min={2} max={100} change={offset => update({ pitLane: { ...pit, offset } })} />
          </div>}
        </>}
        {tool === 'Landscape' && <>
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

function RoadEditor({ config, update, pct }: { config: VirtualCircuitConfig; update: (patch: Partial<VirtualCircuitConfig>) => void; pct: number }) {
  const widths = typeof config.width === 'number' ? [{ pct: 0, width: config.width }] : config.width;
  const banking = config.banking ?? [];
  const adjustments = config.adjustments ?? [];
  return <>
    <p>Width and banking interpolate between markers. East, north and elevation corrections fade over 60 m on either side. Track Data remains unchanged.</p>
    <label><input type="checkbox" checked={config.edgeLines} onChange={event => update({ edgeLines: event.target.checked })} /> Paint boundary lines</label>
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
          'degrees' in item ? <NumberField label="Banking (°)" min={-15} max={15} value={item.degrees} change={degrees => change({ degrees })} /> :
            (['east','north','up'] as const).map(axis => <NumberField key={axis} label={`${axis} (m)`} min={-5} max={5} value={item[axis]} change={value => change({ [axis]: value })} />)}
        {(key !== 'width' || widths.length > 1) && <button onClick={() => update({ [key]: entries.filter(entry => entry !== item) })}>Remove</button>}
      </div>;
    })}
  </>;
}
