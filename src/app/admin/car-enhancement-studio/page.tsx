import VehicleGenerationPilot from '@/components/carEnhancement/VehicleGenerationPilot';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import CarEnhancementStudio from '@/components/carEnhancement/CarEnhancementStudio';
import { query } from '@/lib/db';
import { getDictionary } from '@/lib/i18n/server';
import { isAdmin } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import { findSimulator } from '@/lib/simulators';

export default async function CarEnhancementStudioPage({ searchParams }: {
  searchParams: Promise<{ modelId?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user || !isAdmin(user.role)) notFound();
  const t = getDictionary(user.preferredLanguage);
  const id = Number((await searchParams).modelId);
  const mappings = await query<{ simulator: string; car_id: number }>(
    'SELECT DISTINCT simulator, car_id FROM racingcoach."SimulatorCars" WHERE car_id IS NOT NULL'
  );
  const simulators: Record<number, string[]> = {};
  for (const { simulator, car_id } of mappings) {
    (simulators[car_id] ??= []).push(findSimulator(simulator)?.displayName ?? simulator);
  }
  return (
    <section className="mx-auto max-w-[110rem] space-y-4 px-4 py-8">
      <Link href="/admin" className="text-sm text-muted-foreground hover:text-primary">← {t.nav.admin}</Link>
      <h1 className="font-display text-3xl font-bold uppercase">{t.carEnhancement.title}</h1>
      <VehicleGenerationPilot />
      <CarEnhancementStudio initialId={Number.isSafeInteger(id) && id > 0 ? id : null} simulators={simulators} />
    </section>
  );
}
