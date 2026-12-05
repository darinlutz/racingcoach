'use client';

import { useLanguage } from '@/components/LanguageProvider';
import { BASE_LAP_COLOR, COMPARE_LAP_COLOR } from '@/lib/lapCharts';
import type { ViewerHit } from './Track3DViewer';
import type { HoverInfo } from './useTelemetryWalls';

// The floating readout beside the pointer when it's on a lap's line or wall in 3D Track Analysis: that lap's own
// recorded sample at the point. Flips to the other side near the viewport's right and bottom edges.
export default function TrackHoverTooltip({ hit, info }: { hit: ViewerHit; info: HoverInfo }) {
  const { t } = useLanguage();
  const color = info.lap === 'target' ? BASE_LAP_COLOR : COMPARE_LAP_COLOR;
  const left = hit.x > 260;
  const up = hit.y > 260;
  return (
    <div
      className="pointer-events-none absolute z-20 w-60 rounded-lg border border-white/10 bg-black/75 px-3 py-2 text-[11px] text-slate-100 shadow-xl backdrop-blur"
      style={{
        left: left ? undefined : hit.x + 14,
        right: left ? `calc(100% - ${hit.x - 14}px)` : undefined,
        top: up ? undefined : hit.y + 14,
        bottom: up ? `calc(100% - ${hit.y - 14}px)` : undefined,
      }}
      role="tooltip"
    >
      <p className="mb-1 flex items-center gap-1.5 font-semibold">
        <span className="inline-block h-1 w-4 rounded-full" style={{ backgroundColor: color }} />
        {info.title}
      </p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {info.rows.map((r) => (
          <div key={r.label} className="contents">
            <dt className="text-slate-400">{r.label}</dt>
            <dd className="tele-num text-right" style={r.color ? { color: r.color } : undefined}>
              {r.value}
            </dd>
          </div>
        ))}
      </dl>
      {info.note && <p className="mt-1 text-amber-200">{info.note}</p>}
      <p className="mt-1 text-slate-400">{t.track3d.walls.tooltip.click}</p>
    </div>
  );
}
