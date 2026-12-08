import { NextResponse } from 'next/server';
import { intelAdmin, NO_STORE } from '@/lib/broadcastIntel/adminAuth';
import { monitorSnapshot } from '@/lib/broadcastIntel/monitor';

// Admin > Broadcast Intelligence > Live Broadcast Monitor: every broadcast the engine is running on this server, with
// its latest decisions (src/lib/broadcastIntel/monitor.ts). Admin role only.
export async function GET() {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  return NextResponse.json(monitorSnapshot(), { headers: NO_STORE });
}
