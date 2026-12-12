import Link from 'next/link';
import { notFound } from 'next/navigation';
import MarketingDashboard from '@/components/marketing/MarketingDashboard';
import { csvHeader } from '@/lib/marketing/adsReport';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';

export default async function MarketingPage() {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();

  return (
    <section className="px-4 py-10 text-foreground">
      <div className="mx-auto max-w-7xl">
        <Link href="/admin" className="text-sm text-muted-foreground hover:text-primary">← Admin</Link>
        <h1 className="mt-2 font-display text-3xl font-bold uppercase tracking-wide">Marketing &amp; Acquisition</h1>
        <p className="mt-1 text-muted-foreground">Compare advertising spend with signups, paying customers and revenue.</p>
        <MarketingDashboard today={new Date().toISOString().slice(0, 10)} csvHeader={csvHeader} />
      </div>
    </section>
  );
}
