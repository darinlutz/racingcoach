import { NextResponse } from 'next/server';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { factsContext } from '@/lib/liveRadio/context';
import { runDesk, type ConversationReport } from '@/lib/liveRadio/radioDesk';
import { factsDigest } from '@/lib/liveRadio/rules';
import { readRadioSnapshot, type RadioSnapshot } from '@/lib/liveRadio/snapshot';
import { openSession } from '@/lib/liveRadio/store';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';
import { getCurrentUser } from '@/lib/session';
import { getUnits } from '@/lib/unitsServer';

// POST /api/voice/desk { sessionId, conversation }: the Live Radio tab's poll while the radio is connected (every
// 1.5 s; docs/live-radio.md, Intelligent Radio Decision Engine). Runs the signed-in driver's radio desk
// (src/lib/liveRadio/radioDesk.ts) with the conversation's state the tab reports, and answers the session snapshot
// (as GET /api/voice/snapshot does), the radio call the engine approved (at most one), what the driver said on the
// collector's radio button, the desk's status, the coaching objective and the statistics. No AI call. Without an open
// radio session of this account it answers the snapshot only, so the desk never runs for a session it can't verify.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NO_STORE = { 'Cache-Control': 'no-store' };
// An open session checked in the database at most this often per account
const SESSION_CHECK_MS = 30_000;
const g = globalThis as unknown as { liveRadioDeskSessions?: Map<number, { id: string; at: number }> };
const checked = (g.liveRadioDeskSessions ??= new Map());

async function sessionIsOpen(userId: number, sessionId: string): Promise<boolean> {
  const hit = checked.get(userId);
  if (hit && hit.id === sessionId && Date.now() - hit.at < SESSION_CHECK_MS) return true;
  const open = Boolean(await openSession(userId, sessionId));
  if (open) checked.set(userId, { id: sessionId, at: Date.now() });
  else checked.delete(userId);
  return open;
}

const bool = (v: unknown) => v === true;
const ago = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, 86_400_000) : null);

function digestOf(snapshot: RadioSnapshot) {
  return factsDigest(
    snapshot.live
      ? {
          lap: snapshot.lap,
          position: snapshot.position,
          onTrack: snapshot.onTrack,
          onPitRoad: snapshot.onPitRoad,
          flag: snapshot.flag?.flag ?? null,
          fuelLaps: snapshot.fuel?.lapsOfFuel ?? null,
          sessionType: snapshot.sessionType,
        }
      : null
  );
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  const text = getDictionary(await getLanguage(user)).liveRadio;
  if (!user) return NextResponse.json({ error: text.api.logIn }, { status: 401 });
  try {
    const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => ({}));
    const units = await getUnits(user);
    const sessionId = typeof body?.sessionId === 'string' && UUID.test(body.sessionId) ? body.sessionId : null;
    if (!sessionId || !(await sessionIsOpen(user.id, sessionId))) {
      const { snapshot, engineer } = await readRadioSnapshot(user.id, units);
      return NextResponse.json({ snapshot, driverName: user.userName, digest: digestOf(snapshot), context: factsContext(engineer, units), desk: null }, { headers: NO_STORE });
    }
    const c = body?.conversation ?? {};
    const report: ConversationReport = {
      driverTransmitting: bool(c.driverTransmitting),
      engineerSpeaking: bool(c.engineerSpeaking),
      awaitingReply: bool(c.awaitingReply),
      driverAgoMs: ago(c.driverAgoMs),
      engineerAgoMs: ago(c.engineerAgoMs),
    };
    const { snapshot, engineer, ...desk } = await runDesk(user, units, sessionId, report);
    return NextResponse.json(
      { snapshot, driverName: user.userName, digest: digestOf(snapshot), context: factsContext(engineer, units), desk },
      { headers: NO_STORE }
    );
  } catch (error) {
    console.error('Live Radio desk error:', error);
    return NextResponse.json({ error: text.refusals.failed }, { status: 500 });
  }
}
