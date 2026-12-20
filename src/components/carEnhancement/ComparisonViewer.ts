import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { adaptiveCap, selectCarLod, type CarLod } from '@/lib/carEnhancement/lod';
import { stage } from './ComparisonStage';
import { cap, field, loadCar, type Car } from './ComparisonModels';
import { demonstration, summarize, type ComparisonProps, type Settings, type Stats, type Live, type Result } from './ComparisonData';

type Events = {
  model: (index:number,stats:Stats|string)=>void;
  live: (sample:Live)=>void;
  result: (row:Result)=>void;
  progress: (status:string)=>void;
  error: (message:string)=>void;
};

function preset(name: Settings['preset'], props:ComparisonProps, aspect:number) {
  const position = new THREE.Vector3();
  const target = new THREE.Vector3(0,0,.65);
  const wheels = (props.enhanced ?? props.baseline)?.wheels;
  const fit = Math.max(1,1.25/aspect);
  switch(name) {
    case 'Front': position.set(6*fit,0,1.1); break;
    case 'Rear': position.set(-6*fit,0,1.1); break;
    case 'Left': position.set(0,8*fit,1.1); break;
    case 'Right': position.set(0,-8*fit,1.1); break;
    case 'Top': position.set(-.001,0,8*fit); break;
    case 'Front wheel close-up':
    case 'Rear wheel close-up': {
      const front = name.startsWith('Front');
      target.fromArray(wheels?.[front?'LF':'LR']?.center ?? [front?1.35:-1.35,.86,.34]);
      position.copy(target).add(new THREE.Vector3(.55,1.5,.22).multiplyScalar(fit));
      break;
    }
    case 'Headlight close-up': target.set(1.92,.68,.62); position.set(3.3,1.3,1.2); break;
    case 'Taillight close-up': target.set(-2.15,.66,.71); position.set(-3.55,1.3,1.03); break;
    case 'Cockpit': target.set(.3,.36,.9); position.set(-.44,.36,1.06); break;
    case 'Low trackside camera': position.set(5*fit,-6*fit,.24); break;
    case 'TV broadcast camera': position.set(-8*fit,9*fit,4.5); break;
    default: position.set((name==='Front three-quarter'?6:-6)*fit,5.4*fit,2.65*fit);
  }
  return {position,target};
}

