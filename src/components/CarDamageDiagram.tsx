import { useId } from 'react';
import { DAMAGE_BAND_COLORS, damageBand, type DamageArea, type DamageStatus, type DamageZone } from '@/lib/liveCarStatus';

// The followed driver's car from above, nose up, beside their tires and fuel on the Live Racing page and TV Broadcast
// Mode (DriverCarStatus). The zones the collector's impact estimate says were hit (front, the corners, the sides, rear;
// from the lateral and longitudinal accelerations, kept until the car is reset to the pits) are shaded by how bad they
// are: yellow for minor (1-3), orange for moderate (4-6), red for severe (7-10). Areas the simulator itself reports
// damaged (ACC's front, rear, left, right and centre, or iRacing's damage variables') with no impact measured there are
// shaded orange, as their severity isn't known. A damaged car with neither (iRacing without those variables gives only
// the repair time) gets a red outline. The same drawing as the collector's Live Racing tab (CarDamageView.cs), in a 60
// by 120 box.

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
type Box = { x: number; y: number; width: number; height: number };
// The simulator's areas
const AREAS: Record<DamageArea, Box> = {
  front: { x: 0, y: 0, width: 60, height: 32 },
  rear: { x: 0, y: 88, width: 60, height: 32 },
  left: { x: 0, y: 32, width: 20, height: 56 },
  right: { x: 40, y: 32, width: 20, height: 56 },
  centre: { x: 20, y: 32, width: 20, height: 56 },
};
// The impact zones: the nose and tail across the car, the corners, the sides between them
const ZONES: Record<DamageZone, Box> = {
  front: { x: 14, y: 0, width: 32, height: 30 },
  frontLeft: { x: 0, y: 0, width: 22, height: 44 },
  frontRight: { x: 38, y: 0, width: 22, height: 44 },
  left: { x: 0, y: 40, width: 20, height: 40 },
  right: { x: 40, y: 40, width: 20, height: 40 },
  rearLeft: { x: 0, y: 76, width: 22, height: 44 },
  rearRight: { x: 38, y: 76, width: 22, height: 44 },
  rear: { x: 14, y: 90, width: 32, height: 30 },
};
const RED = DAMAGE_BAND_COLORS.severe;

const overlaps = (a: Box, b: Box) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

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
  const zones = damage?.zones ?? [];
  // The simulator's areas, unless an impact was measured there
  const areas = (damage?.areas ?? []).filter((area) => !zones.some((z) => overlaps(ZONES[z.zone], AREAS[area])));
  const outlineOnly = !!damage?.damaged && !areas.length && !zones.length;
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
      {areas.length || zones.length ? (
        <g clipPath={`url(#${clip})`}>
          {areas.map((area) => (
            <rect key={area} {...AREAS[area]} fill={DAMAGE_BAND_COLORS.moderate} opacity={0.85} />
          ))}
          {/* least severe first, so the worst is on top where zones overlap */}
          {[...zones]
            .sort((a, b) => a.severity - b.severity)
            .map(({ zone, severity }) => (
              <rect key={zone} {...ZONES[zone]} fill={DAMAGE_BAND_COLORS[damageBand(severity)]} opacity={0.85} data-zone={zone} data-severity={severity} />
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
