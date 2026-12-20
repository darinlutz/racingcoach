import { NextResponse } from 'next/server';
import { localAiSecret } from '@/lib/localAi/localModel';
import { SERVER_ID_PATTERN } from '@/lib/localAi/config';
import { verifyRequest } from '@/lib/localAi/signing';
import { listLocalAiServers } from '@/lib/localAi/store';
import { heartbeatNonces } from '@/lib/localAi/state';
import { BodyTooLargeError, readTextLimited } from '@/lib/requestBody';

const MAX_BODY = 12 * 1024 * 1024;

export async function agentWorkerRequest(request: Request): Promise<
  | { ok: true; body: string; parsed: Record<string, unknown>; serverId: string }
  | { ok: false; response: NextResponse }
> {
  const secret = localAiSecret();
  if (!secret) return { ok: false, response: NextResponse.json({ error: 'Local AI is not configured' }, { status: 503 }) };
  let body: string;
  try {
    body = await readTextLimited(request, MAX_BODY);
  } catch (error) {
    if (error instanceof BodyTooLargeError) return { ok: false, response: NextResponse.json({ error: 'Too large' }, { status: 413 }) };
    return { ok: false, response: NextResponse.json({ error: 'Bad request' }, { status: 400 }) };
  }
  const path = new URL(request.url).pathname;
  const verdict = verifyRequest(secret, 'agent', { method: request.method, path, body }, request.headers, heartbeatNonces());
  if (!verdict.ok) return { ok: false, response: NextResponse.json({ error: 'Unauthorized', reason: verdict.reason }, { status: 401 }) };
  let parsed: Record<string, unknown>;
  try {
    parsed = body ? (JSON.parse(body) as Record<string, unknown>) : {};
  } catch {
    return { ok: false, response: NextResponse.json({ error: 'Bad json' }, { status: 400 }) };
  }
  const serverId = typeof parsed.serverId === 'string' ? parsed.serverId : '';
  if (!SERVER_ID_PATTERN.test(serverId)) return { ok: false, response: NextResponse.json({ error: 'Bad server' }, { status: 400 }) };
  const server = (await listLocalAiServers()).find((s) => s.id === serverId);
  if (!server || !server.enabled) return { ok: false, response: NextResponse.json({ error: 'Server not registered' }, { status: 403 }) };
  return { ok: true, body, parsed, serverId };
}
