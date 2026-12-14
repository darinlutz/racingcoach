'use client';

import type { LiveCarInput } from '@/lib/virtualCircuit/carMotion';
import type { LiveCameraCue } from './liveCarsStore';
import type { SceneCue } from './VirtualCircuitScene';

// The announcers' camera cues for the 3D Virtual Circuit's director, on the Live Racing page's tab and TV Broadcast
// Mode alike (src/lib/broadcastCues.ts)

// What the scene asks for every frame: the live page's camera cue (src/lib/broadcastCues.ts), its subject and rival found
// among the scene's cars. The followed driver is their own car (driver:<id>); a car index is looked up in the followed
// driver's session, so a cue never points at a car in another race. Nothing while no cue holds
export function createCueResolver(): (cue: LiveCameraCue | null, cars: LiveCarInput[]) => SceneCue | null {
  let last: { cue: LiveCameraCue | null; cars: LiveCarInput[]; scene: SceneCue | null } = { cue: null, cars: [], scene: null };
  let id = 0;
  return (cue, cars) => {
      if (cue === last.cue && cars === last.cars) return last.scene;
      let scene: SceneCue | null = null;
      if (cue) {
        const left = cue.at + cue.cue.holdMs - Date.now();
        const followed = cars.find((c) => c.id === `driver:${cue.driverId}`);
        const inSession = (idx: number | null) =>
          idx == null || !followed ? null : (cars.find((c) => c.session === followed.session && c.idx === idx)?.id ?? null);
        const carId = cue.cue.user ? (followed?.id ?? null) : inSession(cue.cue.carIdx);
        if (left > 0) {
          if (cue !== last.cue) id += 1;
          scene = { id, kind: cue.cue.kind, carId, rivalId: inSession(cue.cue.rivalIdx), until: performance.now() + left };
        }
      }
      last = { cue, cars, scene };
      return scene;
  };
}
