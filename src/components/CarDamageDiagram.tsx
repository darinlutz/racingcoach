import { useId } from 'react';
import type { DamageArea, DamageStatus } from '@/lib/liveCarStatus';

// The followed driver's car from above, nose up, beside their tires and fuel on the Live Racing page and TV Broadcast
// Mode (DriverCarStatus): each area the simulator reports damaged is shaded red (ACC's front, rear, left, right and
// centre, or iRacing's damage variables' front and rear), so a hit to the right rear lights the rear and the right
// side. A damaged car with no area named (iRacing without those variables gives only the repair time) gets a red
// outline and no area shaded. The same drawing as the collector's Live
// Racing tab (CarDamageView.cs), in a 60 by 120 box.

const BODY =
  'M 30,2 C 42,2 49,8 50,20 L 52,44 C 53,60 53,80 52,96 L 51,108 C 50,115 45,118 38,118 L 22,118 C 15,118 10,115 9,108 L 8,96 C 7,80 7,60 8,44 L 10,20 C 11,8 18,2 30,2 Z';
const GLASS = 'M 17,38 C 22,34 38,34 43,38 L 41,50 C 34,48 26,48 19,50 Z';
const REAR_GLASS = 'M 19,84 C 26,86 34,86 41,84 L 42,92 C 34,94 26,94 18,92 Z';
const WHEELS = [
  [2, 22],
  [50, 22],
  [2, 82],
  [50, 82],
];
const AREAS: Record<DamageArea, { x: number; y: number; width: number; height: number }> = {
  front: { x: 0, y: 0, width: 60, height: 32 },
  rear: { x: 0, y: 88, width: 60, height: 32 },
  left: { x: 0, y: 32, width: 20, height: 56 },
  right: { x: 40, y: 32, width: 20, height: 56 },
  centre: { x: 20, y: 32, width: 20, height: 56 },
};
const RED = '#ef4444';

export default function CarDamageDiagram({
  damage,
  label,
  dark = false,
  className,
}: {
  damage: DamageStatus | null;
  label: string;
  dark?: boolean;
  className?: string;
}) {
  const clip = useId();
  const outlineOnly = !!damage?.damaged && !damage.areas?.length;
  return (
    <svg viewBox="0 0 60 120" className={className} role="img" aria-label={label}>
      <title>{label}</title>
      <defs>
        <clipPath id={clip}>
          <path d={BODY} />
        </clipPath>
      </defs>
      {WHEELS.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width={8} height={18} rx={2} fill={dark ? '#0b0d12' : 'currentColor'} opacity={dark ? 1 : 0.85} />
      ))}
      <path d={BODY} fill={dark ? '#3a3d45' : 'currentColor'} opacity={dark ? 1 : 0.25} />
      {damage?.areas?.length ? (
        <g clipPath={`url(#${clip})`}>
          {damage.areas.map((area) => (
            <rect key={area} {...AREAS[area]} fill={RED} opacity={0.8} />
          ))}
        </g>
      ) : null}
      <path d={GLASS} fill={dark ? '#1f2937' : 'currentColor'} opacity={dark ? 1 : 0.55} />
      <path d={REAR_GLASS} fill={dark ? '#1f2937' : 'currentColor'} opacity={dark ? 1 : 0.55} />
      <path
        d={BODY}
        fill="none"
        stroke={outlineOnly ? RED : dark ? '#9a9ca3' : 'currentColor'}
        strokeWidth={outlineOnly ? 3 : 1.5}
        strokeLinejoin="round"
        opacity={outlineOnly || dark ? 1 : 0.7}
      />
    </svg>
  );
}
