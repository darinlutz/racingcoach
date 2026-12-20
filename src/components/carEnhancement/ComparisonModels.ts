import * as THREE from 'three';
import type { EnhancedAsset } from '@/lib/carEnhancement/contracts';
import { availableLods, deviceCap, selectCarLod, type CarLod } from '@/lib/carEnhancement/lod';
import { acquireModel, releaseModel } from '../car3d/threeModels';
import { createEnhancedInstance } from '../car3d/enhancedRuntime';
import { inspect, type ComparisonProps, type Settings, type Result, summarize } from './ComparisonData';

export function cap() {
  return deviceCap(navigator.hardwareConcurrency,(navigator as Navigator & {deviceMemory?:number}).deviceMemory);
}

export async function loadCar(props:ComparisonProps, asset: EnhancedAsset|null, desired:CarLod, signal:AbortSignal) {
  const levels = asset ? availableLods(asset,desired) : ['original'] as const;
  for (const lod of levels) {
    if (signal.aborted) break;
    const url = lod==='original' ? props.originalUrl : asset!.urls[lod]!;
    try {
      const scene = await acquireModel(url);
      signal.throwIfAborted();
      const model = new THREE.Group();
      if (asset) {
        model.add(scene);
      } else {
        // Keep source materials untouched. Undo the runtime's glTF basis conversion
        // before applying the upload's own normalization.
        const normalized = new THREE.Group();
        normalized.matrixAutoUpdate = false;
        normalized.matrix.makeRotationX(-Math.PI/2).multiply(new THREE.Matrix4().fromArray(props.matrix));
        normalized.add(scene);
        model.add(normalized);
      }
      const detailed = lod==='high' || lod==='ultra';
      const car = createEnhancedInstance(model,asset ?? {revisionId:0,urls:{},rigged:false,wheels:{}},undefined,{bloom:detailed,blur:detailed});
      const stats = inspect(scene,url,car.rigged,lod,lod!==levels[0]?'Using fallback LOD':'');
      return { ...car, stats, url, dispose(){car.dispose(); releaseModel(url);} };
    } catch {
      releaseModel(url);
    }
  }
  throw new Error('Could not load a model variant.');
}
export type Car = Awaited<ReturnType<typeof loadCar>>;

// Fixed chase camera and grid for repeatable samples. Cars keep their relative
// positions, so projected size and LOD stay constant throughout a timed run.
export async function field(props:ComparisonProps, cars:number, settings:Settings, width:number,height:number,signal:AbortSignal) {
  const asset = props.enhanced!;
  const camera = new THREE.PerspectiveCamera(44,width/height,.08,400);
  camera.up.set(0,0,1);
  camera.position.set(Math.max(12,14/camera.aspect),1.6,8);
  camera.lookAt(-7,0,0);
  camera.updateMatrixWorld();
  const positions = Array.from({length:cars},(_,i)=>new THREE.Vector3(-Math.floor(i/3)*6.1, [0,-3.1,3.1][i%3],0));
  const focal = height/(2*Math.tan(THREE.MathUtils.degToRad(camera.fov/2)));
  const maximum = cap();
  const group = new THREE.Group();
  const loaded:Car[] = [];
  const lods: Record<string,number> = {};
  const memory = new Map<string,number>();
  const dispose = () => loaded.forEach(car=>car.dispose());
  const results = await Promise.allSettled(positions.map(async (point,i)=>{
    const pixels = 4.7*focal / camera.position.distanceTo(point);
    const desired = selectCarLod(pixels,i===0,true,settings.quality,undefined,maximum);
    const car = await loadCar(props,asset,desired,signal);
    loaded.push(car);
    car.root.position.copy(point);
    group.add(car.root);
    memory.set(car.url,car.stats.gpuBytes);
    const key = car.stats.lod;
    lods[key] = (lods[key] ?? 0)+1;
  }));
  if(signal.aborted || results.some(r=>r.status==='rejected')) {
    dispose();
    throw new Error('Benchmark canceled or a car could not load.');
  }
  const intervals:number[] = [];
  let warmup=0, elapsed=0, previous=0, calls=0, triangles=0;
  return {group,camera,positions,dispose,
    draw(delta:number) {
      for (const car of loaded) car.update({distance:delta*40,delta,curvature:0,brake:0,headlights:settings.headlights,rain:settings.environment==='Wet track'});
    },
    sample(time:number, info:THREE.WebGLRenderer['info']):Result | null {
      const dt = time-previous;
      previous = time;
      if (!warmup || document.hidden) {warmup = document.hidden ? 0 : 1; return null;}
      if (warmup<6) {warmup++; return null;}
      intervals.push(dt);
      elapsed+=dt;
      calls+=info.render.calls;
      triangles+=info.render.triangles;
      if (elapsed<3000 || intervals.length<6) return null;
      return {...summarize(intervals),cars,revision:asset.revisionId,width,height,
        environment:settings.environment,quality:settings.quality,lods,
        drawCalls:Math.round(calls/intervals.length),triangles:Math.round(triangles/intervals.length),
        gpuBytes:[...memory.values()].reduce((a,b)=>a+b,0)};
    }
  };
}
