import { carModelsAdmin } from '@/lib/carModels/carModelRoutes';
import { readJsonLimited } from '@/lib/requestBody';
import { MeshyError, testMeshy } from '@/lib/vehicleGeneration/meshy';
import { assignTemplate, generatePilot, PilotError, pilotState, recoverPilot } from '@/lib/vehicleGeneration/pilot';
import { requeuePrepare } from '@/lib/vehicleGeneration/prepareQueue';
import { StudioError } from '@/lib/carEnhancement/rules';
import { CarModelError } from '@/lib/carModels/carModelStore';

export async function GET() {
  const session = await carModelsAdmin();
  if (session.response) return session.response;
  return Response.json(await pilotState(), { headers: { 'Cache-Control': 'private, no-store' } });
}

export async function POST(request: Request) {
  const session = await carModelsAdmin();
  if (session.response) return session.response;
  const command = await readJsonLimited(request, 4096).catch(() => null);
  try {
    if (command?.action === 'test') {
      await testMeshy();
      return Response.json({ ok: true });
    }
    if (command?.action === 'recover' && typeof command.taskId === 'string') {
      await recoverPilot(command.carKey, command.taskId);
      return Response.json(await pilotState());
    }
    if (command?.action === 'prepare' && typeof command.carKey === 'string') {
      await requeuePrepare(command.carKey, command.swap === true);
      return Response.json(await pilotState());
    }
    if (command?.action === 'assign') {
      await assignTemplate(session.user.id, command.carKey, command.sharedCarIds);
      return Response.json(await pilotState());
    }
    if (command?.action !== 'generate') return Response.json({ error: 'Unknown action' }, { status: 400 });
    await generatePilot(session.user.id, command.carKey, command.replace === true);
    return Response.json(await pilotState());
  } catch (error) {
    if (error instanceof CarModelError) {
      return Response.json({ error: 'The cars could not be assigned (' + error.message + ')' }, { status: 409 });
    }
    const known = error instanceof PilotError || error instanceof StudioError;
    const message = known || error instanceof MeshyError ? error.message : 'Vehicle generation unavailable';
    return Response.json({ error: message }, { status: known ? 409 : 503 });
  }
}
