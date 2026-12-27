import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Suspense } from 'react';
import AgentStudio from '@/components/agentStudio/AgentStudio';
import { getDictionary } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

// Admin > AI Management > Agent Studio (docs/agent-studio.md): the agent registry, workflow graphs, live execution,
// the task queue, history, evaluation and the Testing Lab. Admins only; anyone else gets a 404.
export default async function AgentStudioPage() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();
  const t = getDictionary(user.preferredLanguage).agentStudio;
  return (
    <section className="py-10 px-4">
      <div className="mx-auto w-full max-w-[1600px]">
        <Link href="/admin" className="text-sm text-muted-foreground hover:text-primary">← {t.backToAdmin}</Link>
        <h1 className="mt-2 font-display text-3xl font-bold uppercase tracking-wide text-foreground">{t.title}</h1>
        <p className="mt-1 max-w-3xl text-muted-foreground">{t.intro}</p>
        <Suspense fallback={<p className="mt-6 text-sm text-muted-foreground">{t.loading}</p>}>
          <AgentStudio />
        </Suspense>
      </div>
    </section>
  );
}
