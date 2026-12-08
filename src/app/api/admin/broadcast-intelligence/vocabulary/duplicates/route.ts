import { NextResponse } from 'next/server';
import { intelAdmin, NO_STORE } from '@/lib/broadcastIntel/adminAuth';
import { duplicateGroups } from '@/lib/broadcastIntel/store';

// The Vocabulary Library's duplicates: entries of one language with the same phrase (case, accents and punctuation
// ignored). Admin role only.
export async function GET() {
  const a = await intelAdmin();
  if ('response' in a) return a.response;
  try {
    return NextResponse.json({ groups: await duplicateGroups() }, { headers: NO_STORE });
  } catch (error) {
    console.error('Broadcast vocabulary duplicates error:', error);
    return NextResponse.json({ error: a.t.failedRead }, { status: 500 });
  }
}
