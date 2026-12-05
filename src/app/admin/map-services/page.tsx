import Link from 'next/link';
import { notFound } from 'next/navigation';
import MapServicesManager from '@/components/track3d/MapServicesManager';
import { getDictionary } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// Admin > 3D Map Services (docs/track-3d-analysis.md, phase 7): the map providers, what each membership level may use
// of 3D Track Analysis, monthly limits, cost estimates and usage. Admins only; anyone else gets a 404, so the page's
// existence isn't advertised.
export default async function AdminMapServicesPage() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();
  const t = getDictionary(user.preferredLanguage).track3d.mapServices;
  return (
    <section className="py-10 px-4">
      <div className="mx-auto w-full max-w-6xl">
        <Link href="/admin" className="text-sm text-muted-foreground hover:text-primary">← {t.backToAdmin}</Link>
        <h1 className="mt-2 font-display text-3xl font-bold uppercase tracking-wide text-foreground">{t.title}</h1>
        <p className="mt-1 mb-6 max-w-3xl text-muted-foreground">{t.intro}</p>
        <MapServicesManager />
      </div>
    </section>
  );
}
