import { carModelsAdmin } from '@/lib/carModels/carModelRoutes';
import { readJsonLimited } from '@/lib/requestBody';
import { MeshyError, testMeshy } from '@/lib/vehicleGeneration/meshy';
import { generatePilot, PilotError, pilotState, recoverPilot } from '@/lib/vehicleGeneration/pilot';

export async function GET() {
  const session = await carModelsAdmin();
  if (session.response) return session.response;
  return Response.json(await pilotState(), { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request: Request) {
  const session = await carModelsAdmin();
  if (session.response) return session.response;
  const command = await readJsonLimited(request, 1024).catch(() => null);
  try {
    if (command?.action === 'test') {
      await testMeshy();
      return Response.json({ ok: true });
    }
    if (command?.action === 'recover' && typeof command.taskId === 'string') {
      await recoverPilot(command.carKey, command.taskId);
      return Response.json(await pilotState());
    }
    if (command?.action !== 'generate') return Response.json({ error: 'Unknown action' }, { status: 400 });
    await generatePilot(session.user.id, command.carKey);
    return Response.json(await pilotState());
  } catch (error) {
    const message = error instanceof PilotError || error instanceof MeshyError ? error.message : 'Vehicle generation unavailable';
    return Response.json({ error: message }, { status: error instanceof PilotError ? 409 : 503 });
  }
}
