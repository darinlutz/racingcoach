import { NextResponse } from 'next/server';
import { agentStatus } from '@/lib/lighting/agentStatus';
import { listLightingDevices } from '@/lib/lighting/devices';
import { cameraState, emitCameraCommand, setCameraState } from '@/lib/lighting/hub';
import { lightingAdmin, lightingError, overLightingAttempts } from '@/lib/lighting/routeHelpers';
import { isCameraSelection, parseCameraCommand, selectCamera } from '@/lib/ptz/cameraModel';
import { readJsonLimited } from '@/lib/requestBody';

// The sim room's PTZ camera (docs/lighting/PTZ_CAMERA.md), through the account's own lighting agent on the Mac: the
// site never reaches the camera, it only puts camera events on the agent's event stream (src/lib/lighting/hub.ts).
//
// GET answers { state, serverNow, agents }: the camera state (Sim, Driver, Wheel or Auto, src/lib/ptz/cameraModel.ts),
// the server's clock (so the page shows Auto's shot as the agent moves the camera) and each paired agent's camera
// report from its heartbeat (never the camera's address). POST { selection } picks a shot (the Live Racing page's
// buttons; pressing the active one sends its preset again), or { command: { action, preset? } } is the Admin page's
// camera test (recall or store presets 1-9, or home). Admins only, off with LIGHTING_CONTROL=off; anyone else 404.

// An agent heartbeats every 5 s
const ONLINE_MS = 15_000;

async function answer(userId: number) {
  const devices = await listLightingDevices(userId);
  const now = Date.now();
  return {
    state: cameraState(userId),
    serverNow: now,
    agents: devices.map((d) => {
      const status = agentStatus(d.id);
      return {
        id: d.id,
        name: d.name,
        online: !!status && now - status.receivedAt < ONLINE_MS,
        version: status?.version ?? d.agentVersion,
        camera: status?.camera ?? null,
      };
    }),
  };
}

export async function GET() {
  const admin = await lightingAdmin();
  if (admin.response) return admin.response;
  try {
    return NextResponse.json(await answer(admin.user.id));
  } catch (error) {
    console.error('PTZ camera state error:', error);
    return lightingError('failed', 500);
  }
}

export async function POST(request: Request) {
  const admin = await lightingAdmin();
  if (admin.response) return admin.response;
  if (overLightingAttempts(request, `ptz:${admin.user.id}`, 600)) return lightingError('tooManyAttempts', 429);
  const body = await readJsonLimited(request, 1000).catch(() => null);
  try {
    if (isCameraSelection(body?.selection)) {
      setCameraState(admin.user.id, selectCamera(cameraState(admin.user.id), body.selection, Date.now()));
    } else {
      const command = parseCameraCommand(body?.command);
      if (!command) return lightingError('invalid', 400);
      emitCameraCommand(admin.user.id, command);
    }
    return NextResponse.json(await answer(admin.user.id));
  } catch (error) {
    console.error('PTZ camera command error:', error);
    return lightingError('failed', 500);
  }
}
