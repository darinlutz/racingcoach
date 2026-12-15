import Link from 'next/link';
import { notFound } from 'next/navigation';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { studioFilters } from '@/lib/virtualCircuit/studioStore';
import TrackStudio from '@/components/virtualCircuit/TrackStudio';

export default async function TrackStudioPage() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();
  return (
    <section className="mx-auto max-w-[110rem] space-y-4 px-4 py-8">
      <Link href="/admin" className="text-sm text-muted-foreground">← Admin</Link>
      <h1 className="font-display text-3xl font-bold uppercase">Track Studio</h1>
      <TrackStudio {...await studioFilters()} />
    </section>
  );
}