export function mountViewer(canvas:HTMLCanvasElement,panes:HTMLElement[],props:ComparisonProps,settings:()=>Settings,events:Events) {
  const renderer = new THREE.WebGLRenderer({canvas,antialias:true});
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.info.autoReset = false;
  const controls = panes.map(pane=>{
    const camera = new THREE.PerspectiveCamera(36,1,.025,400);
    camera.up.set(0,0,1);
    camera.position.set(6,5,3);
    const control = new OrbitControls(camera,pane);
    control.minDistance=.18;
    control.maxDistance=70;
    control.maxPolarAngle=Math.PI*.497;
    control.autoRotateSpeed=1.3;
    return control;
  });
  let primary=0;
  controls.forEach((c,i)=>c.addEventListener('start',()=>{primary=i;}));
  let name = settings().environment;
  let world = stage(name);
  const assets = [props.baseline ?? null,props.enhanced];
  const cars:(Car|undefined)[] = [];
  const requests: AbortController[] = [];
  const levels:CarLod[] = [];
  const adapt = adaptiveCap(cap());
  let disposed=false, frame=0, last=0, reset=-1, travel=0, clock=0, capture=false;
  let lastAspect=0, intervals:number[]=[], elapsed=0;
  let run:AbortController|undefined, grid:Awaited<ReturnType<typeof field>>|undefined;
  let pending:number[]=[];
  const origin = [new THREE.Vector3()];
  const calls = [0,0];
  function changeModel(i:number, level:CarLod) {
    if(levels[i]===level || (i===1&&!assets[i])) return;
    levels[i]=level;
    requests[i]?.abort();
    const request = requests[i] = new AbortController();
    void loadCar(props,assets[i],level,request.signal).then(car=>{
      if(request.signal.aborted){car.dispose();return;}
      const old = cars[i];
      if(old) Object.assign(car.phase,old.phase);
      old?.dispose();
      cars[i]=car;
      events.model(i,car.stats);
    }).catch(()=>{
      if(!request.signal.aborted && !cars[i]) events.model(i,'Model unavailable');
    });
  }
  function stop(){
    run?.abort();
    run=undefined;
    grid?.dispose();
    grid=undefined;
    world.placeShadows(origin);
    pending=[];
    events.progress('');
  }
  function next() {
    grid?.dispose();
    grid=undefined;
    world.placeShadows(origin);
    const count = pending.shift();
    if(!count){stop();return;}
    const token=run=new AbortController();
    events.progress(`Loading ${count} cars…`);
    void field(props,count,settings(),canvas.width,canvas.height,token.signal).then(value=>{
      if(token.signal.aborted){value.dispose();return;}
      grid=value;
      world.placeShadows(grid.positions);
      events.progress(`Measuring ${count} cars…`);
    }).catch(()=>{
      if(!token.signal.aborted){stop();events.error('Benchmark failed to load the enhanced car.');}
    });
  }
  function animate(now:number) {
    if(disposed) return;
    frame=requestAnimationFrame(animate);
    const ms=last?now-last:0;
    last=now;
    const s=settings();
    if(name!==s.environment) {
      world.dispose();
      name=s.environment;
      world=stage(name);
    }
    const ratio=Math.min(2,window.devicePixelRatio);
    const width=Math.round(canvas.clientWidth*ratio),height=Math.round(canvas.clientHeight*ratio);
    if(!width||!height) return;
    if(!run&&(canvas.width!==width || canvas.height!==height || !lastAspect)) renderer.setSize(width,height,false);
    renderer.toneMappingExposure=s.exposure;
    const delta=Math.min(.2,ms/1000);
    if(grid) {
      travel+=40*delta;
      world.update(s,travel);
      grid.draw(delta);
      world.scene.add(grid.group);
      renderer.setScissorTest(false);
      renderer.setViewport(0,0,canvas.width,canvas.height);
      renderer.info.reset();
      renderer.render(world.scene,grid.camera);
      grid.group.removeFromParent();
      const result=grid.sample(now,renderer.info);
      if(result){events.result(result);next();}
      return;
    }
    if(run) return;
    const dt=s.paused ? 0 : delta*(s.slow?.2:1);
    if(s.demo) clock+=dt;
    else clock=0;
    const motion=s.demo ? demonstration(clock) : {...s,phase:'Manual'};
    const distance=motion.speed*.44704*dt*(s.reverse&&!s.demo?-1:1);
    travel+=distance;
    world.update(s,travel);
    const split=s.mode==='Side by side';
    const aspect=(split?width/2:width)/height;
    const synced=s.sync || s.mode==='Slider';
    if(reset!==s.reset || lastAspect!==aspect) {
      const {position,target}=preset(s.preset,props,aspect);
      for(const c of controls){
        c.object.position.copy(position);
        c.target.copy(target);
        c.autoRotate=false;
        c.update();
      }
      reset=s.reset;
      lastAspect=aspect;
    }
    if(s.mode==='Original only')primary=0;
    if(s.mode==='Enhanced only')primary=1;
    const source=controls[primary];
    for(const c of controls) {
      c.object.aspect=aspect;
      c.object.updateProjectionMatrix();
      if(!synced || c===source) {
        c.autoRotate=s.turntable && !s.paused;
        c.update(dt);
      }
    }
    if(synced) {
      const other=controls[1-primary];
      other.object.position.copy(source.object.position);
      other.object.quaternion.copy(source.object.quaternion);
      other.target.copy(source.target);
    }
    const limit=adapt(ms/1000);
    const cut=Math.round(width*(split?.5:s.split/100));
    const both=split||s.mode==='Slider';
    renderer.setScissorTest(both);
    for(let i=0;i<2;i++) {
      const c=controls[i],camera=c.object;
      const pose=[...camera.position.toArray(),...c.target.toArray()].map(n=>+n.toFixed(5));
      canvas.dataset[i?'cameraRight':'cameraLeft']=JSON.stringify(pose);
      const pixels=height*4.7/(2*Math.tan(THREE.MathUtils.degToRad(camera.fov/2))*camera.position.length());
      changeModel(i,assets[i]?selectCarLod(pixels,true,true,s.quality,levels[i],limit):'ultra');
      const car=cars[i];
      car?.update({delta:dt,distance:s.wheels?distance:0,curvature:0,steering:THREE.MathUtils.degToRad(motion.steering),
        brake:s.brakeLights?1:motion.brake/100,headlights:s.headlights,rain:name==='Wet track'});
      if(!both && (s.mode==='Original only')!==(i===0)){calls[i]=0;continue;}
      const x=i ? cut:0, w=i ? width-cut:cut;
      renderer.setViewport(split?x:0,0,split?w:width,height);
      if(both) renderer.setScissor(x,0,w,height);
      if(car)world.scene.add(car.root);
      renderer.info.reset();
      renderer.render(world.scene,camera);
      calls[i]=renderer.info.render.calls;
      car?.root.removeFromParent();
    }
    canvas.dataset.ready=String(!!cars[0]&&(!props.enhanced||!!cars[1]));
    canvas.dataset.phase=String(cars[1]?.phase.LF??0);
    if(capture){
      capture=false;
      canvas.toBlob(blob=>{if(blob)download(blob,'car-comparison.png');});
    }
    if(ms>0) {intervals.push(ms);elapsed+=ms;}
    if(elapsed>=500) {
      events.live({...summarize(intervals),calls:calls.slice(),speed:motion.speed,steering:motion.steering,brake:motion.brake,phase:motion.phase});
      elapsed=0;
      intervals=[];
    }
  }
  function lost() {
    cancelAnimationFrame(frame);
    stop();
    events.error('WebGL context lost. Reload the viewer to continue.');
  }
  canvas.addEventListener('webglcontextlost',lost);
  frame=requestAnimationFrame(animate);
  return {
    screenshot(){capture=true;},
    benchmark(counts:number[]){if(!run && props.enhanced){pending=counts.slice(); next();}},
    stop,
    dispose(){
      disposed=true;
      cancelAnimationFrame(frame);
      canvas.removeEventListener('webglcontextlost',lost);
      run?.abort();
      grid?.dispose();
      requests.forEach(r=>r.abort());
      controls.forEach(c=>c.dispose());
      cars.forEach(car=>car?.dispose());
      world.dispose();
      renderer.dispose();
    }
  };
}

export function download(blob:Blob, name:string) {
  const url=URL.createObjectURL(blob);
  const a=document.createElement('a');
  a.href=url;
  a.download=name;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),10000);
}
