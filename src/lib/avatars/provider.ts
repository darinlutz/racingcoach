import RunwayML, { APIError } from '@runwayml/sdk';
import { AccessToken, RoomServiceClient } from 'livekit-server-sdk';
import { assertMeteredServicesOn } from '../meteredServices';
import type { AvatarCharacter } from './rules';

// Runway Characters through its external audio (LiveKit) integration (docs/ai-avatars.md). Each session gets a private
// LiveKit room holding two participants: the driver's browser, which sends the speech RacingCoach already made, and
// Runway's worker, which answers with the character's synchronized audio and video. Runway holds no conversation: it gets
// no question, answer, telemetry, name or account. Server only: the permanent keys never leave this module.

// Runway's worker takes the identity its own LiveKit plugin uses
export const AVATAR_IDENTITY = 'runway-avatar-agent';
const TIMEOUT_MS = 10_000;

const env = (name: string) => process.env[name]?.trim() || null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Each character's Runway ID, read from the environment, never from a request
const CHARACTER_ENV: Record<AvatarCharacter, string> = { raceCoach: 'RUNWAY_COACH_CHARACTER_ID' };
export function characterId(character: AvatarCharacter): string | null {
  const id = env(CHARACTER_ENV[character]);
  return id && UUID.test(id) ? id : null;
}

function livekit() {
  const url = env('LIVEKIT_URL');
  const key = env('LIVEKIT_API_KEY');
  const secret = env('LIVEKIT_API_SECRET');
  return url && /^wss:\/\//.test(url) && key && secret ? { url, key, secret } : null;
}
const runwayKey = () => env('RUNWAY_API_KEY');

export const avatarConfiguration = (character: AvatarCharacter) => ({
  runway: Boolean(runwayKey()),
  livekit: Boolean(livekit()),
  character: Boolean(characterId(character)),
});
export const avatarConfigured = (character: AvatarCharacter) => Object.values(avatarConfiguration(character)).every(Boolean);

function runway(): RunwayML {
  const apiKey = runwayKey();
  if (!apiKey) throw new AvatarProviderError('notConfigured', 'RUNWAY_API_KEY is not set');
  return new RunwayML({ apiKey, timeout: TIMEOUT_MS, maxRetries: 1 });
}

export class AvatarProviderError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'AvatarProviderError';
    this.code = code;
  }
}

// A provider's failure as a short code and message fit for a log and the Admin page: no key, token or request body
export function providerError(error: unknown): AvatarProviderError {
  if (error instanceof AvatarProviderError) return error;
  if (error instanceof APIError) {
    const body = error.error as { error?: unknown } | undefined;
    const said = typeof body?.error === 'string' ? body.error : 'no detail';
    const code = error.status === 429 ? 'rateLimited' : error.status === 401 || error.status === 403 ? 'unauthorized' : error.status ? `http${error.status}` : 'unreachable';
    return new AvatarProviderError(code, `Runway: ${said}`.replace(/eyJ[\w.-]+|key_\w+/g, '[redacted]').slice(0, 300));
  }
  return new AvatarProviderError('unreachable', error instanceof Error ? error.name : 'Unknown error');
}

export type AvatarConnection = { url: string; token: string; avatarIdentity: string };

const roomName = (sessionId: string) => `avatar-${sessionId}`;

async function roomToken(sessionId: string, identity: string, ttlSeconds: number, avatar: boolean, speaker: string): Promise<string> {
  const { key, secret } = livekit()!;
  const token = new AccessToken(key, secret, {
    identity,
    ttl: ttlSeconds,
    ...(avatar ? { name: identity, attributes: { 'lk.publish_on_behalf': speaker } } : {}),
  });
  if (avatar) token.kind = 'agent';
  token.addGrant({
    roomJoin: true,
    room: roomName(sessionId),
    canSubscribe: true,
    // The browser only sends data (the speech stream): its microphone can't be published here even by mistake
    canPublish: avatar,
    canPublishData: true,
    canUpdateOwnMetadata: avatar,
  });
  return token.toJwt();
}

// Starts the character. Billing starts here, so the caller has already checked who's asking and the limits
export async function startCharacter(input: { sessionId: string; characterId: string; maxSeconds: number }): Promise<{ providerSessionId: string; connection: AvatarConnection }> {
  await assertMeteredServicesOn();
  const lk = livekit();
  if (!lk) throw new AvatarProviderError('notConfigured', 'LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET must be set');
  const speaker = `speech-${input.sessionId}`;
  // The tokens only have to last until each has joined
  const [browserToken, avatarToken] = await Promise.all([
    roomToken(input.sessionId, speaker, 5 * 60, false, speaker),
    roomToken(input.sessionId, AVATAR_IDENTITY, 10 * 60, true, speaker),
  ]);
  try {
    const session = await runway().realtimeSessions.create({
      model: 'gwm1_avatars',
      avatar: { type: 'custom', avatarId: input.characterId },
      maxDuration: Math.min(1800, Math.max(10, input.maxSeconds)),
      integration: { type: 'livekit', url: lk.url, roomName: roomName(input.sessionId), agentIdentity: speaker, token: avatarToken },
      // A repeated create would be a second billed session
    }, { maxRetries: 0 });
    return { providerSessionId: session.id, connection: { url: lk.url, token: browserToken, avatarIdentity: AVATAR_IDENTITY } };
  } catch (error) {
    throw providerError(error);
  }
}

const gone = (error: unknown) => error instanceof APIError && error.status === 404;

// Ends the character and removes what Runway kept. The session is cancelled rather than ended with the room's END_CALL
// message, as a session that ends that way (or by its time limit) leaves a video recording at Runway; the conversation
// record is then deleted in either case. Safe to repeat; throws when Runway couldn't be told, so the sweep tries again
export async function endCharacter(sessionId: string, providerSessionId: string): Promise<void> {
  const client = runway();
  const lk = livekit();
  let failure: unknown = null;
  await client.realtimeSessions.delete(providerSessionId).catch((error) => {
    // Already over
    if (!gone(error) && !(error instanceof APIError && (error.status === 400 || error.status === 409))) failure = error;
  });
  if (lk) await new RoomServiceClient(lk.url.replace(/^wss/, 'https'), lk.key, lk.secret).deleteRoom(roomName(sessionId)).catch(() => undefined);
  if (failure) throw providerError(failure);
}
export async function deleteConversation(providerSessionId: string): Promise<void> {
  await runway().avatarConversations.delete(providerSessionId).catch((error) => {
    if (!gone(error)) throw providerError(error);
  });
}

export type ProviderStatus = {
  ok: boolean;
  error: string | null;
  characterName: string | null;
  characterStatus: string | null;
  creditBalance: number | null;
  accountConcurrency: number | null;
};

// The Admin page's connectivity check: the account and the character, read only and free
export async function providerStatus(character: AvatarCharacter): Promise<ProviderStatus> {
  const none = { characterName: null, characterStatus: null, creditBalance: null, accountConcurrency: null };
  const id = characterId(character);
  if (!runwayKey() || !id) return { ok: false, error: 'notConfigured', ...none };
  try {
    const client = runway();
    const [avatar, account] = await Promise.all([client.avatars.retrieve(id), client.organization.retrieve()]);
    return {
      ok: avatar.status === 'READY',
      error: null,
      characterName: avatar.name,
      characterStatus: avatar.status,
      creditBalance: account.creditBalance,
      accountConcurrency: account.tier.models.gwm1_avatars?.maxConcurrentGenerations ?? null,
    };
  } catch (error) {
    return { ok: false, error: providerError(error).message, ...none };
  }
}
