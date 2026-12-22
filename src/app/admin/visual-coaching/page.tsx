import Link from 'next/link';
import { notFound } from 'next/navigation';
import VisualCoachingAdmin from '@/components/visualCoaching/VisualCoachingAdmin';
import { getDictionary } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// The Visual Coaching admin area (docs/visual-coaching.md, Phase 7): Overview, Entitlements, Templates and the Lesson
// Inspector. Admins only; anyone else gets 404.
export default async function VisualCoachingAdminPage() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();
  const t = getDictionary(user.preferredLanguage).visualCoaching.admin;
  return (
    <section className="mx-auto max-w-6xl px-4 py-10">
      <Link href="/admin" className="text-sm text-muted-foreground hover:text-primary">← {t.backToAdmin}</Link>
      <h1 className="mt-2 font-display text-3xl font-bold uppercase">{t.title}</h1>
      <p className="my-3 max-w-4xl text-muted-foreground">{t.intro}</p>
      <VisualCoachingAdmin />
    </section>
  );
}
