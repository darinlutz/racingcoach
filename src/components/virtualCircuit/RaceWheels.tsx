'use client';

import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { WHEELS, WHEEL_RADIUS } from '@/lib/carModel3d';
import { spokeBlur, steerAngle, wheelRoll } from '@/lib/virtualCircuit/wheelMotion';

export type RunningGear = {
  travel: number; curvature: number; braking: boolean; close: boolean;
};
export type Axle = { x: number; y: number; front: boolean; radius: number; face: number };
const standard = WHEELS.map(wheel => ({ ...wheel, radius: WHEEL_RADIUS, face: 0.161 }));

function dial() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const pen = canvas.getContext('2d')!;
  pen.translate(128, 128);
  return pen;
}

function texture(pen: CanvasRenderingContext2D) {
  const map = new THREE.CanvasTexture(pen.canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

function circle(pen: CanvasRenderingContext2D, radius: number, color: string, width = 0) {
  pen.beginPath();
  pen.arc(0, 0, radius, 0, Math.PI * 2);
  if (width) {
    pen.strokeStyle = color;
    pen.lineWidth = width;
    pen.stroke();
  } else {
    pen.fillStyle = color;
    pen.fill();
  }
}

export function createWheelKit() {
  const rotor = dial();
  circle(rotor, 128, '#111319');
  circle(rotor, 91, '#767979');
  for (let radius = 52; radius < 91; radius += 4) circle(rotor, radius, '#56595b', 1);
  circle(rotor, 46, '#282b30');
  for (let index = 0; index < 36; index++) {
    rotor.rotate(Math.PI / 18);
    rotor.fillStyle = '#202129';
    rotor.fillRect(82, 0, 4, 4);
    rotor.fillRect(68, 4, 4, 4);
  }
  rotor.fillStyle = '#e24618';
  rotor.beginPath();
  rotor.roundRect(-98, -39, 37, 78, 12);
  rotor.fill();
  const rim = dial();
  rim.setLineDash([20, 12, 4, 12]);
  circle(rim, 101, '#d1ad58', 4);
  rim.setLineDash([]);
  circle(rim, 118, '#323943', 19);
  circle(rim, 122, '#d6d5cc', 3);
  circle(rim, 108, '#999fa7', 3);
  for (let index = 0; index < 10; index++) {
    rim.rotate(Math.PI / 5);
    rim.beginPath();
    rim.moveTo(12, -10);
    rim.lineTo(112, 3);
    rim.lineTo(112, 14);
    rim.lineTo(12, 9);
    rim.fillStyle = '#505962';
    rim.fill();
    rim.fillStyle = '#c3c8ce';
    rim.rotate(0.12);
    rim.fillRect(20, -10, 89, 3);
    rim.rotate(-0.12);
  }
  circle(rim, 27, '#292d33');
  circle(rim, 21, '#c9cdd0', 3);
  circle(rim, 14, '#c89444');
  circle(rim, 7, '#15171b');
  const spokes = Array.from({ length: 6 }, (_, level) => {
    const exposure = dial();
    exposure.globalCompositeOperation = 'lighter';
    const samples = level ? 24 : 1;
    exposure.globalAlpha = 1 / samples;
    for (let index = 0; index < samples; index++) {
      exposure.drawImage(rim.canvas, -128, -128);
      exposure.rotate(Math.PI / 5 * level / 5 / samples);
    }
    return texture(exposure);
  });
  const tread = new THREE.LatheGeometry([
    [0, -0.15], [0.26, -0.15], [0.31, -0.16], [0.335, -0.13], [0.34, -0.095],
    [0.34, 0.095], [0.335, 0.13], [0.31, 0.16], [0.26, 0.15], [0, 0.15],
  ].map(([radius, width]) => new THREE.Vector2(radius, width)), 48);
  const disc = new THREE.CircleGeometry(1, 48);
  const brake = texture(rotor);
  return { tread, disc, brake, spokes, dispose() {
    tread.dispose(); disc.dispose(); brake.dispose(); spokes.forEach(map => map.dispose());
  } };
}

export type Kit = ReturnType<typeof createWheelKit>;
export type WheelProps = { gear: React.RefObject<RunningGear>; kit: Kit };

export function RaceWheels({ gear, kit, axles = standard }: WheelProps & { axles?: Axle[] }) {
  const wheelbase = Math.max(...axles.map(wheel => wheel.x)) - Math.min(...axles.map(wheel => wheel.x));
  return axles.map((wheel, index) => <Wheel key={index} gear={gear} kit={kit} wheel={wheel} wheelbase={wheelbase} tire={axles === standard} />);
}

function Wheel({ gear, kit, wheel, wheelbase, tire }: WheelProps & { wheel: Axle; wheelbase: number; tire: boolean }) {
  const pivot = useRef<THREE.Group>(null);
  const hub = useRef<THREE.Mesh>(null);
  const detail = useRef<THREE.Group>(null);
  const finish = useRef<THREE.MeshStandardMaterial>(null);
  const side = Math.sign(wheel.y);
  const size = wheel.radius * 0.73;
  useFrame(() => {
    const state = gear.current;
    const steer = wheel.front ? steerAngle(state.curvature, wheelbase, wheel.y) : 0;
    pivot.current!.rotation.z = tire ? steer : 0;
    detail.current!.visible = state.close;
    const radians = wheelRoll(state.travel, wheel.radius, wheel.y, state.curvature, steer);
    hub.current!.rotation.z += side * radians;
    finish.current!.map = kit.spokes[Math.round(spokeBlur(radians) * (kit.spokes.length - 1))];
  }, -1);
  return <group ref={pivot} position={[wheel.x, wheel.y, wheel.radius]}>
    {tire && <mesh geometry={kit.tread}><meshStandardMaterial color="#242428" roughness={0.86} /></mesh>}
    <group ref={detail} position={[0, side * wheel.face, 0]} rotation={[-side * Math.PI / 2, 0, 0]} scale={size}>
      <mesh geometry={kit.disc}><meshStandardMaterial map={kit.brake} roughness={0.6} /></mesh>
      <mesh ref={hub} geometry={kit.disc} position={[0, 0, 0.022]}>
        <meshStandardMaterial ref={finish} map={kit.spokes[0]} metalness={0.48} roughness={0.31} transparent depthWrite={false} />
      </mesh>
    </group>
  </group>;
}

export function RacePanels({ number, color }: { number: string; color: string }) {
  const map = useMemo(() => {
    const pen = dial();
    pen.fillStyle = '#10151c';
    pen.fillRect(-128, -128, 256, 256);
    pen.fillStyle = color;
    pen.fillRect(-128, -128, 256, 25);
    pen.fillStyle = '#ffffff';
    pen.font = 'italic 900 202px sans-serif';
    pen.textAlign = 'center';
    pen.fillText(number, -5, 84, 225);
    return texture(pen);
  }, [number, color]);
  useEffect(() => () => map.dispose(), [map]);
  return <>{[1, -1].map(side => <mesh key={side} position={[-0.1, side * 1.002, 0.46]} rotation={[Math.PI / 2, 0, side > 0 ? Math.PI : 0, 'ZXY']}>
    <planeGeometry args={[0.7, 0.32]} /><meshStandardMaterial map={map} />
  </mesh>)}<mesh position={[-2.371, 0, 0.45]} rotation={[Math.PI / 2, 0, -Math.PI / 2, 'ZXY']}>
    <planeGeometry args={[0.46, 0.2]} /><meshStandardMaterial map={map} />
  </mesh></>;
}
