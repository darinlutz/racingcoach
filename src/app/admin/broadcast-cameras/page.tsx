import Link from 'next/link';
import { notFound } from 'next/navigation';
import CameraManager from '@/components/broadcastCameras/CameraManager';
import { getDictionary } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// Admin > 3D Camera Manager (docs/broadcast-cameras.md): where the Live Racing 3D map's four broadcast cameras stand on
// each track, and the global defaults every track inherits. Admins only; anyone else gets a 404, so the page's
// existence isn't advertised.
export default async function AdminBroadcastCamerasPage() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();
  const t = getDictionary(user.preferredLanguage).broadcastCameras;
  return (
    <section className="py-10 px-4">
      <div className="mx-auto w-full max-w-[110rem]">
        <Link href="/admin" className="text-sm text-muted-foreground hover:text-primary">← {t.backToAdmin}</Link>
        <h1 className="mt-2 font-display text-3xl font-bold uppercase tracking-wide text-foreground">{t.title}</h1>
        <p className="mt-1 max-w-4xl text-muted-foreground">{t.intro}</p>
        <CameraManager />
      </div>
    </section>
  );
}
