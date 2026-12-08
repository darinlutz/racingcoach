import Link from 'next/link';
import { notFound } from 'next/navigation';
import BroadcastIntelligence from '@/components/BroadcastIntelligence';
import { getDictionary } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// Admin > Broadcast Intelligence (docs/broadcast-intelligence.md): the Motorsport Broadcast Intelligence Engine's
// feature flag, vocabulary library, personalities, director and repetition controls, live monitor and testing lab.
// Admins only; anyone else gets a 404, so the page's existence isn't advertised.
export default async function BroadcastIntelligencePage() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();
  const t = getDictionary(user.preferredLanguage).broadcastIntel;
  return (
    <section className="py-10 px-4">
      <div className="mx-auto w-full max-w-7xl">
        <Link href="/admin" className="text-sm text-muted-foreground hover:text-primary">← {t.backToAdmin}</Link>
        <h1 className="mt-2 font-display text-3xl font-bold uppercase tracking-wide text-foreground">{t.title}</h1>
        <p className="mt-1 max-w-3xl text-muted-foreground">{t.intro}</p>
        <BroadcastIntelligence />
      </div>
    </section>
  );
}
