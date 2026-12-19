import { NextResponse } from 'next/server';
import { labAdmin, unavailable } from '@/lib/aiLab/routeHelpers';
import { listMemories } from '@/lib/agentPlatform/store';

export async function GET() {
  const { denied } = await labAdmin();
  if (denied) return denied;
  try {
    return NextResponse.json({ memories: await listMemories(100) });
  } catch (error) {
    return unavailable(error);
  }
}
