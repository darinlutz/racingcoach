// Circuit Factory's automatic loop reviewer: when a job of an improvement loop started with Review automatically
// finishes awaiting approval, this agent reads its result and approves or rejects it, so the loop runs through
// without the Admin approving each step. Rules first (loopReviewRules.ts), then the model picked for
// circuitLoopReview in AI Model Control, as the site's own AI call. A draft that can no longer be applied because an
// earlier step of the loop changed the layout is run again, at most MAX_LOOP_ATTEMPTS times in all. Approving adds a
// Track Studio draft revision only; validating and publishing stay the Admin's.

import { createAgent } from 'langchain';
import { z } from 'zod';
import { chatModel } from '../aiModels';
import { query } from '../db';
import { siteAiCall } from '../rateLimits';
import { addLoopJob } from './circuitLoops';
import {
  fallbackVerdict,
  isConflict,
  MAX_LOOP_ATTEMPTS,
  REVIEW_SYSTEM_PROMPT,
  reviewFacts,
  reviewPrompt,
  ruleVerdict,
  type ReviewDecision,
} from './loopReviewRules';
import { addEvent, decideJob, enqueueJob, getJob, type JobRecord } from './store';

export const LOOP_REVIEWER = 'Circuit Factory reviewer';

const verdictSchema = z.object({
  approve: z.boolean().describe('True to approve the draft, false to reject it'),
  reason: z.string().describe('One short sentence saying why'),
});

// One review per job at a time on this server; decideJob's own status check stops a second server deciding twice
const inFlight = new Set<string>();

export const autoReviewed = (job: Pick<JobRecord, 'payload'>) => job.payload.autoReview === true && typeof job.payload.loopId === 'string';

async function modelVerdict(prompt: string): Promise<{ decision: ReviewDecision; reason: string; model: true }> {
  const result = await siteAiCall('circuitLoopReview', async () => {
    const agent = createAgent({
      model: await chatModel('circuitLoopReview', 0),
      tools: [],
      systemPrompt: REVIEW_SYSTEM_PROMPT,
      responseFormat: verdictSchema,
    });
    return agent.invoke({ messages: [{ role: 'user', content: `<<<proposal\n${prompt}\nproposal>>>` }] });
  });
  const verdict = result.structuredResponse as z.infer<typeof verdictSchema>;
  return { decision: verdict.approve ? 'approve' : 'reject', reason: verdict.reason.trim().slice(0, 300) || (verdict.approve ? 'Approved.' : 'Rejected.'), model: true };
}

// Reviews one finished loop job. Never throws: the worst case leaves it awaiting the Admin, as before.
export async function reviewLoopJob(jobId: string): Promise<void> {
  if (inFlight.has(jobId)) return;
  inFlight.add(jobId);
  try {
    const job = await getJob(jobId);
    if (!job || job.status !== 'awaiting_approval' || !autoReviewed(job) || job.createdBy == null) return;
    const owner = job.createdBy;
    const facts = reviewFacts(job);
    let verdict: { decision: ReviewDecision; reason: string; model?: boolean } | null = ruleVerdict(facts);
    if (!verdict) {
      try {
        verdict = await modelVerdict(reviewPrompt(facts));
      } catch (error) {
        console.warn('Circuit loop review model failed:', error instanceof Error ? error.message : error);
        verdict = fallbackVerdict(facts);
      }
    }
    const review = { reviewer: LOOP_REVIEWER, reason: verdict.reason, byModel: Boolean(verdict.model) };
    try {
      await decideJob(job.id, owner, verdict.decision, review);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'failed';
      if (verdict.decision !== 'approve' || !isConflict(message)) throw error;
      // An earlier step of the loop changed the layout: this draft is stale, so reject it and run the step again
      await decideJob(job.id, owner, 'reject', { ...review, reason: `Stale after an earlier step: ${message}` });
      await rerun(job);
    }
    console.log(`Circuit loop review: job ${job.id} (${facts.objective}, ${job.circuit}) ${verdict.decision}: ${verdict.reason}`);
  } catch (error) {
    console.warn(`Circuit loop review of job ${jobId} failed:`, error instanceof Error ? error.message : error);
    await addEvent(jobId, 'autoReviewFailed', { error: error instanceof Error ? error.message.slice(0, 300) : 'failed' }).catch(() => {});
  } finally {
    inFlight.delete(jobId);
  }
}

async function rerun(job: JobRecord) {
  const attempt = typeof job.payload.attempt === 'number' ? job.payload.attempt : 1;
  if (attempt >= MAX_LOOP_ATTEMPTS) return;
  const next = await enqueueJob({
    agentId: job.agentId,
    objective: job.objective,
    circuit: job.circuit,
    payload: { ...job.payload, attempt: attempt + 1 },
    userId: job.createdBy,
  });
  await addLoopJob(String(job.payload.loopId), next.id);
}

// Catches up on loop jobs left awaiting a review (a restart, or a review that failed): run from the worker's heartbeat.
// A job whose review failed three times is left to the Admin.
export async function reviewPendingLoopJobs(): Promise<void> {
  const rows = await query<{ id: string }>(
    `SELECT j.id FROM racingcoach."AgentJobs" j
      WHERE j.status = 'awaiting_approval' AND j.payload->>'autoReview' = 'true' AND j.payload ? 'loopId'
        AND (SELECT count(*) FROM racingcoach."AgentJobEvents" e WHERE e.job_id = j.id AND e.type = 'autoReviewFailed') < 3
      ORDER BY j.created_at LIMIT 5`
  );
  for (const row of rows) await reviewLoopJob(row.id);
}
