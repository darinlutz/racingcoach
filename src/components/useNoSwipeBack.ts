'use client';

import { useEffect } from 'react';

// Stops a trackpad's two-finger sideways swipe from going back a page while this component is mounted. On a Mac a
// scroll down that drifts sideways, where nothing can scroll sideways, is taken by the browser as "back" (Chrome and
// Safari's swipe navigation), so a long form scrolled with the trackpad would suddenly leave for the page before.
// `overscroll-behavior-x: none` turns that off in Chrome and Firefox; Safari also needs the sideways wheel event
// cancelled. A sideways scroll that something under the pointer can still take (a wide table, a map) is left alone.
export function useNoSwipeBack() {
  useEffect(() => {
    const html = document.documentElement;
    const body = document.body;
    const before = [html.style.overscrollBehaviorX, body.style.overscrollBehaviorX];
    html.style.overscrollBehaviorX = 'none';
    body.style.overscrollBehaviorX = 'none';

    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented || event.ctrlKey) return;
      if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
      for (let el = event.target instanceof Element ? event.target : null; el; el = el.parentElement) {
        if (el instanceof HTMLCanvasElement) return; // a map takes its own gestures
        if (el.scrollWidth > el.clientWidth) {
          const overflow = getComputedStyle(el).overflowX;
          if (overflow === 'auto' || overflow === 'scroll') {
            const canGo = event.deltaX < 0 ? el.scrollLeft > 0 : el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
            if (canGo) return;
          }
        }
      }
      event.preventDefault();
    };
    window.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      window.removeEventListener('wheel', onWheel);
      html.style.overscrollBehaviorX = before[0];
      body.style.overscrollBehaviorX = before[1];
    };
  }, []);
}
