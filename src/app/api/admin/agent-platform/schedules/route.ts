import { NextResponse } from 'next/server';
import { labAdmin, labBody, unavailable } from '@/lib/aiLab/routeHelpers';
import { createSchedule, listSchedules } from '@/lib/agentPlatform/store';

export async function GET() {
  const { denied } = await labAdmin();
  if (denied) return denied;
  try {
    return NextResponse.json({ schedules: await listSchedules() });
  } catch (error) {
    return unavailable(error);
  }
}

export async function POST(request: Request) {
  const { user, denied } = await labAdmin();
  if (denied) return denied;
  const body = await labBody(request);
  if (body instanceof NextResponse) return body;
  try {
    const schedule = await createSchedule(
      {
        agentId: typeof body.agentId === 'string' ? body.agentId : '',
        cron: typeof body.cron === 'string' ? body.cron : '',
        enabled: body.enabled === true,
      },
      user.id
    );
    return NextResponse.json({ schedule });
  } catch (error) {
    if (error instanceof Error && (error.message === 'notSchedulable' || error.message === 'cron')) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    return unavailable(error);
  }
}
