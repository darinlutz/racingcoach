import { landscapeGoal } from '@/lib/agentPlatform/landscapePlan';
import { landscapeContext, pitContext } from '@/lib/agentPlatform/landscapeDraft';
import { curbContext, curbGoal } from '@/lib/agentPlatform/curbDetect';
import { dirtContext, dirtGoal } from '@/lib/agentPlatform/dirtDetect';
import { publishFinishedLoops } from '@/lib/agentPlatform/loopPublish';
import { ensureCatalog } from '@/lib/virtualCircuit/catalog';
import { curbColorsFor } from '@/lib/virtualCircuit/curbColors';
import { circuitById } from '@/lib/virtualCircuit/registry';
import { readVersion } from '@/lib/virtualCircuit/studioStore';
import { NextResponse } from 'next/server';
import { agentWorkerRequest } from '@/lib/agentPlatform/workerAuth';
import {
  addArtifacts,
  attachGlbBySha256,
  claimJob,
  completeJob,
  failJob,
  getCheckpoint,
  getJob,
  getSettings,
  recordWorkerHeartbeat,
  renewLease,
  saveCheckpoint,
  tickSchedules,
  purgeExpiredArtifacts,
} from '@/lib/agentPlatform/store';
import { KIND_PRIORITY, productionInferenceBusy, shouldPauseBackground, type ResourceSnapshot, type WorkloadPriority } from '@/lib/agentPlatform/rules';
import { decodeWorkerGlb } from '@/lib/agentPlatform/glbPayload';
import { reviewLoopJob, reviewPendingLoopJobs } from '@/lib/agentPlatform/loopReview';
import { liveServer } from '@/lib/localAi/state';

// Mac agent worker (docs/agent-platform/OPERATIONS.md). HMAC purpose `agent`, registered LOCAL_AI_SERVER_ID. No session.

