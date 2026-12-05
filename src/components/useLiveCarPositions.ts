'use client';

import { useEffect, useRef, useState } from 'react';
import type { MapCar } from '@/components/LiveTrackMap';

// Where each Live Racing car is shown round the lap (LapDistPct, 0-1), every frame: between the page's updates (once
// a second) each car keeps moving at its last speed (or pace round the lap), and eases to where the next update puts
// it. Shared by the 2D map and Circle view (LiveTrackMap) and the 3D map (LiveTrackMap3D), so they move the same way.

// Stop predicting this long after the last update (a dropped connection shouldn't send the car round the lap)
const MAX_PREDICT_S = 2;
// How quickly a car eases to where it should be (per second)
const EASE_RATE = 8;
// Further than this off (share of the lap) it jumps instead, e.g. after a reset or a tow
const SNAP_DISTANCE = 0.05;

// From a to b the short way round the lap (-0.5 to 0.5)
const wrapDelta = (a: number, b: number) => ((((b - a) % 1) + 1.5) % 1) - 0.5;

// cars: the page's latest; lapMeters: the lap's length, which turns speeds into shares of the lap; maxFps: at most
// this many updates a second (every frame without it)
export function useLiveCarPositions(cars: MapCar[], lapMeters: number, maxFps?: number): Record<string, number> {
  const carsRef = useRef(cars);
  const lengthRef = useRef(lapMeters);
  useEffect(() => {
    carsRef.current = cars;
    lengthRef.current = lapMeters;
  }, [cars, lapMeters]);
  const [shown, setShown] = useState<Record<string, number>>({});
  const frameMs = maxFps ? 1000 / maxFps : 0;
  useEffect(() => {
    const positions = new Map<string, number>();
    let last = 0;
    let id = 0;
    const tick = (now: number) => {
      if (frameMs && last && now - last < frameMs - 1) {
        id = requestAnimationFrame(tick);
        return;
      }
      const dt = last ? Math.min((now - last) / 1000, 0.25) : 0;
      last = now;
      const seen = new Set<string>();
      for (const car of carsRef.current) {
        if (car.pct == null) continue;
        seen.add(car.id);
        const elapsed = Math.min(Math.max((now - car.sampledAt) / 1000, 0), MAX_PREDICT_S);
        const length = lengthRef.current;
        const rate = car.rate ?? (length > 0 ? car.speed / length : 0);
        const target = car.moving ? (car.pct + rate * elapsed) % 1 : car.pct;
        const previous = positions.get(car.id);
        const delta = previous == null ? 0 : wrapDelta(previous, target);
        positions.set(
          car.id,
          previous == null || Math.abs(delta) > SNAP_DISTANCE ? target : (previous + delta * Math.min(1, dt * EASE_RATE) + 1) % 1
        );
      }
      for (const carId of positions.keys()) if (!seen.has(carId)) positions.delete(carId);
      setShown(Object.fromEntries(positions));
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, [frameMs]);
  return shown;
}
