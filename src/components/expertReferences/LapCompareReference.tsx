'use client';

import { useEffect, useMemo, useState } from 'react';
import { Loader2, Trophy } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { carPathForName } from '@/lib/carModels/carPathByName';
import { conditionsFromRecordedLap, type ReferenceConditions } from '@/lib/expertReferences/conditions';
import { rankReferences, type ExcludedReference, type RankedReference } from '@/lib/expertReferences/selection';
import type { ReferenceView } from '@/lib/expertReferences/store';
import { secondsToLapTime, type LapFile, type Track } from '@/lib/lapData';
import ConditionsComparison from './ConditionsComparison';
import { api, errorText, formatLapTime, inputClass } from './shared';

// Lap Compare's Expert Reference (docs/expert-references.md, phase 4): an Admin picks one of the references they may
// see as the Target lap. The list is ranked for the Compare lap by selection.ts (same simulator, car and track layout
// first, then the conditions and the reference's quality; never by lap time) with the reasons for the recommendation;
// references of another car or track stay pickable, below, with why they don't fit. The picked reference's 60 Hz CSV
// (lapCsv.ts) is fetched from the Admin-only files route and handed to Lap Compare as an ordinary LapFile, so every
// chart, table and summary works on it unchanged. Admins only: the routes answer anyone else 404.

// The reference's track in Lap Compare's list: by Track Data's key, exactly (a Track's name is its key, toLapTrack)
export const referenceTrack = (tracks: Track[], ref: ReferenceView) =>
  ref.trackKey ? tracks.find((track) => track.name.toLowerCase() === ref.trackKey!.toLowerCase()) : undefined;

// Whether a lap is of the reference's car: by iRacing's car path when the lap has one (laps the collector uploaded),
// else by the exact name. Never a similar name
export function sameCar(ref: ReferenceView, lap: Pick<LapFile, 'carName' | 'carKey'>): boolean {
  const refPath = carPathForName(ref.carName);
  if (lap.carKey && refPath) return lap.carKey.toLowerCase() === refPath.toLowerCase();
  return ref.carName.trim().toLowerCase() === lap.carName.trim().toLowerCase();
}

// The conditions of a lap Lap Compare holds: only laps the collector uploaded have them
export const lapConditions = (lap: LapFile | null): ReferenceConditions => conditionsFromRecordedLap(lap?.conditions ?? null);

