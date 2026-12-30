import Link from 'next/link';
import { notFound } from 'next/navigation';
import RaceDirectorAdmin from '@/components/raceDirector/RaceDirectorAdmin';
import { getDictionary } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// AI Race Director's settings and what it stores (docs/ai-race-director.md). Admins only; anyone else gets 404
export default async function RaceDirectorAdminPage() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();
  const t = getDictionary(user.preferredLanguage).raceDirector.admin;
  return (
    <section className="mx-auto max-w-4xl px-4 py-10">
      <Link href="/admin" className="text-sm text-muted-foreground hover:text-primary">← {t.backToAdmin}</Link>
      <h1 className="mt-2 font-display text-3xl font-bold uppercase">{t.title}</h1>
      <p className="my-3 text-muted-foreground">{t.intro}</p>
      <RaceDirectorAdmin />
    </section>
  );
}
