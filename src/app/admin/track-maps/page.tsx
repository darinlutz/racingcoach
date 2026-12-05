import Link from 'next/link';
import { notFound } from 'next/navigation';
import TrackMapManager from '@/components/track3d/TrackMapManager';
import { getDictionary } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { track3dConfig } from '@/lib/track3d/mapServices';

// Admin > Track Map Manager (docs/track-3d-analysis.md): each Track Data track's calibration onto the satellite imagery
// for 3D Track Analysis, per simulator, its verification and whether it's enabled. Admins only; anyone else gets a
// 404, so the page's existence isn't advertised.
export default async function AdminTrackMapsPage() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();
  const t = getDictionary(user.preferredLanguage).track3d.manager;
  return (
    <section className="py-10 px-4">
      <div className="mx-auto w-full max-w-7xl">
        <Link href="/admin" className="text-sm text-muted-foreground hover:text-primary">← {t.backToAdmin}</Link>
        <h1 className="mt-2 font-display text-3xl font-bold uppercase tracking-wide text-foreground">{t.title}</h1>
        <p className="mt-1 max-w-3xl text-muted-foreground">{t.intro}</p>
        <TrackMapManager services={await track3dConfig(user)} />
      </div>
    </section>
  );
}