export default function LapCompareReference({
  tracks,
  compareLap,
  pickedId,
  onPick,
}: {
  tracks: Track[];
  compareLap: LapFile | null;
  // The reference that is the Target lap now, if any
  pickedId: string | null;
  onPick: (lap: LapFile, reference: ReferenceView) => void;
}) {
  const { t: dictionary, fmt } = useLanguage();
  const t = dictionary.expertReferences;
  const tl = t.lapCompare;
  const [references, setReferences] = useState<ReferenceView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void api<{ references: ReferenceView[] }>('/api/admin/expert-references').then((result) => {
      if (!live) return;
      if (result.ok) setReferences(result.data.references);
      else setError(errorText(t, fmt, result));
    });
    return () => {
      live = false;
    };
  }, [t, fmt]);

  // Only full laps with a CSV can be a Target lap; archived and invalid ones never
  const usable = useMemo(
    () => (references ?? []).filter((r) => r.hasTargetLapCsv && r.fullLap && !r.isArchived && r.validationStatus !== 'invalid'),
    [references]
  );

  // Ranked for the Compare lap: the simulator, car and track ids come from the references that match it exactly
  const ranking = useMemo((): { ranked: RankedReference[]; excluded: ExcludedReference[]; recommended: RankedReference | null } | null => {
    if (!compareLap || usable.length === 0) return null;
    // A reference of exactly the Compare lap's car and layout gives the Car Data and Track Data ids to rank by
    const match = usable.find((r) => sameCar(r, compareLap) && sameTrackAs(tracks, r, compareLap));
    if (!match || match.carId === null || match.trackId === null) return null;
    return rankReferences(
      usable.map((r) => ({
        id: r.id,
        simulator: r.simulator,
        carId: r.carId,
        trackId: r.trackId,
        validationStatus: r.validationStatus as 'valid' | 'warnings' | 'invalid' | 'unvalidated',
        fullLap: r.fullLap === true,
        averageSpacingM: r.spatialResolutionM,
        coachingChannelCount: r.availableChannels?.length ?? 0,
        isPreferred: r.isPreferred,
        isArchived: r.isArchived,
        conditions: r.conditions,
      })),
      {
        simulator: compareLap.simulator ?? 'iracing',
        carId: match.carId,
        trackId: match.trackId,
        conditions: lapConditions(compareLap),
        manualReferenceId: pickedId,
      }
    );
  }, [usable, compareLap, tracks, pickedId]);

  const byId = new Map(usable.map((r) => [r.id, r]));
  const fits = ranking?.ranked.map((r) => byId.get(r.id)!).filter(Boolean) ?? [];
  const excludedReason = new Map(ranking?.excluded.map((e) => [e.id, e.reason]) ?? []);
  const others = usable.filter((r) => !fits.includes(r));
  const recommended = ranking?.recommended ? byId.get(ranking.recommended.id) : undefined;
  const label = (r: ReferenceView) => `${r.expertDriverName} · ${r.carName} · ${r.trackName} · ${formatLapTime(r.lapTimeMs)}`;

  const pick = async (id: string) => {
    const ref = byId.get(id);
    if (!ref) return;
    setLoading(id);
    setError(null);
    try {
      const response = await fetch(`/api/admin/expert-references/${id}/files/csv`);
      if (!response.ok) {
        const data = await response.json().catch(() => ({}));
        throw new Error(errorText(t, fmt, { code: typeof data.code === 'string' ? data.code : 'failed', details: data.details ?? {} }));
      }
      const csv = await response.text();
      const rows = csv.split(/\r?\n/).filter((line) => line.trim()).length - 1;
      const seconds = ref.lapTimeMs ? ref.lapTimeMs / 1000 : rows / 60;
      const track = referenceTrack(tracks, ref);
      const lap: LapFile = {
        file: new File([csv], ref.lapFileName ?? `expert-reference-${ref.id}.csv`, { type: 'text/csv' }),
        driverName: ref.expertDriverName,
        carName: ref.carName,
        carKey: carPathForName(ref.carName),
        // Track Data's name, which Lap Compare matches its track list against
        trackName: track?.fileName ?? ref.trackName,
        lapTime: secondsToLapTime(seconds),
        fileId: `ref${ref.id.replace(/-/g, '').slice(0, 12)}`,
        simulator: ref.simulator,
        expertReferenceId: ref.id,
      };
      onPick(lap, ref);
    } catch (err) {
      setError(fmt(tl.failed, { error: err instanceof Error ? err.message : t.errors.failed }));
    } finally {
      setLoading(null);
    }
  };

  const reasonText = (reasons: RankedReference['reasons']) =>
    reasons.filter((r) => r !== 'manual').map((r) => tl.reasons[r]).join(', ');

  return (
    <div className="rounded-lg border border-border bg-card px-4 py-3 space-y-2" data-testid="expert-reference-target">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="flex items-center gap-2 text-sm font-medium text-foreground">
          <Trophy className="h-4 w-4 text-amber-500" aria-hidden />
          {tl.title}
        </p>
        <p className="text-xs text-muted-foreground">{tl.help}</p>
      </div>
      {references === null && !error ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {tl.loading}
        </p>
      ) : usable.length === 0 ? (
        !error && <p className="text-sm text-muted-foreground">{tl.empty}</p>
      ) : (
        <>
          {compareLap && !ranking && <p className="text-xs text-muted-foreground">{tl.noMatch}</p>}
          {recommended && ranking?.recommended && recommended.id !== pickedId && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-foreground">{fmt(tl.recommended, { name: label(recommended) })}</span>
              <button
                type="button"
                disabled={loading !== null}
                onClick={() => void pick(recommended.id)}
                className="rounded-md border border-primary px-2 py-0.5 text-xs font-semibold text-primary hover:bg-primary hover:text-white disabled:opacity-50"
              >
                {tl.useRecommended}
              </button>
              <span className="w-full text-xs text-muted-foreground">{fmt(tl.why, { reasons: reasonText(ranking.recommended.reasons) })}</span>
            </div>
          )}
          <label className="block text-sm">
            <span className="sr-only">{tl.choose}</span>
            <select
              value={pickedId && byId.has(pickedId) ? pickedId : ''}
              disabled={loading !== null}
              onChange={(e) => e.target.value && void pick(e.target.value)}
              className={inputClass}
              aria-label={tl.choose}
            >
              <option value="">{tl.choose}</option>
              {fits.length > 0 && (
                <optgroup label={tl.recommendedGroup}>
                  {fits.map((r) => (
                    <option key={r.id} value={r.id}>
                      {label(r)}
                    </option>
                  ))}
                </optgroup>
              )}
              {others.length > 0 && (
                <optgroup label={fits.length > 0 || compareLap ? tl.otherGroup : tl.allGroup}>
                  {others.map((r) => {
                    const why = excludedReason.get(r.id);
                    return (
                      <option key={r.id} value={r.id}>
                        {label(r)}
                        {why ? ` (${tl.excluded[why]})` : ''}
                      </option>
                    );
                  })}
                </optgroup>
              )}
            </select>
          </label>
          {loading && (
            <p className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3 w-3 animate-spin" aria-hidden /> {tl.loadingLap}
            </p>
          )}
        </>
      )}
      {error && <p className="text-sm text-red-500">{error}</p>}
    </div>
  );
}

// Whether the Compare lap is on the reference's track layout: Track Data's track by key for the reference, matched to
// the lap by Track Data's name (what Lap Compare's laps carry)
function sameTrackAs(tracks: Track[], ref: ReferenceView, lap: LapFile): boolean {
  const track = referenceTrack(tracks, ref);
  return !!track && track.fileName.trim().toLowerCase() === lap.trackName.trim().toLowerCase();
}

// The conditions panel under the laps while the Target lap is an expert reference: the reference's conditions against
// the Compare lap's recorded ones, or why they can't be compared
export function ReferenceConditionsPanel({ reference, compareLap }: { reference: ReferenceView; compareLap: LapFile | null }) {
  const { t: dictionary } = useLanguage();
  const t = dictionary.expertReferences;
  const tl = t.lapCompare;
  const mine = lapConditions(compareLap);
  const hasReference = Object.keys(reference.conditions ?? {}).length > 0;
  const hasLap = Object.keys(mine).length > 0;
  return (
    <div className="rounded-lg border border-border bg-card px-4 py-3 space-y-2" data-testid="expert-reference-conditions">
      <p className="text-sm font-medium text-foreground">{tl.conditionsTitle}</p>
      {compareLap && !sameCar(reference, compareLap) && <p className="text-sm text-amber-500">{tl.differentCar}</p>}
      {!compareLap ? null : !hasLap ? (
        <p className="text-sm text-muted-foreground">{tl.noLapConditions}</p>
      ) : !hasReference ? (
        <p className="text-sm text-muted-foreground">{tl.noReferenceConditions}</p>
      ) : (
        <ConditionsComparison reference={reference.conditions} other={mine} referenceLabel={tl.expert} otherLabel={tl.yours} />
      )}
    </div>
  );
}
