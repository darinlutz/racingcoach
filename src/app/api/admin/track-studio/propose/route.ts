import { runPlayground } from '@/lib/aiLab/playground';
import { throttled } from '@/lib/aiLab/routeHelpers';
import { localAiAdmin } from '@/lib/localAi/adminAuth';
import { readMapTrack } from '@/lib/liveMapTrack';
import { readJsonLimited } from '@/lib/requestBody';
import { BUILDER_MODEL, builderSites, proposeLayout } from '@/lib/virtualCircuit/builder';
import { buildCircuit } from '@/lib/virtualCircuit/generate';
import { circuitById } from '@/lib/virtualCircuit/registry';
import { checkStudioBuild, studioConfig } from '@/lib/virtualCircuit/studio';

const fail = (error: string, status = 400) => Response.json({ error }, { status });
let running = false;

export async function POST(request: Request) {
  const { user, denied } = await localAiAdmin();
  if (denied) return denied;
  if (running || throttled(user.id, 'trackBuilder', 6)) return fail('Builder busy. Try again shortly.', 429);
  const body = await readJsonLimited(request, 100_000).catch(() => null) as Record<string, unknown> | null;
  const base = circuitById(typeof body?.id === 'string' ? body.id : null);
  if (!base || (body?.mode !== 'local' && body?.mode !== 'rules')) return fail('Invalid builder request');
  const config = studioConfig(base, body.config);
  if (!config) return fail('Correct the layout before generating a proposal.');
  const track = await readMapTrack(user, base.trackKeys[0], null);
  if (track?.outline?.kind !== 'latlon' || track.approximate) return fail('An exact Track Data outline is required.');
  if (running) return fail('Builder busy. Try again shortly.', 429);
  running = true;
  try {
    const build = buildCircuit(config, track.outline, 'medium');
    if (!build || !build.corners.length) return fail('No usable corners found.');
    let answer = null;
    if (body.mode === 'local') {
      let text = '';
      const events = runPlayground({
        target: { provider: 'Local', model: BUILDER_MODEL },
        system: 'Plan motorsport TV shots from numbered corners in meters. Select up to six varied corners for braking, elevation and overtaking coverage. Return only JSON with featureCorners (array of corner numbers), angle (low or elevated), asset (billboard, floodlight or none). No coordinates or extra keys.',
        prompt: JSON.stringify(builderSites(build)), params: { temperature: 0.15, maxTokens: 300 },
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(90_000)]),
      });
      for await (const event of events) {
        if (event.type === 'error') return fail('Local AI unavailable. Check AI Lab or choose geometry rules.', 503);
        if (event.type === 'token') text += event.text;
        if (event.type === 'done') answer = text;
      }
      if (!answer) return fail('Local model did not finish. Try geometry rules.', 502);
    }
    const proposal = proposeLayout(config, build, answer);
    const draft = studioConfig(base, proposal.config);
    if (!draft) return fail('Proposal exceeds Studio limits. Reduce manual cameras or objects.');
    const problem = checkStudioBuild(draft, track.outline);
    if (problem) return fail(`Proposal rejected: ${problem}`);
    return Response.json({ config: draft, plan: proposal.plan, corners: build.corners.length, elevation: build.line.hasAltitudes,
      curbs: build.curbs.length, runoff: build.runoff.length, barriers: build.barriers.length });
  } catch {
    return fail('No usable proposal. Check local AI output or try geometry rules.', 422);
  } finally {
    running = false;
  }
}
