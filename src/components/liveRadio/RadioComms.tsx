'use client';

import type { LiveRadioText } from '@/lib/i18n/dictionaries/liveRadioText';
import { COMM_PROFILES, type CommProfile } from '@/lib/liveRadio/comms';
import type { DeskStatus } from '@/lib/liveRadio/radioDesk';

// The Live Radio tab's Communication panel (docs/live-radio.md, Communication profiles): how often the engineer speaks
// up on its own. Automatic picks the profile from the session type (practice, qualifying, race, garage); the driver can
// choose one instead, saved on their account. Shows the profile in force, its intensity, the driver's workload as
// the decision engine judges it, and how many messages are waiting for a suitable moment.

const WORKLOAD_COLORS: Record<DeskStatus['workload'], string> = {
  low: 'bg-emerald-500',
  moderate: 'bg-amber-400',
  high: 'bg-orange-500',
  critical: 'bg-red-600',
  unknown: 'bg-zinc-500',
};

export default function RadioComms({
  text,
  status,
  choice,
  onChoose,
  saveFailed,
}: {
  text: LiveRadioText;
  status: DeskStatus | null;
  choice: CommProfile | null | undefined;
  onChoose: (profile: CommProfile | null) => void;
  saveFailed: boolean;
}) {
  const t = text.comms;
  const active = status?.profile ?? choice ?? null;
  const intensity = status ? status.intensity + 1 : active ? COMM_PROFILES.indexOf(active) + 1 : null;
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-4">
      <h3 className="text-sm font-bold uppercase tracking-widest text-foreground">{t.title}</h3>
      <label className="block space-y-1">
        <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t.profile}</span>
        <select
          value={choice ?? ''}
          disabled={choice === undefined}
          onChange={(e) => onChoose(e.target.value === '' ? null : (e.target.value as CommProfile))}
          data-track="liveRadio.profile"
          className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground"
        >
          <option value="">{t.automatic}</option>
          {COMM_PROFILES.map((p) => (
            <option key={p} value={p}>
              {t.profiles[p].label}
            </option>
          ))}
        </select>
      </label>
      {active && (
        <p className="text-xs text-muted-foreground">
          {status ? (status.automatic ? t.automaticNow.replace('{profile}', t.profiles[status.profile].label) : t.manualNow) : null}
          {status ? ' · ' : ''}
          {t.profiles[active].description}
        </p>
      )}
      {saveFailed && <p className="text-xs text-red-500">{t.saveFailed}</p>}
      {intensity !== null && (
        <div>
          <div className="flex items-center justify-between text-xs text-muted-foreground">
            <span>{t.intensity}</span>
            <span className="font-mono">{t.intensityValue.replace('{value}', String(intensity))}</span>
          </div>
          <div className="mt-1 flex gap-1" aria-hidden>
            {[1, 2, 3, 4, 5].map((n) => (
              <span key={n} className={`h-1.5 flex-1 rounded-full ${n <= intensity ? 'bg-primary' : 'bg-secondary'}`} />
            ))}
          </div>
        </div>
      )}
      {status && (
        <div className="space-y-1 text-sm">
          <div className="flex items-center justify-between gap-3">
            <span className="text-muted-foreground">{t.workload}</span>
            <span className="flex items-center gap-2 font-semibold text-foreground">
              <span className={`h-2.5 w-2.5 rounded-full ${WORKLOAD_COLORS[status.workload]}`} aria-hidden />
              {t.workloadLevels[status.workload]}
            </span>
          </div>
          {status.waiting > 0 && <p className="text-xs text-amber-500">{t.waiting.replace('{count}', String(status.waiting))}</p>}
        </div>
      )}
    </section>
  );
}