export async function POST(request: Request) {
  const auth = await agentWorkerRequest(request);
  if (!auth.ok) return auth.response;
  const action = typeof auth.parsed.action === 'string' ? auth.parsed.action : '';
  try {
    if (action === 'heartbeat') {
      const resources = asRecord(auth.parsed.resources);
      await recordWorkerHeartbeat(auth.serverId, {
        agentVersion: auth.parsed.agentVersion ?? null,
        sentAt: auth.parsed.sentAt ?? Date.now(),
        blender: auth.parsed.blender ?? resources.blender ?? null,
        ollama: auth.parsed.ollama ?? resources.ollama ?? null,
        vision: auth.parsed.vision ?? resources.vision ?? null,
        freeMemoryBytes: resources.freeMemoryBytes ?? null,
        totalMemoryBytes: resources.totalMemoryBytes ?? null,
        freeDiskBytes: resources.freeDiskBytes ?? null,
        ollamaBusy: productionBusy(auth.serverId),
        ollamaLoadedModels: resources.ollamaLoadedModels ?? null,
        blenderBusy: resources.blenderBusy ?? false,
        blenderCurrent: resources.blenderCurrent ?? null,
        lastBlender: resources.lastBlender ?? auth.parsed.lastBlender ?? null,
        runningAgents: resources.runningAgents ?? 0,
      });
      const settings = await getSettings();
      try {
        await tickSchedules();
        await purgeExpiredArtifacts();
      } catch (error) {
        console.error('Agent schedule tick failed:', error instanceof Error ? error.message : error);
      }
      // Circuit Factory loop steps left awaiting the automatic reviewer (a restart, or a failed review); not awaited
      void reviewPendingLoopJobs().catch((error) => console.warn('Circuit loop review sweep failed:', error instanceof Error ? error.message : error));
      // Loops started with Save Draft, Validate, and Publish whose jobs have all finished; not awaited
      void publishFinishedLoops().catch((error) => console.warn('Circuit loop publish sweep failed:', error instanceof Error ? error.message : error));
      return NextResponse.json({ ok: true, settings, serverTime: Date.now() });
    }
    if (action === 'claim') {
      const settings = await getSettings();
      const resources = { ...resourcesOf(auth.parsed), ollamaBusy: productionBusy(auth.serverId) };
      const allowed = (Object.keys(KIND_PRIORITY) as (keyof typeof KIND_PRIORITY)[])
        .map((kind) => KIND_PRIORITY[kind])
        .filter((priority, i, all) => all.indexOf(priority) === i)
        .filter((priority) => !shouldPauseBackground(settings, resources, priority).pause) as WorkloadPriority[];
      if (settings.emergencyStop || allowed.length === 0) return NextResponse.json({ job: null, reason: settings.emergencyStop ? 'emergencyStop' : 'paused' });
      const job = await claimJob(auth.serverId, allowed);
      const checkpoint = job ? await getCheckpoint(job.id) : null;
      const landscape = job?.circuit && landscapeGoal(job) ? await landscapeContext(job.circuit).catch(() => ({ circuit: job.circuit, name: job.circuit })) : null;
      if (job?.circuit && landscapeGoal(job) === 'pit') {
        const pitVision = await pitContext(job.circuit).catch(error => ({ error: error instanceof Error ? error.message : 'Pit photos unavailable' }));
        return NextResponse.json({ job: { ...job, landscape, pitVision }, checkpoint });
      }
      // A context that fails still routes the job to the landscape path, whose build then fails it with the reason.
      if (job && dirtGoal(job)) {
        // Improve Track Surface on a Rallycross layout: ringed satellite photos round the lap for Qwen3-VL on the Mac
        const dirt = await dirtContext(job.circuit!, job.createdBy ?? 0).catch((error) => ({ error: error instanceof Error ? error.message : 'Satellite photos unavailable' }));
        return NextResponse.json({ job: { ...job, dirt }, checkpoint });
      }
      if (job && curbGoal(job)) {
        // Set Curb Colors: the corner photos and the request for Qwen3-VL on the Mac, or why there are none
        const curbs = await curbContext(job.circuit!, job.createdBy ?? 0).catch((error) => ({ error: error instanceof Error ? error.message : 'Curb photos unavailable' }));
        return NextResponse.json({ job: { ...job, curbs }, checkpoint });
      }
      // The Blender build's kerbs in the circuit's real colors (its Track Studio layout's, else the track's known ones)
      const curbColors = job?.circuit && !landscape && job.payload.pipeline === 'circuit' ? await circuitCurbColors(job.circuit) : null;
      return NextResponse.json({ job: landscape ? { ...job, landscape } : curbColors ? { ...job, curbColors } : job, checkpoint });
    }
    if (action === 'renew') {
      const jobId = String(auth.parsed.jobId ?? '');
      const job = await renewLease(jobId, auth.serverId);
      if (!job) return NextResponse.json({ error: 'notClaimed' }, { status: 409 });
      if (job.cancelRequested) return NextResponse.json({ job, cancel: true });
      return NextResponse.json({ job });
    }
    if (action === 'checkpoint') {
      await saveCheckpoint(String(auth.parsed.jobId ?? ''), auth.serverId, String(auth.parsed.step ?? 'step'), asRecord(auth.parsed.state), {
        iteration: num(auth.parsed.iteration),
        modelCalls: num(auth.parsed.modelCalls),
        toolCalls: num(auth.parsed.toolCalls),
      });
      const job = await getJob(String(auth.parsed.jobId ?? ''));
      return NextResponse.json({ ok: true, cancel: job?.cancelRequested ?? false });
    }
    if (action === 'complete') {
      const jobId = String(auth.parsed.jobId ?? '');
      await completeJob(jobId, auth.serverId, asRecord(auth.parsed.result), Boolean(auth.parsed.awaitingApproval));
      const artifacts = Array.isArray(auth.parsed.artifacts) ? auth.parsed.artifacts : [];
      const items = artifacts
        .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
        .map((item) => workerArtifact(item))
        .filter((item) => item.path);
      if (items.length) await addArtifacts(jobId, items);
      // A Circuit Factory loop reviewed automatically: the reviewer decides this step, so the next one can start
      void reviewLoopJob(jobId);
      return NextResponse.json({ ok: true });
    }
    if (action === 'artifact') {
      const decoded = decodeWorkerGlb({ glbBase64: auth.parsed.glbBase64, sha256: auth.parsed.sha256 });
      if (!decoded.ok) return NextResponse.json({ error: 'badGlb' }, { status: 400 });
      const attached = await attachGlbBySha256(decoded.sha256, decoded.buffer);
      return NextResponse.json({ ok: attached });
    }
    if (action === 'fail') {
      await failJob(String(auth.parsed.jobId ?? ''), auth.serverId, String(auth.parsed.error ?? 'failed'));
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ error: 'unknownAction' }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'failed';
    const status = message === 'notClaimed' || message === 'canceled' ? 409 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}

async function circuitCurbColors(id: string) {
  try {
    await ensureCatalog();
    const base = circuitById(id);
    return base ? curbColorsFor((await readVersion(base.id)) ?? base) : null;
  } catch {
    return null;
  }
}

function workerArtifact(item: Record<string, unknown>) {
  const kind = String(item.kind ?? 'file');
  const decoded = kind === 'glb' ? decodeWorkerGlb({ glbBase64: item.glbBase64, sha256: item.sha256 }) : ({ ok: false } as const);
  return {
    kind,
    path: String(item.path ?? ''),
    sha256: decoded.ok ? decoded.sha256 : typeof item.sha256 === 'string' ? item.sha256 : null,
    bytes: decoded.ok ? decoded.buffer.length : typeof item.bytes === 'number' ? item.bytes : null,
    glb: decoded.ok ? decoded.buffer : null,
  };
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

// The site's own inference on this Mac, never just a model Ollama keeps loaded (the worker's report of that is ignored)
function productionBusy(serverId: string) {
  const live = liveServer(serverId);
  return productionInferenceBusy(live.inFlight, live.heartbeat, live.receivedAt);
}

function resourcesOf(parsed: Record<string, unknown>): ResourceSnapshot {
  const resources = asRecord(parsed.resources);
  return {
    freeMemoryBytes: typeof resources.freeMemoryBytes === 'number' ? resources.freeMemoryBytes : null,
    totalMemoryBytes: typeof resources.totalMemoryBytes === 'number' ? resources.totalMemoryBytes : null,
    freeDiskBytes: typeof resources.freeDiskBytes === 'number' ? resources.freeDiskBytes : null,
    ollamaBusy: false,
    blenderBusy: Boolean(resources.blenderBusy),
    runningAgents: typeof resources.runningAgents === 'number' ? resources.runningAgents : 0,
  };
}
