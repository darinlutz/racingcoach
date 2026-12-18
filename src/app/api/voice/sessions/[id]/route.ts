import { NextResponse } from 'next/server';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { markRadioActive } from '@/lib/liveRadio/presence';
import { endDesk } from '@/lib/liveRadio/radioDesk';
import { radioEntitlement } from '@/lib/liveRadio/rules';
import { getLiveRadioSettings, reportSession, usedSecondsThisMonth, type SessionReport } from '@/lib/liveRadio/store';
import { JSON_BODY_LIMIT, readJsonLimited } from '@/lib/requestBody';
import { getCurrentUser } from '@/lib/session';
import { getEnableAiFeatures } from '@/lib/siteSettings';

// POST /api/voice/sessions/[id] { report, end? }: a Live Radio session's heartbeat (every HEARTBEAT_SECONDS while it's
// connected) or its end, from the browser that holds it (docs/live-radio.md). The server's clock decides how long it
// ran; the report carries the browser's counters and the latencies it measured. Answers how much of the month's
// allowance is left, and stop: true when the session has to end (the minutes ran out, or Live Radio was turned off).

type Params = { params: Promise<{ id: string }> };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const END_REASONS = ['user', 'agent', 'error', 'timeUp', 'pageClosed', 'reconnect', 'allowanceUsed'] as const;

const count = (value: unknown) => (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100_000 ? (value as number) : undefined);
const short = (value: unknown) => (typeof value === 'string' && /^[A-Za-z]{1,20}$/.test(value) ? value : undefined);

function parseReport(raw: unknown): SessionReport {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  return {
    mode: short(r.mode),
    profile: short(r.profile),
    connectMs: count(r.connectMs) ?? null,
    turns: count(r.turns),
    interruptions: count(r.interruptions),
    toolCalls: count(r.toolCalls),
    toolErrors: count(r.toolErrors),
    latencyMs: Array.isArray(r.latencyMs) ? r.latencyMs.filter((n): n is number => Number.isInteger(n)).slice(-50) : [],
  };
}

export async function POST(request: Request, { params }: Params) {
  const user = await getCurrentUser();
  const text = getDictionary(await getLanguage(user)).liveRadio;
  if (!user) return NextResponse.json({ error: text.api.logIn }, { status: 401 });
  try {
    const { id } = await params;
    if (!UUID.test(id)) return NextResponse.json({ error: text.api.invalidSession }, { status: 404 });
    const body = await readJsonLimited(request, JSON_BODY_LIMIT).catch(() => ({}));
    const end = END_REASONS.find((r) => r === body?.end);
    const open = await reportSession(user.id, id, parseReport(body?.report), end ? { reason: end } : null);
    if (!open) return NextResponse.json({ error: text.api.invalidSession, stop: true }, { status: 404 });
    if (end) {
      // The collector's own voices speak again (src/lib/liveRadio/presence.ts)
      endDesk(user.id);
      return NextResponse.json({ ok: true });
    }
    markRadioActive(user.id);
    const [settings, aiOn, used] = await Promise.all([getLiveRadioSettings(), getEnableAiFeatures(), usedSecondsThisMonth(user.id)]);
    const entitlement = radioEntitlement(user, settings, aiOn, used);
    // An allowance that runs out mid-session still lets the session reach the minimum before it's stopped
    const stop = !entitlement.allowed && entitlement.reason !== 'allowanceUsed' ? true : entitlement.remainingSeconds === 0;
    return NextResponse.json(
      { ok: true, remainingSeconds: entitlement.remainingSeconds, stop, reason: stop ? (entitlement.allowed ? 'allowanceUsed' : entitlement.reason) : null },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('Live Radio session report error:', error);
    return NextResponse.json({ error: text.refusals.failed }, { status: 500 });
  }
}
