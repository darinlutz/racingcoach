// The sim room's PTZ camera (docs/lighting/PTZ_CAMERA.md): which shot the Live Racing page's Sim / Driver / Wheel /
// Auto buttons picked, and which camera preset that means at any moment. Pure: no I/O, timers or imports, so the
// website, Node's test runner and the Mac's lighting agent (lighting-agent/lib/ptz.ts) all read it as it is.
//
// Auto never runs a timer on the server: the state says when Auto started, on which shot and how long each is held,
// so the shot at any moment is worked out from the clock (shotAt). The agent on the Mac moves the camera when the shot
// changes, and the page shows the same shot, without either one telling the other.

export const CAMERA_SHOTS = ['sim', 'driver', 'wheel'] as const;
export type CameraShot = (typeof CAMERA_SHOTS)[number];
export const CAMERA_SELECTIONS = [...CAMERA_SHOTS, 'auto'] as const;
export type CameraSelection = (typeof CAMERA_SELECTIONS)[number];

// Sim is Preset 1, Driver Preset 2, Wheel Preset 3 (the camera's own preset numbers)
export const SHOT_PRESETS: Record<CameraShot, number> = { sim: 1, driver: 2, wheel: 3 };

// Auto holds each shot this long
export const AUTO_HOLD_MS = 60_000;

// The presets the Admin page's camera test may recall or store (most PTZ cameras have far more; these are enough to test)
export const MAX_TEST_PRESET = 9;

export type CameraState = {
  selection: CameraSelection;
  // Auto's first shot, from startedAtMs (server time); ignored unless selection is auto
  autoStart: CameraShot;
  startedAtMs: number;
  holdMs: number;
};

export type CameraCommand = { action: 'recall' | 'store'; preset: number } | { action: 'home' };

// The default: Sim
export const defaultCameraState = (now: number): CameraState => ({ selection: 'sim', autoStart: 'sim', startedAtMs: now, holdMs: AUTO_HOLD_MS });

const isShot = (value: unknown): value is CameraShot => typeof value === 'string' && (CAMERA_SHOTS as readonly string[]).includes(value);
export const isCameraSelection = (value: unknown): value is CameraSelection =>
  typeof value === 'string' && (CAMERA_SELECTIONS as readonly string[]).includes(value);

// The shot showing at `now`: the picked one, or Auto's turn through Sim, Driver, Wheel from where it started
export function shotAt(state: CameraState, now: number): CameraShot {
  if (state.selection !== 'auto') return state.selection;
  const turns = Math.floor(Math.max(0, now - state.startedAtMs) / Math.max(1000, state.holdMs));
  return CAMERA_SHOTS[(CAMERA_SHOTS.indexOf(state.autoStart) + turns) % CAMERA_SHOTS.length];
}

// When Auto moves to its next shot (server time), or null when it isn't on Auto
export function nextSwitchAt(state: CameraState, now: number): number | null {
  if (state.selection !== 'auto') return null;
  const hold = Math.max(1000, state.holdMs);
  const turns = Math.floor(Math.max(0, now - state.startedAtMs) / hold);
  return state.startedAtMs + (turns + 1) * hold;
}

export const nextShot = (shot: CameraShot): CameraShot => CAMERA_SHOTS[(CAMERA_SHOTS.indexOf(shot) + 1) % CAMERA_SHOTS.length];

// A button pressed. Pressing the one already active changes nothing (they're sticky); Auto starts at once on the shot
// after the one showing, then moves on every holdMs
export function selectCamera(state: CameraState, selection: CameraSelection, now: number): CameraState {
  if (selection === state.selection) return state;
  if (selection === 'auto') return { selection, autoStart: nextShot(shotAt(state, now)), startedAtMs: now, holdMs: AUTO_HOLD_MS };
  return { selection, autoStart: state.autoStart, startedAtMs: now, holdMs: AUTO_HOLD_MS };
}

// A state from the event stream or a request; null when it isn't one
export function parseCameraState(value: unknown): CameraState | null {
  const v = (value && typeof value === 'object' ? value : null) as Record<string, unknown> | null;
  if (!v || !isCameraSelection(v.selection) || !isShot(v.autoStart)) return null;
  const startedAtMs = v.startedAtMs;
  const holdMs = v.holdMs;
  if (typeof startedAtMs !== 'number' || !Number.isFinite(startedAtMs)) return null;
  if (typeof holdMs !== 'number' || !Number.isFinite(holdMs) || holdMs < 1000 || holdMs > 3_600_000) return null;
  return { selection: v.selection, autoStart: v.autoStart, startedAtMs, holdMs };
}

export function parseCameraCommand(value: unknown): CameraCommand | null {
  const v = (value && typeof value === 'object' ? value : null) as Record<string, unknown> | null;
  if (!v) return null;
  if (v.action === 'home') return { action: 'home' };
  if ((v.action === 'recall' || v.action === 'store') && Number.isInteger(v.preset) && (v.preset as number) >= 1 && (v.preset as number) <= MAX_TEST_PRESET) {
    return { action: v.action, preset: v.preset as number };
  }
  return null;
}

// What the agent says about the camera in its heartbeat (never the camera's address or credentials)
export type CameraAgentStatus = {
  configured: boolean;
  protocol: string | null;
  // The last command reached the camera
  reachable: boolean | null;
  shot: CameraShot | null;
  preset: number | null;
  lastCommandAtUtc: string | null;
  lastError: string | null;
  latencyMs: number | null;
};
