import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getCurrentUser } from '@/lib/session';
import { isAdmin } from '@/lib/roles';
import { getDictionary } from '@/lib/i18n/server';
import { readOverview } from '@/lib/driverRating/admin';
import { listConfigs } from '@/lib/driverRating/store';
import { listJobs } from '@/lib/driverRating/jobs';
import DriverRatingAdmin from '@/components/DriverRatingAdmin';

export default async function DriverRatingPage() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();
  const t = getDictionary(user.preferredLanguage).driverRating;
  const overview = await readOverview();
  const [versions, jobs] = await Promise.all([listConfigs(), listJobs()]);
  return (
    <section className="mx-auto max-w-6xl px-4 py-10">
      <Link href="/admin" className="text-sm text-muted-foreground hover:text-primary">← {t.admin.backToAdmin}</Link>
      <h1 className="mt-2 font-display text-3xl font-bold uppercase">{t.admin.title}</h1>
      <p className="my-3 max-w-4xl text-muted-foreground">{t.admin.intro}</p>
      <DriverRatingAdmin t={t} overview={overview} versions={versions} jobs={jobs} />
    </section>
  );
}
