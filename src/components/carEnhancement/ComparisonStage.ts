import * as THREE from 'three';
import { disposeObject } from '../car3d/threeModels';
import { environments, type Settings } from './ComparisonData';

function surface(width: number, height: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext('2d')!;
}

// A single procedural panorama provides the visible sky and the filtered reflections on both cars.
export function stage(name: Settings['environment']) {
  const [sky,horizon,ground,sun,direct,ambient] = environments[name];
  const studio = name === 'Neutral showroom', wet = name === 'Wet track', pit = name === 'Pit lane';
  const circuit = wet || pit || name === 'Race track' || name === 'Night racing';
  const scene = new THREE.Scene();
  const skyPen = surface(1024,512);
  const gradient = skyPen.createLinearGradient(0,0,0,512);
  gradient.addColorStop(0,sky);
  gradient.addColorStop(.48,horizon);
  gradient.addColorStop(.55,ground);
  gradient.addColorStop(1,'#121621');
  skyPen.fillStyle = gradient;
  skyPen.fillRect(0,0,1024,512);
  skyPen.fillStyle = '#ffffff';
  if (studio || pit || name === 'Night racing') {
    for (let x=0;x<1024;x+=128) {
      skyPen.fillRect(x+10,90,90,24);
      skyPen.fillRect(x+16,180,studio ? 65 : 22,studio ? 42 : 8);
    }
  } else {
    const glow = skyPen.createRadialGradient(400,190,4,400,190,96);
    glow.addColorStop(0,sun);
    glow.addColorStop(1,'transparent');
    skyPen.fillStyle = glow;
    skyPen.fillRect(300,90,200,200);
  }
  const panorama = new THREE.CanvasTexture(skyPen.canvas);
  panorama.mapping = THREE.EquirectangularReflectionMapping;
  panorama.colorSpace = THREE.SRGBColorSpace;
  scene.background = scene.environment = panorama;
  scene.fog = new THREE.FogExp2(horizon,studio ? .056 : .009);
  const key = new THREE.DirectionalLight(sun);
  const fill = new THREE.HemisphereLight(horizon,ground);
  fill.position.set(0,0,1);
  scene.add(key,fill);

  const pen = surface(1024,1024);
  pen.fillStyle = ground;
  pen.fillRect(0,0,1024,1024);
  // Deterministic asphalt grain keeps saved comparisons repeatable.
  if (!studio) {
    const pixels = pen.getImageData(0,0,1024,1024);
    let seed = 19;
    for (let p=0;p<pixels.data.length;p+=4) {
      seed = Math.imul(1664525,seed)+1013904223 | 0;
      const d = seed >> 27;
      for (let j=0;j<3;j++) pixels.data[p+j] += d;
    }
    pen.putImageData(pixels,0,0);
  }
  for (const y of [160,856]) {
    pen.fillStyle = studio ? '#ffffff24' : '#e5e6e2';
    pen.fillRect(0,y,1024,studio ? 2 : 8);
    if (circuit && !pit) {
      for (let i=0;i<8;i++) {
        pen.fillStyle = i%2 ? '#bd392e' : '#eeeae7';
        pen.fillRect(i*128,y<512 ? y-42 : y+12,128,38);
      }
    }
  }
  pen.fillStyle = studio ? '#ffffff17' : '#ffffff8c';
  pen.fillRect(0,338,studio ? 2 : 240,studio ? 686 : 5);
  const road = new THREE.CanvasTexture(pen.canvas);
  road.colorSpace = THREE.SRGBColorSpace;
  road.wrapS = road.wrapT = THREE.RepeatWrapping;
  road.repeat.set(20,20);
  road.anisotropy = 4;
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(320,320),
    new THREE.MeshStandardMaterial({map:road,roughness:wet ? .14 : studio ? .45 : .92,metalness:wet ? .45 : .05}));
  floor.position.set(8,8,-.015);
  scene.add(floor);
  const verge = new THREE.Group();
  scene.add(verge);
  if (circuit) {
    const blocks = new THREE.InstancedMesh(new THREE.BoxGeometry(),new THREE.MeshStandardMaterial(),128);
    const pose = new THREE.Matrix4();
    let index = 0;
    function box(x:number,y:number,z:number,w:number,d:number,h:number,color:string) {
      blocks.setMatrixAt(index, pose.makeScale(w,d,h).setPosition(x,y,z));
      blocks.setColorAt(index++,new THREE.Color(color));
    }
    for(let i=-16;i<16;i++) {
      box(i*8,7,.47,7.99,.4,.94,i%2?'#536276':'#e2e5e8');
      box(i*8,-7,.47,7.99,.4,.94,i%2?'#e2e5e8':'#536276');
      if(pit) {
        box(i*8,-10,2.1,7.98,3,4.2,'#8898a4');
        box(i*8,-8.47,1.6,6,.08,3.2,'#25323d');
      } else {
        box(i*8,7,2,.08,.08,4,'#444854');
        box(i*8,7,4,2,.2,.24,'#f6faff');
      }
    }
    verge.add(blocks);
  }
  const shade = surface(128,128);
  const fade = shade.createRadialGradient(64,64,12,64,64,64);
  fade.addColorStop(0,'#000e');
  fade.addColorStop(.62,'#0009');
  fade.addColorStop(1,'#0000');
  shade.fillStyle = fade;
  shade.fillRect(0,0,128,128);
  const shadows = new THREE.InstancedMesh(new THREE.PlaneGeometry(6.6,3.2),
    new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(shade.canvas),transparent:true,depthWrite:false}),60);
  scene.add(shadows);
  function placeShadows(points: THREE.Vector3[]) {
    shadows.count = points.length;
    points.forEach((p,i)=>shadows.setMatrixAt(i,new THREE.Matrix4().makeTranslation(p.x,p.y,-.009)));
    shadows.instanceMatrix.needsUpdate = true;
    shadows.computeBoundingSphere();
  }
  placeShadows([new THREE.Vector3()]);
  return { scene, placeShadows,
    update(s:Settings,travel:number) {
      const angle = THREE.MathUtils.degToRad(s.rotation);
      scene.environmentRotation.set(Math.PI/2,0,angle,'ZXY');
      scene.backgroundRotation.copy(scene.environmentRotation);
      scene.environmentIntensity = ambient*s.intensity*s.reflections;
      key.position.set(Math.cos(angle+.7),Math.sin(angle+.7),name==='Sunset' ? .25 : 1.4);
      key.intensity = direct*s.intensity;
      fill.intensity = ambient*s.intensity;
      road.offset.x = travel/16 % 1;
      verge.position.x = -(travel%16);
    },
    dispose() {
      panorama.dispose();
      scene.traverse(node=>{if(node instanceof THREE.InstancedMesh) node.dispose();});
      disposeObject(scene);
    }
  };
}
