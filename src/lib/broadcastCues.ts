// Camera cues: what a commentary is about, sent with its lines so the 3D Virtual Circuit's director (on the Live Racing
// page and the TV) cuts to it as the announcers speak (docs/virtual-circuit.md, "Broadcast cameras"). Pure, no imports.
//
// A cue names cars by the session's car index (iRacing's CarIdx), with `user` for the followed driver's own car, as
// the clients know both; it never says where on the track anything is (the cars' positions do).

export const CAMERA_CUE_KINDS = ['pit', 'battle', 'overtake', 'incident', 'start', 'finish', 'leader', 'fastestLap'] as const;
export type CameraCueKind = (typeof CAMERA_CUE_KINDS)[number];

export type CameraCue = {
  kind: CameraCueKind;
  // The car the camera should be on: the followed driver's own (user), else the car with this index, else none (the
  // director's own choice, e.g. the start)
  user: boolean;
  carIdx: number | null;
  // The other car in a battle or pass, when known
  rivalIdx: number | null;
  // How long the shot should hold at least, ms
  holdMs: number;
};

// How long each kind holds by default: a pit stop until the car leaves pit road (the client also holds while it's on
// it), a pass or battle long enough to see it, the start a wide look at the field
export const CUE_HOLD_MS: Record<CameraCueKind, number> = {
  pit: 12_000,
  battle: 10_000,
  overtake: 8_000,
  incident: 8_000,
  start: 14_000,
  finish: 12_000,
  leader: 8_000,
  fastestLap: 6_000,
};

export function cameraCue(kind: CameraCueKind, target: { user?: boolean; carIdx?: number | null; rivalIdx?: number | null } = {}): CameraCue {
  return { kind, user: !!target.user, carIdx: target.carIdx ?? null, rivalIdx: target.rivalIdx ?? null, holdMs: CUE_HOLD_MS[kind] };
}

// A cue as received (from JSON): checked, else null
export function parseCameraCue(value: unknown): CameraCue | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Record<string, unknown>;
  if (!CAMERA_CUE_KINDS.includes(v.kind as CameraCueKind)) return null;
  const index = (x: unknown) => (typeof x === 'number' && Number.isInteger(x) && x >= 0 && x < 256 ? x : null);
  const hold = typeof v.holdMs === 'number' && v.holdMs > 0 && v.holdMs <= 60_000 ? v.holdMs : CUE_HOLD_MS[v.kind as CameraCueKind];
  return { kind: v.kind as CameraCueKind, user: v.user === true, carIdx: index(v.carIdx), rivalIdx: index(v.rivalIdx), holdMs: hold };
}
