'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { gearLabel } from '@/components/SteeringWheel';
import { useLanguage } from '@/components/LanguageProvider';
import { useUnits } from '@/components/UnitsProvider';
import { formatters } from '@/lib/visualCoaching/format';
import { steeringRates, type Evidence } from '@/lib/visualCoaching/evidence';
import { indexOf } from '@/lib/visualCoaching/align';
import { LANGUAGE_LOCALES } from '@/lib/i18n/languages';
import type { LessonAction } from '@/lib/visualCoaching/lessonSchema';
import type { TelemetrySegment } from '@/lib/visualCoaching/segment';
import { COLORS, type Layers, type Subscribe } from './playerTypes';

type Readouts = {
  angle: HTMLElement | null; dir: HTMLElement | null; rate: HTMLElement | null; speed: HTMLElement | null; gear: HTMLElement | null;
  brake: HTMLElement | null; throttle: HTMLElement | null;
};
const EMPTY_READOUTS = (): Readouts => ({ angle: null, dir: null, rate: null, speed: null, gear: null, brake: null, throttle: null });

class ReadoutRegistry {
  readonly elements: Record<'driver' | 'reference', Readouts> = {
    driver: EMPTY_READOUTS(),
    reference: EMPTY_READOUTS(),
  };
  private readonly callbacks = new Map<string, (el: HTMLElement | null) => void>();

  // A stable ref callback per readout, so React doesn't detach and reattach it on every render
  bind(which: 'driver' | 'reference', key: keyof Readouts) {
    const id = `${which}.${key}`;
    let callback = this.callbacks.get(id);
    if (!callback) {
      callback = (el) => {
        this.elements[which][key] = el;
      };
      this.callbacks.set(id, callback);
    }
    return callback;
  }
}

// One steering wheel turned by the recorded SteeringWheelAngle (+ left, so counterclockwise), at the wheel's own
// angle: one degree on the screen is one degree of the driver's wheel, never scaled
function Wheel({ color, label, dashed, wheelRef, missing }: { color: string; label: string; dashed: boolean; wheelRef: React.RefObject<SVGGElement | null>; missing: string | null }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg viewBox="-110 -110 220 220" className="h-full max-h-56 w-full" role="img" aria-label={label}>
      <defs>
        <linearGradient id={`${id}-rim`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#4a505a" />
          <stop offset="1" stopColor="#15181c" />
        </linearGradient>
      </defs>
      {/* The fixed scale: straight ahead at the top, a tick every 30° */}
      <circle r={104} fill="none" stroke={color} strokeOpacity={0.35} strokeWidth={2} strokeDasharray={dashed ? '6 4' : undefined} />
      {Array.from({ length: 12 }, (_, i) => i * 30).map((a) => {
        const r = (a * Math.PI) / 180;
        return <line key={a} x1={Math.sin(r) * 98} y1={-Math.cos(r) * 98} x2={Math.sin(r) * 108} y2={-Math.cos(r) * 108} stroke="currentColor" strokeOpacity={a === 0 ? 0.9 : 0.35} strokeWidth={a === 0 ? 2.5 : 1.2} />;
      })}
      {missing ? (
        <text textAnchor="middle" dy="0.35em" fontSize="16" fill="currentColor" opacity={0.7}>{missing}</text>
      ) : (
        <g ref={wheelRef}>
          <circle r={82} fill="none" stroke={`url(#${id}-rim)`} strokeWidth={16} />
          <circle r={82} fill="none" stroke={color} strokeOpacity={0.55} strokeWidth={2} />
          <path d="M-74,-6 L-24,-14 L24,-14 L74,-6 L74,8 L24,14 L-24,14 L-74,8 Z" fill="#23272e" />
          <path d="M-14,14 L14,14 L10,74 L-10,74 Z" fill="#23272e" />
          <circle r={24} fill="#16191d" stroke={color} strokeWidth={2} />
          {/* The top mark: where straight ahead is on the wheel */}
          <rect x={-5} y={-91} width={10} height={18} rx={2} fill={color} />
        </g>
      )}
    </svg>
  );
}

