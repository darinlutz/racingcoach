// The 3D Virtual Circuit's camera rigs (docs/virtual-circuit.md): where each kind of camera wants to be and look,
// in the circuit's frame (meters east, north, up), from the followed car's pose. The scene eases the real camera
// towards that every frame (follow), so changes of shot and of car glide rather than jump. Pure; tested by
// scripts/virtual-circuit.test.mjs. Kinds are named so a future AI race director, or the Race Announcers, can ask
// for one (CameraRequest) without knowing how it's built.

import type { LinePose, TrackLine, Vec3 } from './centerline.ts';
import { poseAt, sideSign } from './centerline.ts';
import { pitEdges } from './pitRoad.ts';
import type { PitRoadDef } from './types.ts';
import type { Corner } from './autoLayout.ts';
import { cameraBasis, resolveCameras, resolvedCamera, type CameraSet } from '../broadcastCameras/cameraRules.ts';
import type { OutlineGeometry } from '../liveMap3d.ts';

export const CAMERA_KINDS = ['overview', 'director', 'orbit', 'helicopter', 'blimp', 'trackside', 'chase', 'onboard', 'battle', 'pit', 'cinematic', 'broadcast', 'cam1', 'cam2', 'cam3', 'cam4'] as const;
export type CameraKind = typeof CAMERA_KINDS[number];

// What a director asks for: a kind, which car (null: the leader or the selected driver), and optionally a camera
export type CameraRequest = { kind: CameraKind; carId?: string | null; cameraId?: string | null };

export type CameraShot = { eye: Vec3; target: Vec3; fov: number; label?: string };

// A fixed camera beside the track: a TV camera on a corner or a broadcast camera from the 3D Camera Manager
export type FixedCamera = { id: string; eye: Vec3; label: string; fov?: number; direction?: Vec3 };

const RAD = Math.PI / 180;
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const forward3 = (pose: LinePose): Vec3 => [pose.tangent[0], pose.tangent[1], 0];
const left3 = (pose: LinePose): Vec3 => [pose.left[0], pose.left[1], 0];

// The whole circuit from above one side, slowly going round (seconds turns it)
export function overviewShot(line: TrackLine, seconds: number, aspect: number): CameraShot {
  const { minX, maxX, minY, maxY, maxZ } = line.bounds;
  const center: Vec3 = [(minX + maxX) / 2, (minY + maxY) / 2, maxZ / 2];
  const radius = Math.hypot(maxX - minX, maxY - minY) / 2;
  const fov = 40;
  const fit = (radius * 1.15) / Math.tan((fov / 2) * RAD) / Math.min(1, aspect);
  const angle = -Math.PI / 2 + seconds * 0.02;
  const tilt = 52 * RAD; // from straight down
  return {
    eye: [center[0] + Math.cos(angle) * fit * Math.sin(tilt), center[1] + Math.sin(angle) * fit * Math.sin(tilt), center[2] + fit * Math.cos(tilt)],
    target: center,
    fov,
  };
}

// Above and behind the car, off to one side, drifting round it slowly like a helicopter holding station
export function helicopterShot(pose: LinePose, seconds: number): CameraShot {
  const swing = Math.sin(seconds * 0.07) * 0.6;
  const back = scale(forward3(pose), -70 * Math.cos(swing));
  const side = scale(left3(pose), 45 + 70 * Math.sin(swing));
  return { eye: add(add(add(pose.position, back), side), [0, 0, 55]), target: add(pose.position, scale(forward3(pose), 25)), fov: 32 };
}

// High and far, the TV blimp: the car small in a wide picture of its part of the circuit
export function blimpShot(line: TrackLine, pose: LinePose): CameraShot {
  const { minX, maxX, minY, maxY } = line.bounds;
  const center: Vec3 = [(minX + maxX) / 2, (minY + maxY) / 2, 0];
  // From the circuit's middle side of the car, so the infield is in the picture
  const away: Vec3 = [pose.position[0] - center[0], pose.position[1] - center[1], 0];
  const d = Math.hypot(away[0], away[1]) || 1;
  const eye: Vec3 = [pose.position[0] - (away[0] / d) * 260, pose.position[1] - (away[1] / d) * 260, pose.position[2] + 320];
  return { eye, target: pose.position, fov: 28 };
}

// Behind and above the car, looking ahead of it
export function chaseShot(pose: LinePose): CameraShot {
  const f = forward3(pose);
  const slope = Math.tan(pose.pitch);
  const eye = add(add(pose.position, scale(f, -7.8)), [0, 0, 2.45 - slope * 7.8]);
  return { eye, target: add(add(pose.position, scale(f, 9)), [0, 0, 0.65 + slope * 9]), fov: 54 };
}

