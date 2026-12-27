import { body, failure, json, notFound, studioAdmin } from '@/lib/agentStudio/routeHelpers';
import { compareModels, performance, StudioError } from '@/lib/agentStudio/service';

// Performance & Evaluation (GET: per-agent results by model and target, QA pass rates, benchmark history and
// routing suggestions an Admin may act on; never applied automatically) and the Testing Lab's model comparison
// (POST { models: [1-3 model IDs], save? }: the Driver Coach on the built-in fixture session with each model,
// checked by the workflow's QA; save keeps it as a benchmark run). Admins only.

let comparing = false;

export async function GET() {
  if (!(await studioAdmin())) return notFound();
  try {
    return json(await performance());
  } catch (error) {
    return failure(error, 'read performance');
  }
}

export async function POST(request: Request) {
  const admin = await studioAdmin();
  if (!admin) return notFound();
  if (comparing) return json({ error: 'A comparison is already running', code: 'busy' }, 409);
  comparing = true;
  try {
    const b = await body(request);
    if (!Array.isArray(b?.models)) throw new StudioError('invalid', 'Expected { models }');
    return json({ results: await compareModels(admin, b.models.filter((m): m is string => typeof m === 'string'), b.save === true) });
  } catch (error) {
    return failure(error, 'compare the models');
  } finally {
    comparing = false;
  }
}
