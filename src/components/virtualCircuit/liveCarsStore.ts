'use client';

import type { MapCar } from '@/components/LiveTrackMap';
import type { LiveWeather } from '@/lib/liveWeather';
import type { CameraCue } from '@/lib/broadcastCues';

// The Live Racing page's cars per track, as LiveRacing builds them for its maps each update, handed to the 3D Virtual
// Circuit tab without a second poller: LiveRacing publishes after each render and the tab reads them (a subscription
// for the list of cars, a plain read every frame for where they are). One store per page.

// weather: the sim's weather now at that track, from a live driver there (null when no collector sent it)
export type LiveTrackCars = { trackKey: string | null; trackName: string; cars: MapCar[]; weather?: LiveWeather | null };

// The camera cue of the commentary line playing now (src/lib/broadcastCues.ts), for the 3D tab's director: whose
// commentary it was (driverId, the page's focused driver) and when it started (at, Date.now())
export type LiveCameraCue = { driverId: number; cue: CameraCue; at: number };

export type LiveCarsStore = {
  publish: (tracks: LiveTrackCars[]) => void;
  get: () => LiveTrackCars[];
  subscribe: (listener: () => void) => () => void;
  // Read when the scene needs it, so no listeners
  setCue: (cue: LiveCameraCue | null) => void;
  getCue: () => LiveCameraCue | null;
};

export function createLiveCarsStore(): LiveCarsStore {
  let tracks: LiveTrackCars[] = [];
  let cue: LiveCameraCue | null = null;
  const listeners = new Set<() => void>();
  return {
    publish(next) {
      tracks = next;
      for (const listener of listeners) listener();
    },
    get: () => tracks,
    setCue(next) {
      cue = next;
    },
    getCue: () => cue,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