export function onboardShot(pose: LinePose): CameraShot {
  const eye = add(pose.position, [0, 0, 1.95]);
  return { eye, target: add(add(eye, scale(forward3(pose), 30)), [0, 0, 30 * Math.tan(pose.pitch) - 1]), fov: 76 };
}

export function battleShot(pose: LinePose, rival: LinePose | null): CameraShot {
  if (!rival) return chaseShot(pose);
  const target = scale(add(pose.position, rival.position), 0.5);
  const gap = Math.hypot(...add(pose.position, scale(rival.position, -1)));
  const eye = add(add(target, scale(left3(pose), 16 + gap)), [0, 0, 10 + gap * 0.55]);
  return { eye, target, fov: 52 };
}

// Down the pit lane, from behind its middle
export function pitShot(line: TrackLine, pit: PitRoadDef): CameraShot {
  const mid = (pit.lane.from + ((pit.lane.to - pit.lane.from + 1) % 1) / 2) % 1;
  const pose = poseAt(line, mid);
  const lateral = scale(left3(pose), sideSign(line, pit.side));
  const [near, far] = pitEdges(line, pit, mid, pose.width);
  const target = add(pose.position, scale(lateral, pit.straight ? (near + far) / 2 : pose.width / 2 + pit.offset + pit.width / 2));
  return { eye: add(add(target, scale(forward3(pose), -45)), [0, 0, 16]), target, fov: 48 };
}

// The pit lane's TV cameras: three on the pit wall (between the track and pit road), at the lane's entry, middle and
// exit, 3.5 m up. A car on pit road is watched by the next camera it is coming towards (the exit camera once it has
// passed them all, looking back), stopped by the nearest; zoomed to keep the car about 14 m across the picture, so it
// cuts from camera to camera as the car goes down the lane, as TV does
export type PitCamera = { id: string; eye: Vec3; pct: number };
export function pitLaneCameras(line: TrackLine, pit: PitRoadDef): PitCamera[] {
  const span = (pit.lane.to - pit.lane.from + 1) % 1;
  const sign = sideSign(line, pit.side);
  return [0.12, 0.5, 0.88].map((share, index) => {
    const pct = (pit.lane.from + span * share) % 1;
    const pose = poseAt(line, pct);
    const out = pit.straight ? pitEdges(line, pit, pct, pose.width)[0] - 0.6 : pose.width / 2 + pit.offset * 0.5;
    const eye: Vec3 = [pose.position[0] + pose.left[0] * sign * out, pose.position[1] + pose.left[1] * sign * out, pose.position[2] + 3.5];
    return { id: `pit:${index + 1}`, eye, pct };
  });
}

export function pitLaneShot(cameras: PitCamera[], car: { pct: number; position: Vec3; stopped: boolean }): CameraShot | null {
  if (!cameras.length) return null;
  const ahead = (pct: number) => (pct - car.pct + 1.5) % 1 - 0.5;
  let camera = cameras[cameras.length - 1];
  if (car.stopped) {
    camera = cameras.reduce((best, c) => (Math.abs(ahead(c.pct)) < Math.abs(ahead(best.pct)) ? c : best));
  } else {
    const coming = cameras.filter(c => ahead(c.pct) > 0.0005).sort((a, b) => ahead(a.pct) - ahead(b.pct));
    if (coming.length) camera = coming[0];
  }
  const target: Vec3 = [car.position[0], car.position[1], car.position[2] + 0.8];
  const distance = Math.hypot(camera.eye[0] - target[0], camera.eye[1] - target[1], camera.eye[2] - target[2]);
  const fov = Math.min(50, Math.max(8, (2 * Math.atan(7 / Math.max(1, distance)) * 180) / Math.PI));
  return { eye: camera.eye, target, fov, label: camera.id };
}

export function cinematicShot(pose: LinePose, seconds: number): CameraShot {
  const angle = seconds * 0.17;
  const radius = 19 + 7 * Math.cos(angle);
  return { eye: add(pose.position, [radius * Math.cos(angle), radius * Math.sin(angle), 9 + 4 * Math.sin(angle)]), target: add(pose.position, [0, 0, 0.8]), fov: 36 };
}

