import { NextResponse } from 'next/server';
import { labAdmin, unavailable } from '@/lib/aiLab/routeHelpers';
import { platformStatusReport } from '@/lib/agentPlatform/store';

export async function GET() {
  const { denied } = await labAdmin();
  if (denied) return denied;
  try {
    return NextResponse.json({ report: await platformStatusReport() });
  } catch (error) {
    return unavailable(error);
  }
}
