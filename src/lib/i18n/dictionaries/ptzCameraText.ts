// The PTZ camera (docs/lighting/PTZ_CAMERA.md): the Live Racing page's Sim / Driver / Wheel / Auto buttons over the OBS
// video (src/components/PtzCameraButtons.tsx) and the Admin page's camera test (Lighting Control > PTZ Camera,
// src/components/PtzCameraTest.tsx), in English: ptzCamera of the dictionaries. Each language's translation
// (ptzCameraTextPt.ts ...) must have exactly its shape, {placeholders} included. The four button names are the owner's
// and the same in every language.

export const ptzCameraEn = {
  label: 'PTZ camera',
  shots: { sim: 'Sim', driver: 'Driver', wheel: 'Wheel', auto: 'Auto' },
  shotHints: {
    sim: 'Camera preset 1',
    driver: 'Camera preset 2',
    wheel: 'Camera preset 3',
    auto: 'Each preset in turn, held 1 minute each',
  },
  autoNow: 'Now {shot} · next in {s} s',
  noAgent: 'The Mac agent isn’t connected',
  noCamera: 'No camera set up on the Mac (ptz.json)',
  cameraError: 'Camera: {error}',
  failed: 'The camera command wasn’t sent. Try again.',
  tab: 'PTZ Camera',
  intro: 'The sim room’s PTZ camera, moved by your lighting agent on the Mac: the site sends it camera events, and the agent sends the camera the command on your home network. The Live Racing page shows Sim, Driver, Wheel and Auto over the OBS video to Admins.',
  agentsTitle: 'Agents',
  noAgents: 'No lighting agent is paired. Pair one in Agents & Controllers first.',
  online: 'Online',
  offline: 'Offline',
  configured: 'Camera set up ({protocol})',
  notConfigured: 'No camera set up on this Mac (ptz.json)',
  reachable: 'Last command reached the camera',
  unreachable: 'Last command failed',
  showing: 'Showing: {shot}',
  lastPreset: 'Last preset recalled: {n}',
  lastCommand: 'Last command: {when} ({ms} ms)',
  agentTooOld: 'This agent doesn’t know the camera yet: update it (lighting-agent/install.sh) and restart it.',
  shotsTitle: 'Shots, as on Live Racing',
  presetsTitle: 'Presets',
  recall: 'Go to {n}',
  store: 'Save {n}',
  home: 'Home',
  storeHint: 'Save stores the camera’s current position as that preset, replacing what it was. Aim the camera with its remote or its web page first.',
  storeConfirm: 'Save the camera’s current position as preset {n}? This replaces preset {n}.',
  sent: 'Sent: {what}',
  setupTitle: 'Set up on the Mac',
  setupSteps: 'Write ptz.json beside the agent’s config.json with the camera’s protocol and address, restart the agent, then test here. Step by step in docs/lighting/PTZ_CAMERA.md.',
  commandsTitle: 'Commands on the Mac',
};

export type PtzCameraText = typeof ptzCameraEn;