export function replayCraneShot(pose: LinePose, progress: number): CameraShot {
  const phase = Math.max(0, Math.min(1, (progress - 0.68) / 0.32));
  const lift = phase * phase * (3 - 2 * phase);
  const along = 7 + lift * 11;
  const across = 4 + lift * 15;
  const eye = add(add(pose.position, scale(forward3(pose), along)), scale(left3(pose), across));
  return {
    eye: add(eye, [0, 0, 2.1 + along * Math.tan(pose.pitch) + 13 * lift]),
    target: add(pose.position, [0, 0, 0.85]),
    fov: 31 + 9 * lift,
  };
}

// The fixed camera nearest the car, zoomed so the car stays about the same size as it comes and goes, like a TV camera
export function tracksideShot(cameras: FixedCamera[], pose: LinePose): CameraShot | null {
  if (cameras.length === 0) return null;
  let best = cameras[0];
  let bestD = Infinity;
  for (const cam of cameras) {
    const d = Math.hypot(cam.eye[0] - pose.position[0], cam.eye[1] - pose.position[1]);
    if (d < bestD) {
      bestD = d;
      best = cam;
    }
  }
  const distance = Math.hypot(best.eye[0] - pose.position[0], best.eye[1] - pose.position[1], best.eye[2] - pose.position[2]);
  // About 22 m of picture height at the car
  const fov = best.fov ?? Math.min(55, Math.max(4, (2 * Math.atan(11 / Math.max(1, distance))) / RAD));
  return { eye: best.eye, target: add(pose.position, [0, 0, 0.8]), fov, label: best.label };
}

// A broadcast camera exactly as the 3D Camera Manager placed it: its own position, direction and field of view
export function fixedShot(camera: FixedCamera): CameraShot {
  const dir = camera.direction ?? [0, 1, -0.3];
  return { eye: camera.eye, target: add(camera.eye, scale(dir, 100)), fov: camera.fov ?? 40, label: camera.label };
}

// The Live Racing 3D map's four broadcast cameras (the 3D Camera Manager's: a track's own, else the defaults, else the
// built-in ones; resolveCameras), exactly where they stand there: the same local frame and height reference as the
// track line (both from liveMap3d.ts' outlineGeometry), so nothing is converted
export function broadcastFixedCameras(geometry: OutlineGeometry, set: CameraSet | null | undefined): FixedCamera[] {
  return resolveCameras(set).map((cam) => {
    const c = resolvedCamera(geometry, cam);
    return { id: `cam:${cam.number}`, eye: [c.eye[0], c.eye[1], c.altitude] as Vec3, label: `Cam ${cam.number}`, fov: c.fov, direction: cameraBasis(c).forward };
  });
}

// TV cameras on the outside of each corner, a little after its apex, 25-40 m back and 6-9 m up, and one opposite the
// start/finish line. Provisional: a track's own cameras (configuration or the Camera Manager) come first
export function autoTracksideCameras(line: TrackLine, corners: Corner[], heightAt: (x: number, y: number) => number): FixedCamera[] {
  const cams: FixedCamera[] = [];
  const place = (pct: number, sign: number, back: number, up: number, label: string) => {
    const pose = poseAt(line, pct);
    const offset = sign * (pose.width / 2 + back);
    const x = pose.position[0] + pose.left[0] * offset;
    const y = pose.position[1] + pose.left[1] * offset;
    cams.push({ id: `auto:${cams.length + 1}`, eye: [x, y, Math.max(heightAt(x, y), pose.position[2]) + up], label });
  };
  corners.forEach((corner, i) => {
    const mid = corner.to >= corner.from ? (corner.from + corner.to) / 2 : (((corner.from + corner.to + 1) / 2) % 1);
    place(mid, -corner.sign, corner.minRadius < 90 ? 38 : 26, corner.minRadius < 90 ? 9 : 6, `TV ${i + 1}`);
  });
  place(0.01, line.clockwise ? 1 : -1, 30, 12, 'TV S/F');
  return cams;
}

// Eases a vector towards a goal: rate per second, frame-rate independent
export function follow(current: Vec3, goal: Vec3, rate: number, dt: number): Vec3 {
  const k = 1 - Math.exp(-rate * Math.max(0, dt));
  return [current[0] + (goal[0] - current[0]) * k, current[1] + (goal[1] - current[1]) * k, current[2] + (goal[2] - current[2]) * k];
}
export function followScalar(current: number, goal: number, rate: number, dt: number): number {
  return current + (goal - current) * (1 - Math.exp(-rate * Math.max(0, dt)));
}

// three.js has y up and z towards the viewer: the circuit's (east, north, up) as three.js' (x, y, z)
export const toThree = ([x, y, z]: Vec3): Vec3 => [x, z, -y];
