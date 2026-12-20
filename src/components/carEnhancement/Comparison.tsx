'use client';

import { useEffect, useRef, useState } from 'react';
import { useUnits } from '@/components/UnitsProvider';
import { mphFromSpeed, speedFromMph, SPEED_UNIT } from '@/lib/units';
import { button, field, panel, primary } from './studioUi';
import { counts, defaults, environments, modes, presets, type ComparisonProps, type Live, type Result, type Settings, type Stats } from './ComparisonData';
import { download, mountViewer } from './ComparisonViewer';

const bytes = (n:number) => n>=1048576 ? (n/1048576).toFixed(1)+' MiB' : Math.round(n/1024).toLocaleString()+' KiB';
const measurements: [string,(stats:Stats)=>string|number][] = [
  ['Detail',m=>m.lod], ['File size',m=>m.bytes?bytes(m.bytes):'Unavailable'],
  ['Triangles',m=>m.triangles.toLocaleString()], ['Vertices',m=>m.vertices.toLocaleString()],
  ['Meshes',m=>m.meshes], ['Materials',m=>m.materials], ['Textures',m=>m.textures],
  ['Texture memory (est.)',m=>bytes(m.textureBytes)], ['Material quality',m=>m.quality],
  ['Wheel rig',m=>m.rigged?'Validated':'Unrigged'],['Preview warnings',m=>m.warnings||'None'],
];

export default function Comparison(props: ComparisonProps) {
  // Polling the studio can replace every object even when the assets have not changed.
  return <Workspace key={JSON.stringify(props)} {...props}/>;
}