// SteeringWheelAnimator in the design's terms: the driver's and the reference's wheels side by side, each turned by its
// own lap's recorded angle at the frame, with the angle, direction, current rate, speed and gear, and the area's
// measured peak and fastest movement
export default function SteeringWheels({
  driver,
  reference,
  evidence,
  overlays,
  layers,
  subscribe,
}: {
  driver: TelemetrySegment;
  reference: TelemetrySegment;
  evidence: Evidence[];
  overlays: LessonAction[];
  layers: Layers;
  subscribe: Subscribe;
}) {
  const { t, language } = useLanguage();
  const text = t.visualCoaching.player;
  const units = useUnits();
  const f = useMemo(() => formatters(units, LANGUAGE_LOCALES[language]), [units, language]);
  const wheels = { driver: useRef<SVGGElement>(null), reference: useRef<SVGGElement>(null) };
  // The readouts the frame loop writes into, kept outside React so rendering never reads them
  const [readouts] = useState(() => new ReadoutRegistry());
  const rates = useMemo(() => ({ driver: steeringRates(driver), reference: steeringRates(reference) }), [driver, reference]);

  useEffect(
    () =>
      subscribe((frame) => {
        for (const which of ['driver', 'reference'] as const) {
          const fr = frame[which];
          const deg = fr.steering;
          const g = wheels[which].current;
          if (g && Number.isFinite(deg)) g.setAttribute('transform', `rotate(${(-deg).toFixed(1)})`);
          const r = readouts.elements[which];
          if (r.angle) r.angle.textContent = Number.isFinite(deg) ? f.deg(Math.abs(deg)) : '–';
          if (r.dir) r.dir.textContent = !Number.isFinite(deg) ? '' : Math.abs(deg) < 1 ? text.straight : deg > 0 ? text.left : text.right;
          const seg = which === 'driver' ? driver : reference;
          const rate = rates[which][Math.round(indexOf(seg.dist, fr.dist))];
          if (r.rate) r.rate.textContent = Number.isFinite(rate) ? f.degPerS(Math.abs(rate)) : '–';
          if (r.speed) r.speed.textContent = Number.isFinite(fr.speed) ? f.speed(fr.speed) : '–';
          if (r.gear) r.gear.textContent = gearLabel(fr.gear);
          // The pedal bars: the recorded share, as is (a missing channel leaves the bar empty)
          for (const pedal of ['brake', 'throttle'] as const) {
            const bar = r[pedal];
            if (!bar) continue;
            const v = fr[pedal];
            bar.style.transform = `scaleY(${Number.isFinite(v) ? Math.min(1, Math.max(0, v)).toFixed(3) : 0})`;
          }
        }
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [subscribe, driver, reference, rates, f, text]
  );

  const peak = evidence.find((e) => e.id === 'ev-peak-steering');
  const fastest = evidence.find((e) => e.id === 'ev-steering-rate');
  const annotation = overlays.find((o): o is Extract<LessonAction, { type: 'showAnnotation' }> => o.type === 'showAnnotation' && o.anchor === 'wheels');

  const column = (which: 'driver' | 'reference') => {
    const seg = which === 'driver' ? driver : reference;
    const color = COLORS[which];
    const shown = layers[which];
    const set = (key: keyof Readouts) => readouts.bind(which, key);
    const peakValue = which === 'driver' ? peak?.driverValue : peak?.referenceValue;
    const fastestValue = which === 'driver' ? fastest?.driverValue : fastest?.referenceValue;
    return (
      <div className={`flex min-w-0 flex-1 flex-col items-center gap-2 ${shown ? '' : 'opacity-25'}`}>
        <div className="flex items-center gap-2 text-sm font-bold" style={{ color }}>
          <svg width="22" height="6" aria-hidden>
            <line x1="0" y1="3" x2="22" y2="3" stroke={color} strokeWidth="3" strokeDasharray={which === 'reference' ? '6 4' : undefined} />
          </svg>
          {which === 'driver' ? text.driver : text.reference}
        </div>
        <div className="w-full max-w-56 text-muted-foreground">
          <Wheel color={color} label={which === 'driver' ? text.driver : text.reference} dashed={which === 'reference'} wheelRef={wheels[which]} missing={seg.available.steering ? null : text.steeringMissing} />
        </div>
        {layers.pedals && (
          <div className="flex items-end gap-3 text-[10px] text-muted-foreground" data-testid={`pedals-${which}`}>
            {(['brake', 'throttle'] as const).map((pedal) => (
              <div key={pedal} className="flex flex-col items-center gap-1">
                <div className="relative h-14 w-4 overflow-hidden rounded-sm border border-border bg-secondary" role="img" aria-label={pedal === 'brake' ? text.brakeLabel : text.throttleLabel}>
                  <div
                    ref={set(pedal)}
                    className="absolute inset-0 origin-bottom"
                    style={{ transform: 'scaleY(0)', backgroundColor: pedal === 'brake' ? '#ef4444' : '#22c55e', opacity: seg.available[pedal] ? 1 : 0 }}
                  />
                </div>
                <span>{pedal === 'brake' ? text.brakeLabel : text.throttleLabel}</span>
              </div>
            ))}
          </div>
        )}
        <dl className="grid w-full max-w-60 grid-cols-2 gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">{text.angle}</dt>
          <dd className="text-right font-mono tabular-nums"><span ref={set('angle')}>–</span> <span ref={set('dir')} className="text-muted-foreground" /></dd>
          <dt className="text-muted-foreground">{text.rate}</dt>
          <dd className="text-right font-mono tabular-nums" ref={set('rate')}>–</dd>
          <dt className="text-muted-foreground">{text.peak}</dt>
          <dd className="text-right font-mono tabular-nums">{peakValue != null ? f.deg(peakValue) : '–'}</dd>
          <dt className="text-muted-foreground">{t.visualCoaching.metrics.peakSteeringRate}</dt>
          <dd className="text-right font-mono tabular-nums">{fastestValue != null ? f.degPerS(fastestValue) : '–'}</dd>
          <dt className="text-muted-foreground">{text.speedLabel}</dt>
          <dd className="text-right font-mono tabular-nums" ref={set('speed')}>–</dd>
          <dt className="text-muted-foreground">{text.gear}</dt>
          <dd className="text-right font-mono tabular-nums" ref={set('gear')}>–</dd>
        </dl>
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col gap-3 p-3">
      <div className="flex flex-1 gap-4">
        {column('driver')}
        {column('reference')}
      </div>
      {layers.annotations && annotation && (
        <div className="rounded-md border border-amber-500/60 bg-amber-500/10 px-3 py-2 text-center text-sm font-semibold text-amber-500">{annotation.text}</div>
      )}
    </div>
  );
}
