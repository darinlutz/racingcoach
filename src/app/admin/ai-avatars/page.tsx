import Link from 'next/link';
import { notFound } from 'next/navigation';
import AvatarAdmin from '@/components/avatars/AvatarAdmin';
import { getDictionary } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// The AI Avatars admin area (docs/ai-avatars.md): Runway status, usage, costs, limits and controls. Admins only;
// anyone else gets 404.
export default async function AiAvatarsAdminPage() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();
  const t = getDictionary(user.preferredLanguage).avatars.admin;
  return (
    <section className="mx-auto max-w-6xl px-4 py-10">
      <Link href="/admin" className="text-sm text-muted-foreground hover:text-primary">← {t.backToAdmin}</Link>
      <h1 className="mt-2 font-display text-3xl font-bold uppercase">{t.title}</h1>
      <p className="my-3 max-w-4xl text-muted-foreground">{t.intro}</p>
      <AvatarAdmin />
    </section>
  );
}
