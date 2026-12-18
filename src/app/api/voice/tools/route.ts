import { NextResponse } from 'next/server';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { readRadioSnapshot } from '@/lib/liveRadio/snapshot';
import { openSession, recordToolExecution } from '@/lib/liveRadio/store';
import { findRadioTool, runRadioTool } from '@/lib/liveRadio/tools';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';
import { getCurrentUser } from '@/lib/session';
import { getUnits } from '@/lib/unitsServer';

// POST /api/voice/tools { sessionId, tool }: the RacingCoach Engineering Tool Gateway (docs/live-radio.md). The
// ElevenLabs agent calls a client tool; the driver's browser runs it by posting here with its own sign-in. The tool
// reads only the signed-in account's live session, and only while that account's radio session is open, so neither
// the model nor anyone else can reach another driver's data by naming an ID: the agent's parameters are never used to
// pick a user. Read only; answers in a few milliseconds from server memory.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function POST(request: Request) {
  const started = performance.now();
  const user = await getCurrentUser();
  const text = getDictionary(await getLanguage(user)).liveRadio;
  if (!user) return NextResponse.json({ error: text.api.logIn }, { status: 401 });
  const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => ({}));
  const tool = findRadioTool(body?.tool);
  if (!tool) return NextResponse.json({ error: text.api.unknownTool }, { status: 404 });
  try {
    const sessionId = typeof body?.sessionId === 'string' && UUID.test(body.sessionId) ? body.sessionId : null;
    if (!sessionId || !(await openSession(user.id, sessionId))) {
      return NextResponse.json({ error: text.api.invalidSession }, { status: 403 });
    }
    const { snapshot, engineer } = await readRadioSnapshot(user.id, await getUnits(user));
    const answer = runRadioTool(tool, { snapshot, engineer });
    const ms = Math.round((performance.now() - started) * 10) / 10;
    recordToolExecution(tool.name, ms, null);
    return NextResponse.json({ ...answer, executionMs: ms }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    recordToolExecution(tool.name, Math.round(performance.now() - started), message);
    console.error(`Live Radio tool ${tool.name} error:`, error);
    return NextResponse.json({ tool: tool.name, ok: false, error: text.refusals.failed }, { status: 500 });
  }
}
