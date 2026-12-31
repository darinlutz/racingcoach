import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import IncidentReview from '@/components/raceDirector/IncidentReview';
import { getDictionary, getLanguage } from '@/lib/i18n/server';
import { canUseRaceDirector } from '@/lib/raceDirector/access';
import { isUuid } from '@/lib/raceDirector/store';
import { withReturnTo } from '@/lib/returnTo';
import { getCurrentUser } from '@/lib/session';

export async function generateMetadata(): Promise<Metadata> {
  const t = getDictionary(await getLanguage());
  return { title: `${t.raceDirector.incident.title} | RacingCoach.app` };
}

// One incident of one of the driver's races, whose data comes from /api/race-director/races/[id]/events/[eventId]/review
export default async function IncidentPage({ params }: { params: Promise<{ id: string; eventId: string }> }) {
  const { id, eventId } = await params;
  if (!isUuid(id) || !isUuid(eventId)) notFound();
  const user = await getCurrentUser();
  if (!user) redirect(withReturnTo('/login', `/race-director/${id}/incidents/${eventId}`));
  if (!(await canUseRaceDirector(user))) notFound();
  return (
    <div className="mx-auto w-full max-w-[1600px] px-4 py-8">
      <IncidentReview raceId={id} eventId={eventId} />
    </div>
  );
}
