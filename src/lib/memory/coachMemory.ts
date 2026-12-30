import { buildContext } from './ranking';
import { ownMemoriesForRadio, retrieveForUser } from './userMemory';

// The memories a coach's answer to one driver may draw on (docs/AI_MEMORY_SECURITY.md, Per-user memory): the
// driver's own (users/u<id>/racingcoach, only with their AI Memory consent) and the approved global namespaces every
// driver shares. The user ID comes from the caller's session or upload key, never a request body.
//
// Memory is extra, so this never throws and never holds a coach up: past timeoutMs, or on any failure, the coach gets
// the driver's own newest memories instead (ownMemories: a plain read, with no search for the ones that fit the
// question), and '' when even that takes longer than FALLBACK_MS. The search itself carries on in the background and
// is still logged (MemoryAccessLog). Live features (the Race Engineer on the radio) get a short limit.

export const COACH_MEMORY_TIMEOUTS = { debrief: 3000, live: 1200 } as const;

const FALLBACK_MS = 600;
const FALLBACK_MEMORIES = 30;
const FALLBACK_CHARS = 3000;

// The driver's own newest memories, whatever the question: the same consent and owner checks, no embedding or ranking
async function ownMemories(userId: number): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const lines = await Promise.race([
      ownMemoriesForRadio(userId, FALLBACK_MEMORIES, FALLBACK_CHARS),
      new Promise<string[]>((resolve) => {
        timer = setTimeout(() => resolve([]), FALLBACK_MS);
      }),
    ]);
    return buildContext(lines.map((line) => `- ${line}`));
  } catch {
    return '';
  } finally {
    clearTimeout(timer);
  }
}

export async function coachMemory(userId: number, query: string, timeoutMs: number): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  try {
    const found = await Promise.race([retrieveForUser(userId, query.slice(0, 2000)), late]);
    if (found === null) {
      console.warn(`Coach memory: no answer within ${timeoutMs} ms for user ${userId}; using their newest memories`);
      return await ownMemories(userId);
    }
    return found.context;
  } catch (error) {
    // warn, not error: a missing memory doesn't fail the coach, so it isn't an error for the error monitor
    console.warn('Coach memory: retrieval failed; using their newest memories:', error instanceof Error ? error.message : error);
    return await ownMemories(userId);
  } finally {
    clearTimeout(timer);
  }
}
