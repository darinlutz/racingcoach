import { query } from '@/lib/db';
import { customerOptedIn } from './consent';
import { kickJobs } from './jobs';
import { OWN_LISTED_STATUSES, OWN_MEMORY_LIMITS, ownMemoryView, ownsMemory, type OwnMemoryInput, type OwnMemoryView } from './myMemoriesRules';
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
  listMemories,
  SecretContentError,
  updateMemory,
  VersionConflictError,
  type Actor,
  type Namespace,
} from './store';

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

export async function listOwnMemories(userId: number): Promise<{ memories: OwnMemoryView[]; limit: number }> {
  const space = await ownSpace(userId);
  const config = await getConfig();
  const { items } = await listMemories({ namespaceIds: [space.id], statuses: [...OWN_LISTED_STATUSES], sort: 'updated', direction: 'desc', limit: OWN_MEMORY_LIMITS.perUser + 50 }, config.providers.embeddingModel);
  return { memories: items.filter((m) => ownsMemory(m, userId, space.id)).map(ownMemoryView), limit: OWN_MEMORY_LIMITS.perUser };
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
