import { randomUUID } from 'node:crypto';
import { ABUSE_LIMITS, limitReached, recordAttempt } from '@/lib/abuseGuards';
import { query } from '@/lib/db';
import { customerOptedIn } from './consent';
import { approveCandidate, listCandidates, rejectCandidate } from './decisions';
import { kickJobs } from './jobs';
import {
  OWN_LISTED_STATUSES,
  OWN_MEMORY_LIMITS,
  ownMemoryView,
  ownsMemory,
  ownsSuggestion,
  ownSuggestionView,
  type OwnMemoryInput,
  type OwnMemoryView,
  radioWorthReading,
  RADIO_MEMORY_APPLICATION,
  type OwnSuggestionView,
} from './myMemoriesRules';
import { canCreateManually, effectiveMode, type MemoryMode } from './rules';
import {
  createMemory,
  deleteMemory,
  ensureUserNamespace,
  getConfig,
  getMemory,
  getScoped,
  InputError,
  listCategories,
  LockedError,
  NotFoundError,
  listMemories,
  SecretContentError,
  updateMemory,
  VersionConflictError,
  type Actor,
  type Namespace,
} from './store';
import { proposeForUser } from './userMemory';

// My Memories: the signed-in user's own memories, listed, added, changed and deleted from the Account page's AI
// Memory card (src/components/AiMemoryCard.tsx, /api/account/ai-memory/memories). Every function takes the user ID
// from the session and reaches only users/u<id>/racingcoach (ensureUserNamespace), and every memory it touches is
// checked to be in that space (ownsMemory); shared memories are never listed or changed here.
//
// A user's own writing isn't capture from their conversations, so it isn't held back by the Memory Manager's
// customer capture switch: it needs memory switched on site-wide, the user's AI Memory consent, and no Disabled or
// Read Only mode set for the user or their space. Listing and deleting need only the consent (deleting is a data
// right, so it works even while memory is switched off site-wide).

export const OWN_APPLICATION = 'racingcoach';

export class OwnMemoryError extends Error {
  constructor(public code: 'notOptedIn' | 'memoryOff' | 'limitReached' | 'notFound' | 'secret' | 'conflict' | 'badContent') {
    super(code);
  }
}

const actorFor = (userId: number): Actor => ({ userId, system: 'account' });

async function ownSpace(userId: number): Promise<Namespace> {
  if (!(await customerOptedIn(userId))) throw new OwnMemoryError('notOptedIn');
  return ensureUserNamespace(userId, OWN_APPLICATION);
}

async function assertCanWrite(userId: number, space: Namespace): Promise<void> {
  const config = await getConfig();
  const user = await getScoped<{ mode?: MemoryMode }>('user', String(userId));
  const { mode } = effectiveMode(
    { global: config.system.defaultMode, namespace: space.mode, user: user?.mode ?? null },
    {
      memoryEnabled: config.system.enabled,
      customerData: true,
      // The user writing it themselves (see above)
      customerCaptureEnabled: true,
      customerOptedIn: true,
      sensitive: false,
      categoryRequiresApproval: false,
      categoryExtractionEligible: true,
    }
  );
  if (!canCreateManually(mode)) throw new OwnMemoryError('memoryOff');
}

async function ownMemory(userId: number, space: Namespace, id: string) {
  const config = await getConfig();
  const memory = await getMemory(id, config.providers.embeddingModel);
  if (!memory || memory.status === 'Deleted' || !ownsMemory(memory, userId, space.id)) throw new OwnMemoryError('notFound');
  return memory;
}

async function categoryIdFor(kind: OwnMemoryInput['kind']): Promise<string> {
  const category = (await listCategories()).find((c) => c.key === kind);
  if (!category) throw new OwnMemoryError('badContent');
  return category.id;
}

const refuseSecrets = (error: unknown): never => {
  if (error instanceof SecretContentError) throw new OwnMemoryError('secret');
  if (error instanceof VersionConflictError) throw new OwnMemoryError('conflict');
  if (error instanceof InputError) throw new OwnMemoryError('badContent');
  throw error;
};

export async function listOwnMemories(userId: number): Promise<{ memories: OwnMemoryView[]; suggestions: OwnSuggestionView[]; limit: number }> {
  const space = await ownSpace(userId);
  const config = await getConfig();
  const [{ items }, pending] = await Promise.all([
    listMemories({ namespaceIds: [space.id], statuses: [...OWN_LISTED_STATUSES], sort: 'updated', direction: 'desc', limit: OWN_MEMORY_LIMITS.perUser + 50 }, config.providers.embeddingModel),
    ownPending(space),
  ]);
  return {
    memories: items.filter((m) => ownsMemory(m, userId, space.id)).map(ownMemoryView),
    suggestions: pending.map(ownSuggestionView),
    limit: OWN_MEMORY_LIMITS.perUser,
  };
}

// ---- Suggestions: memories proposed from what the driver said on Driver Radio (extraction), waiting for them ----

