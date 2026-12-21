'use client';

import type { MapCar } from '@/components/LiveTrackMap';

// The Live Racing page's cars per track, as LiveRacing builds them for its maps each update, handed to the 3D Virtual
// Circuit tab without a second poller: LiveRacing publishes after each render and the tab reads them (a subscription
// for the list of cars, a plain read every frame for where they are). One store per page.

export type LiveTrackCars = { trackKey: string | null; trackName: string; cars: MapCar[] };

export type LiveCarsStore = {
  publish: (tracks: LiveTrackCars[]) => void;
  get: () => LiveTrackCars[];
  subscribe: (listener: () => void) => () => void;
};

export function createLiveCarsStore(): LiveCarsStore {
  let tracks: LiveTrackCars[] = [];
  const listeners = new Set<() => void>();
  return {
    publish(next) {
      tracks = next;
      for (const listener of listeners) listener();
    },
    get: () => tracks,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