function Workspace(props: ComparisonProps) {
  const root=useRef<HTMLElement>(null);
  const canvas=useRef<HTMLCanvasElement>(null);
  const left=useRef<HTMLDivElement>(null), right=useRef<HTMLDivElement>(null);
  const viewer=useRef<ReturnType<typeof mountViewer>|null>(null);
  const [source]=useState(props);
  const [s,set]=useState<Settings>({...defaults,mode:props.enhanced?defaults.mode:'Original only'});
  const current=useRef(s);
  const [models,setModels]=useState<(Stats|string)[]>(['Loading…',props.enhanced?'Loading…':'No enhanced revision']);
  const [live,setLive]=useState<Live>();
  const [error,setError]=useState('');
  const [progress,setProgress]=useState('');
  const [results,setResults]=useState<Result[]>([]);
  const [count,setCount]=useState('1');
  const [fullscreen,setFullscreen]=useState(false);
  const units=useUnits();
  const speed=(mph:number)=>Math.round(speedFromMph(mph,units));
  const labels=[props.baseline?'Revision #'+props.baseline.revisionId:'Original model',props.enhanced?'Enhanced #'+props.enhanced.revisionId:'Enhanced model'];
  const running=!!progress;
  const both=s.mode==='Side by side'||s.mode==='Slider';
  const slider=s.mode==='Slider';
  const patch=(value:Partial<Settings>)=>set(old=>({...old,...value}));
  useEffect(()=>{current.current=s;},[s]);
  useEffect(()=>{
    const changed=()=>setFullscreen(document.fullscreenElement===root.current);
    document.addEventListener('fullscreenchange',changed);
    try {
      viewer.current=mountViewer(canvas.current!,[left.current!,right.current!],source,()=>current.current,{
        model:(i,model)=>setModels(old=>old.map((m,j)=>j===i?model:m)),
        result:row=>setResults(old=>[...old,row]),progress:setProgress,error:setError,live:setLive,
      });
    } catch {
      queueMicrotask(()=>setError('3D preview requires a browser with WebGL 2 enabled.'));
    }
    return ()=>{
      document.removeEventListener('fullscreenchange',changed);
      viewer.current?.dispose();
      viewer.current=null;
    };
  },[source]);
  function toggle(key:keyof Settings,label:string,disabled=false) {
    return <label className="inline-flex items-center gap-1.5"><input type="checkbox" className="accent-primary" disabled={disabled}
      checked={key==='sync'&&slider?true:!!s[key]} onChange={e=>patch({[key]:e.target.checked})}/>{label}</label>;
  }
  function range(key:keyof Settings,label:string,min:number,max:number,step=1,suffix='') {
    const manual=key==='speed'||key==='brake'||key==='steering';
    const value=manual && s.demo && live ? live[key] : Number(s[key]);
    const display=key==='speed'?speed(value):Number(value.toFixed(step<1?2:0));
    return <label className="grid gap-1"><span className="flex justify-between gap-2">{label}<span className="font-mono text-muted-foreground">{display}{suffix}</span></span>
      <input aria-label={label} type="range" className="w-full accent-primary" min={min} max={max} step={step} value={display} disabled={manual&&s.demo}
        onChange={e=>patch({[key]:key==='speed'?Math.min(220,mphFromSpeed(+e.target.value,units)):+e.target.value})}/></label>;
  }
  function select(key:'environment'|'preset'|'quality',label:string,options:readonly string[]) {
    return <label className="min-w-0">{label}<select className={field} value={s[key]} onChange={e=>patch({[key]:e.target.value,...(key==='preset'?{reset:s.reset+1}:{})})}>
      {options.map(option=><option key={option} value={option}>{option}</option>)}</select></label>;
  }
  return <section ref={root} className={panel+' text-xs fullscreen:overflow-auto fullscreen:rounded-none'} aria-label="Car comparison">
    <fieldset disabled={running} className="flex flex-wrap items-center gap-1.5">
      {modes.map(mode=><button type="button" className={mode===s.mode?primary:button} key={mode} aria-pressed={mode===s.mode}
        disabled={!props.enhanced&&mode!=='Original only'} onClick={()=>patch({mode})}>{mode==='Original only'&&props.baseline?'Baseline only':mode}</button>)}
      <button type="button" className={button+' ml-auto'} onClick={()=>viewer.current?.screenshot()}>Screenshot</button>
      <button type="button" className={button} onClick={()=>void (fullscreen?document.exitFullscreen():root.current!.requestFullscreen()).catch(()=>setError('Fullscreen unavailable.'))}>{fullscreen?'Exit fullscreen':'Fullscreen'}</button>
    </fieldset>
    {error&&<p role="alert" className="text-red-500">{error}</p>}
    <div className={'relative isolate overflow-hidden rounded-lg bg-background '+(fullscreen?'h-[70vh]':'h-[clamp(290px,32vw,520px)]')}>
      <canvas ref={canvas} data-testid="comparison-canvas" aria-label="3D model comparison" className="absolute inset-0 size-full"/>
      {[left,right].map((pane,i)=>{
        const visible=both||s.mode===(i?'Enhanced only':'Original only');
        return <div key={i} ref={pane} data-testid={i?'comparison-right':'comparison-left'}
          className={'absolute inset-y-0 cursor-grab touch-none active:cursor-grabbing '+(i?'right-0':'left-0')+(!visible||running?' hidden':'')}
          style={{width:both?(slider?(i?100-s.split:s.split):50)+'%':'100%'}}>
          <span className={'pointer-events-none absolute top-3 whitespace-nowrap rounded bg-black/70 px-2 py-1 font-semibold text-white '+(i?'right-3':'left-3')}>{labels[i]}</span>
          {typeof models[i]==='string'&&<span className="pointer-events-none absolute inset-x-0 top-1/2 bg-black/60 p-2 text-center text-white">{String(models[i])}</span>}
        </div>;
      })}
      {both&&!running&&<div className="pointer-events-none absolute inset-y-0 w-px bg-white/70" style={{left:(slider?s.split:50)+'%'}}>
        {slider&&<button type="button" aria-label="Drag comparison divider" className="pointer-events-auto absolute top-1/2 -translate-x-1/2 cursor-ew-resize touch-none rounded-full border border-border bg-card px-2 py-2 text-lg shadow"
          onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={e=>{
            if(!e.currentTarget.hasPointerCapture(e.pointerId))return;
            const box=canvas.current!.getBoundingClientRect();
            patch({split:Math.max(1,Math.min(99,Math.round((e.clientX-box.left)*100/box.width)))});
          }}>↔</button>}
      </div>}
      <span className="pointer-events-none absolute bottom-3 left-3 rounded bg-black/70 px-2 py-1 font-mono text-white">{progress||(live?`${live.phase} · ${speed(live.speed)} ${SPEED_UNIT[units]} · ${live.fps.toFixed(1)} FPS · ${live.ms.toFixed(1)} ms`:'Initializing…')}</span>
    </div>
    <fieldset disabled={running} className="min-w-0 space-y-3">
      {slider&&range('split','Comparison divider',1,99,1,'%')}
      <div className="flex flex-wrap items-center gap-3">
        {toggle('sync','Synchronize cameras',slider)}{toggle('turntable','Turntable')}
        <button type="button" className={button} onClick={()=>patch({preset:defaults.preset,reset:s.reset+1})}>Reset camera</button>
        <button type="button" className={button} onClick={()=>patch({paused:!s.paused})}>{s.paused?'Resume':'Pause'}</button>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {select('preset','Camera preset',presets)}
        {select('environment','Environment',Object.keys(environments))}
        {select('quality','Quality',['automatic','performance','balanced','high','ultra'])}
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {range('exposure','Exposure',.1,3,.05)}{range('intensity','Light intensity',0,3,.05)}
        {range('rotation','Rotation',0,360,1,'°')}{range('reflections','Reflections',0,2,.05)}
      </div>
      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
        {toggle('demo','Driving demo')}{toggle('wheels','Wheel rotation')}{toggle('reverse','Reverse',s.demo)}
        {toggle('slow','Slow motion')}{toggle('brakeLights','Brake lights')}{toggle('headlights','Headlights')}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        {range('speed','Speed',0,speed(220),1,' '+SPEED_UNIT[units])}{range('steering','Steering',-35,35,1,'°')}{range('brake','Brake pressure',0,100,1,'%')}
      </div>
      <p className="text-muted-foreground">Drag to orbit, right-drag to pan, scroll to zoom. Wheel and lamp animation require corresponding parts in the model.</p>
    </fieldset>
    <details className="border-t border-border pt-3">
      <summary className="cursor-pointer font-semibold">Model statistics</summary>
      <table className="mt-2 w-full text-left tabular-nums"><thead><tr><th>Measurement</th>{labels.map(label=><th key={label}>{label}</th>)}</tr></thead>
        <tbody>{measurements.map(([label,show])=><tr key={label} className="border-b border-border"><th className="py-1 font-medium">{label}</th>
          {models.map((m,i)=><td key={i}>{typeof m==='string'?'—':show(m)}</td>)}</tr>)}
          <tr><th className="py-1 font-medium">Viewport draw calls</th>{models.map((_,i)=><td key={i}>{live?.calls[i]||'—'}</td>)}</tr>
        </tbody></table>
      <p className="text-muted-foreground">FPS and frame time cover all visible views. Use either solo view to isolate its cost. Texture estimates assume RGBA8 plus mipmaps.</p>
    </details>
    <div className="flex flex-wrap items-end gap-2 border-t border-border pt-3">
      <label>Benchmark cars<select className={field} value={count} disabled={running} onChange={e=>setCount(e.target.value)}>
        {counts.map(n=><option key={n}>{n}</option>)}<option value="all">All sizes</option></select></label>
      {running?<button type="button" className={button} onClick={()=>viewer.current?.stop()}>Stop benchmark</button>:
        <button type="button" className={button} disabled={!props.enhanced||typeof models[1]==='string'} onClick={()=>viewer.current?.benchmark(count==='all'?counts:[Number(count)])}>Run benchmark</button>}
      <button type="button" className={button} disabled={!results.length} onClick={()=>download(new Blob([JSON.stringify(results,null,2)],{type:'application/json'}),'car-benchmark.json')}>Export JSON</button>
    </div>
    {!!results.length&&<div className="overflow-x-auto">
      <table className="w-full whitespace-nowrap text-left tabular-nums" data-testid="benchmark-results" data-results={JSON.stringify(results)}>
        <thead><tr>{['Cars','Avg FPS','Avg ms','P95 ms','Calls','Triangles','GPU (est.)','Active LODs'].map(title=><th className="pr-3" key={title}>{title}</th>)}</tr></thead>
        <tbody>{results.map((r,i)=><tr key={i} className="border-t border-border">
          {[r.cars,r.fps.toFixed(1),r.ms.toFixed(1),r.p95.toFixed(1),r.drawCalls,r.triangles.toLocaleString(),bytes(r.gpuBytes),Object.entries(r.lods).map(([lod,n])=>lod+' × '+n).join(', ')].map((v,j)=><td key={j} className="py-1 pr-3">{v}</td>)}
        </tr>)}</tbody>
      </table>
      <p className="text-muted-foreground">Fixed camera at 40 m/s. At least 3 seconds after warmup. GPU estimate includes unique car geometry and texture buffers per variant. Export includes resolution and frame counts.</p>
    </div>}
  </section>;
}