// The pending candidates in the user's space they may decide (ownsSuggestion: never a secret, and an update only of
// a memory in their own space)
async function ownPending(space: Namespace, ids?: string[]) {
  const { items } = await listCandidates({ status: 'Pending', namespaceIds: [space.id], limit: 50, ...(ids ? { ids } : {}) });
  const targets = items.filter((c) => c.operation === 'update' && c.target).map((c) => c.target!.id);
  const inSpace = new Set(
    targets.length
      ? (await query<{ id: string }>(`SELECT id FROM ai_memory."Memories" WHERE id = ANY($1::uuid[]) AND namespace_id = $2`, [targets, space.id])).map((r) => r.id)
      : []
  );
  return items.filter((c) => ownsSuggestion(c, space.id, !!c.target && inSpace.has(c.target.id)));
}

async function ownSuggestion(userId: number, space: Namespace, id: string) {
  const [candidate] = await ownPending(space, [id]);
  if (!candidate) throw new OwnMemoryError('notFound');
  return candidate;
}

// Keep: the suggestion becomes one of the user's memories (or changes the one it updates)
export async function keepOwnSuggestion(userId: number, id: string): Promise<OwnMemoryView> {
  const space = await ownSpace(userId);
  await assertCanWrite(userId, space);
  const candidate = await ownSuggestion(userId, space, id);
  if (candidate.operation !== 'update') {
    const [{ n }] = await query<{ n: number }>(`SELECT count(*)::int AS n FROM ai_memory."Memories" WHERE namespace_id = $1 AND status = ANY($2::text[])`, [space.id, [...OWN_LISTED_STATUSES]]);
    if (n >= OWN_MEMORY_LIMITS.perUser) throw new OwnMemoryError('limitReached');
  }
  const memory = await approveCandidate(id, {}, actorFor(userId), { allowedNamespaceIds: [space.id] }).catch((error) => {
    if (error instanceof NotFoundError) throw new OwnMemoryError('notFound');
    // The memory it would change was changed or locked meanwhile
    if (error instanceof LockedError || error instanceof VersionConflictError) throw new OwnMemoryError('conflict');
    return refuseSecrets(error);
  });
  kickJobs();
  return ownMemoryView(memory);
}

export async function discardOwnSuggestion(userId: number, id: string): Promise<void> {
  const space = await ownSpace(userId);
  await ownSuggestion(userId, space, id);
  await rejectCandidate(id, actorFor(userId), 'Discarded by the user on their Account page').catch((error) => {
    if (error instanceof NotFoundError) throw new OwnMemoryError('notFound');
    throw error;
  });
}

export async function addOwnMemory(userId: number, input: OwnMemoryInput): Promise<{ memory: OwnMemoryView; duplicate: boolean }> {
  const space = await ownSpace(userId);
  await assertCanWrite(userId, space);
  const [{ n }] = await query<{ n: number }>(
    `SELECT count(*)::int AS n FROM ai_memory."Memories" WHERE namespace_id = $1 AND status = ANY($2::text[])`,
    [space.id, [...OWN_LISTED_STATUSES]]
  );
  if (n >= OWN_MEMORY_LIMITS.perUser) throw new OwnMemoryError('limitReached');
  const categoryId = await categoryIdFor(input.kind);
  const result = await createMemory(
    { content: input.content, namespaceId: space.id, categoryId, sourceApplication: 'account', sourceType: 'manual', status: 'Active', ownerUserId: userId },
    actorFor(userId)
  ).catch(refuseSecrets);
  kickJobs();
  return { memory: ownMemoryView(result.memory), duplicate: result.duplicate };
}

export async function changeOwnMemory(userId: number, id: string, input: OwnMemoryInput, expectedVersion: number): Promise<OwnMemoryView> {
  const space = await ownSpace(userId);
  await assertCanWrite(userId, space);
  await ownMemory(userId, space, id);
  const categoryId = await categoryIdFor(input.kind);
  const after = await updateMemory(id, { content: input.content, title: '', categoryId }, expectedVersion, actorFor(userId), { reason: 'Changed by the user on their Account page' }).catch(refuseSecrets);
  kickJobs();
  return ownMemoryView(after);
}

// Permanent, like turning AI Memory off: a tombstone keeps extraction from bringing it back
export async function deleteOwnMemory(userId: number, id: string): Promise<void> {
  const space = await ownSpace(userId);
  await ownMemory(userId, space, id);
  await deleteMemory(id, actorFor(userId), { permanent: true, reason: 'Deleted by the user on their Account page' });
}

// What the driver just said on Driver Radio, read for memories to suggest (src/app/api/collector/radio/route.ts).
// Only the driver's own words, never the engineer's answer; queued, so the radio answer never waits for it, and
// nothing at all unless they turned AI Memory on and customer capture is on (proposeForUser's mode check, and the
// job's own). Never throws: Driver Radio must not fail on the memory service.
export async function suggestFromRadio(userId: number, said: string): Promise<void> {
  try {
    if (!radioWorthReading(said)) return;
    if (!(await customerOptedIn(userId))) return;
    const key = `radioMemory:${userId}`;
    if (limitReached(key, ABUSE_LIMITS.radioMemoryPerUser)) return;
    const job = await proposeForUser(userId, [{ role: 'user', content: said.slice(0, 2000) }], RADIO_MEMORY_APPLICATION, {
      conversationId: `radio:${new Date().toISOString().slice(0, 10)}`,
      messageId: randomUUID(),
    });
    if (job) recordAttempt(key);
  } catch (error) {
    console.warn('My Memories: could not queue Driver Radio for memory suggestions:', error instanceof Error ? error.message : error);
  }
}
