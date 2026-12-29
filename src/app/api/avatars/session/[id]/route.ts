import { NextResponse } from 'next/server';
import { accessTo, endAvatar, reportAvatar, type AvatarReport } from '@/lib/avatars/store';
import { meteredServicesOn } from '@/lib/meteredServices';
import { readJsonLimited } from '@/lib/requestBody';
import { getCurrentUser } from '@/lib/session';

// POST /api/avatars/session/[id] { report, end? }: the heartbeat of the browser holding an avatar session, or its end
// (also sent with sendBeacon as the page goes). stop: true tells the browser to end it: the session is over, or
// avatars were switched off. The server's clock decides how long it ran.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const END_REASONS = ['user', 'disabled', 'idle', 'timeUp', 'pageClosed', 'connection', 'startTimeout', 'conversationEnded', 'reconnect'] as const;
const ERROR_CODES = ['connection', 'startTimeout', 'playback', 'unsupported'] as const;

const count = (v: unknown, max: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max ? (v as number) : null);

function parseReport(raw: unknown): AvatarReport {
  const r = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  return {
    live: r.live === true,
    initMs: count(r.initMs, 120_000),
    replies: count(r.replies, 10_000) ?? 0,
    interruptions: count(r.interruptions, 10_000) ?? 0,
    responseMs: Array.isArray(r.responseMs) ? r.responseMs.filter((n) => count(n, 120_000) !== null).slice(0, 20) : [],
    lastExchangeId: count(r.lastExchangeId, 2_147_483_647),
    errorCode: ERROR_CODES.find((c) => c === r.errorCode) ?? null,
  };
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return new NextResponse(null, { status: 401 });
  const { id } = await params;
  if (!UUID.test(id)) return new NextResponse(null, { status: 404 });
  const body = await readJsonLimited(request, 4096).catch(() => null);
  try {
    const character = await reportAvatar(user.id, id, parseReport(body?.report));
    const end = END_REASONS.find((r) => r === body?.end);
    if (end) {
      await endAvatar(user.id, id, end);
      return NextResponse.json({ stop: true });
    }
    const stop = !character || !(await meteredServicesOn()) || (await accessTo(user, character)) !== null;
    return NextResponse.json({ stop }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('AI avatar report error:', error instanceof Error ? error.message : error);
    return new NextResponse(null, { status: 500 });
  }
}
