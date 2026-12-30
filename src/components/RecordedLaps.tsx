'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';

import DriverMultiSelect, { type DriverPick } from '@/components/DriverMultiSelect';
import RaceFlag from '@/components/RaceFlag';
import { useLanguage } from '@/components/LanguageProvider';
import SessionConditions from '@/components/SessionConditions';
import SetTargetLapDialog, { type SetTargetLapStep } from '@/components/SetTargetLapDialog';
import StintFuelTires from '@/components/StintFuelTires';
import type { CollectorLapSummary, LapOwner } from '@/lib/collectorLaps';
import { LAP_FLAGS } from '@/lib/raceFlags';
import {
  formatLapTime,
  sameTrackName,
  secondsToLapTime,
  type LapFile,
  type Track,
} from '@/lib/lapData';
import { STINT_LIMITS } from '@/lib/roles';
import { simulatorShortName } from '@/lib/simulatorNames';
import { sectorColors, type SectorColor } from '@/lib/sectorColors';
import { targetLapParts, uploadTargetLap, type SavedTargetLap } from '@/lib/targetLapUpload';
import { weatherFromLapConditions } from '@/lib/targetLapWeather';

// Laps more than this far apart start a new session in the list (offline sessions have no iRacing IDs)
const SESSION_GAP_MS = 30 * 60 * 1000;

// key is unique per session (for React); sameAs is what laps of one session share
type Session = { key: string; sameAs: string; laps: CollectorLapSummary[] };

// A new iRacing session counts its laps from the start again, so a lap numbered lower than the one before it (or the
// same, unless it's that very lap uploaded twice, e.g. a played-back .ibt under --upload) starts a new session. Offline
// sessions have no iRacing IDs, so back-to-back ones are told apart only this way
const restartsLaps = (lap: CollectorLapSummary, previous: CollectorLapSummary) =>
  lap.lapNumber < previous.lapNumber ||
  // the out lap can carry the number of the lap after it
  (lap.lapNumber === previous.lapNumber && lap.lapTimeSeconds !== previous.lapTimeSeconds && !previous.pitOut);

// Laps recorded by the RacingCoach collector, grouped into sessions (stints), newest first. Within a session the
// laps are in the order they were driven.
function groupSessions(laps: CollectorLapSummary[]): Session[] {
  const sessions: Session[] = [];
  const oldestFirst = [...laps].sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.id - b.id);
  for (const lap of oldestFirst) {
    // The account keeps two drivers' laps from one session apart when All Drivers is shown, even when they
    // share a name or drove on the same iRacing account
    const sameAs = [lap.userId, lap.track, lap.car, lap.sessionId, lap.subSessionId, lap.sessionNum].join('|');
    const current = sessions.at(-1);
    const previous = current?.laps.at(-1);
    if (
      current &&
      previous &&
      current.sameAs === sameAs &&
      !restartsLaps(lap, previous) &&
      Date.parse(lap.recordedAt) - Date.parse(previous.recordedAt) < SESSION_GAP_MS
    ) {
      current.laps.push(lap);
    } else {
      sessions.push({ key: String(lap.id), sameAs, laps: [lap] });
    }
  }
  return sessions.reverse();
}

// A session's deletion date (lapRetentionRules.ts) is highlighted this long before it
const EXPIRY_WARNING_MS = 3 * 24 * 60 * 60 * 1000;

// A clean lap: no pit road, no off-track, no incidents
const isClean = (lap: CollectorLapSummary) => !lap.pitRoad && !lap.offTrack && lap.incidents === 0;

const lapFileId = (lap: CollectorLapSummary) => `rc${lap.clientLapId.replace(/-/g, '')}`;

// The Track Data track of a lap: by iRacing's track key (a Track's `name`, see toLapTrack), as iRacing can name a
// layout differently from Track Data ("Mobility Resort Motegi (Full Road Course)" is "(Grand Prix)"); by name only
// for laps from collectors before 1.29.0, which have no key
function lapTrack(tracks: Track[], lap: CollectorLapSummary): Track | undefined {
  const key = lap.trackKey?.toLowerCase();
  return key
    ? tracks.find((track) => track.name.toLowerCase() === key)
    : tracks.find((track) => sameTrackName(track.fileName, lap.track));
}

// The lap's track name for its LapFile and file name: Track Data's when it's found, so the Racing tabs (which
// match lap files to Track Data by name) and the Target Lap's file name agree with it; else iRacing's
const lapTrackName = (tracks: Track[], lap: CollectorLapSummary) => lapTrack(tracks, lap)?.fileName ?? lap.track;

// The lap's file name, for its LapFile and its download
const lapFileName = (lap: CollectorLapSummary, trackName: string) =>
  `RacingCoach - ${lap.driver} - ${lap.car} - ${trackName} - ${secondsToLapTime(lap.lapTimeSeconds)} - Sim${lap.simulator ?? 'iracing'}Lap${lapFileId(lap)}.csv`;

function toLapFile(lap: CollectorLapSummary, trackName: string, csv: string): LapFile {
  const lapTime = secondsToLapTime(lap.lapTimeSeconds);
  const fileId = lapFileId(lap);
  return {
    file: new File([csv], lapFileName(lap, trackName), { type: 'text/csv' }),
    driverName: lap.driver,
    carName: lap.car,
    carKey: lap.carKey,
    trackName,
    lapTime,
    fileId,
    clientLapId: lap.clientLapId,
    lapNumber: lap.lapNumber,
    conditions: lap.conditions,
    completedAt: lap.completedAt,
    simulator: lap.simulator,
  };
}

// The sector boxes' colors (sectorColors): the stint's fastest, faster than the lap before (or the first time), slower
const SECTOR_BOX_CLASS: Record<SectorColor, string> = {
  purple: 'bg-fuchsia-500',
  green: 'bg-green-500',
  grey: 'bg-slate-400',
  none: 'border border-slate-500/60',
};

const smallButtonClass =
  'px-3 py-1 text-xs font-semibold bg-card border border-border rounded-lg text-foreground hover:border-primary hover:text-primary transition-colors';

// Lets a signed-in user pick laps the RacingCoach collector uploaded. onChange gets the picked laps
// (once their CSVs have loaded) as LapFiles, the same as dropped lap CSVs.
// Each lap also has a Target checkbox: Set Target saves the one ticked lap as the user's Target Lap
// (/api/account/target-lap, shown on the Account page).
// A Compare column takes up to two laps; Compare sends them to onCompare, fastest first (the Racing
// page opens them in Lap Compare as the Target and Compare laps). With one lap ticked there, Compare to Target sends
// the user's Target Lap as the Target lap and that lap as the Compare lap; it says No Target Set without a Target Lap.
// A Driver box picks whose laps are listed (their own at first), any number of drivers or All Drivers. Coaches and
// Admins can pick every account with laps; Users only themselves and Coaches (the API enforces it).
export default function RecordedLaps({
  tracks,
  onChange,
  onCompare,
  onTargetLapSet,
  targetLapVersion = 0,
  maxPicks = Infinity,
}: {
  tracks: Track[];
  onChange: (laps: LapFile[]) => void;
  onCompare?: (base: LapFile, compare: LapFile) => void;
  // After Set Target saved a new Target Lap
  onTargetLapSet?: () => void;
  // Changes when the Target Lap is set or removed, so Compare to Target checks for it again
  targetLapVersion?: number;
  // The most laps that can be ticked for the debrief; ticks past it are refused (Select clean ticks the first ones)
  maxPicks?: number;
}) {
  const { t: dictionary, fmt, plural, locale } = useLanguage();
  const t = dictionary.recordedLaps;
  const [status, setStatus] = useState<'loading' | 'signed-out' | 'ready' | 'error'>('loading');
  const [laps, setLaps] = useState<CollectorLapSummary[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [files, setFiles] = useState<Record<number, LapFile>>({});
  const [loading, setLoading] = useState<Set<number>>(new Set());
  const [error, setError] = useState('');
  // Laps ticked in the Target column, and Set Target's dialog and its lap (kept after it closes, while it fades out)
  const [targetPicks, setTargetPicks] = useState<Set<number>>(new Set());
  const [targetOpen, setTargetOpen] = useState(false);
  const [targetLap, setTargetLap] = useState<CollectorLapSummary | null>(null);
  const [targetStep, setTargetStep] = useState<SetTargetLapStep>('confirm');
  const [targetError, setTargetError] = useState('');
  // Laps ticked in the Compare column, oldest tick first (at most two), and whether Compare is loading them
  const [comparePicks, setComparePicks] = useState<number[]>([]);
  const [comparing, setComparing] = useState(false);
  // The user's Target Lap (null when none is set, undefined while loading), and whether Compare to Target is loading
  const [savedTarget, setSavedTarget] = useState<SavedTargetLap | null | undefined>(undefined);
  const [comparingTarget, setComparingTarget] = useState(false);
  // The drivers the user can pick, whose laps are shown, and which driver is them
  const [drivers, setDrivers] = useState<LapOwner[] | null>(null);
  // null until drivers are picked (the user's own laps)
  const [driverPick, setDriverPick] = useState<DriverPick | null>(null);
  const [currentUserId, setCurrentUserId] = useState<number | null>(null);
  // How many of the newest stints are listed (recordedStintLimit: 8 for Bronze, 20 for Silver, 50 for Gold, Coaches
  // and Admins); it picks the message shown when there are more
  const [stintLimit, setStintLimit] = useState<number | null>(null);
  // The signed-in user's membership level and how many days it keeps each lap
  const [retention, setRetention] = useState<{ level: string; days: number } | null>(null);
  // When the laps were loaded, to tell which are about to be deleted
  const [loadedAt, setLoadedAt] = useState(0);
  // The stints (Session keys) whose Fuel & Tires are open
  const [fuelTiresOpen, setFuelTiresOpen] = useState<Set<string>>(new Set());

  useEffect(() => {
    // A slower answer for drivers picked earlier mustn't replace the ones picked last
    let current = true;
    const userId = driverPick === null ? null : driverPick === 'all' ? 'all' : driverPick.join(',');
    fetch(userId === null ? '/api/collector/laps' : `/api/collector/laps?userId=${userId}`)
      .then(async (res) => {
        if (!current) return;
        if (res.status === 401) return setStatus('signed-out');
        const data = await res.json();
        if (!current) return;
        if (!res.ok) throw new Error(data.error || t.failedLoad);
        setLaps(data.laps);
        setStintLimit(data.stintLimit ?? null);
        setRetention(data.retention ?? null);
        setLoadedAt(Date.now());
        if (data.drivers) {
          setDrivers(data.drivers);
          setCurrentUserId(data.currentUserId);
        }
        setStatus('ready');
      })
      .catch((err: Error) => {
        if (!current) return;
        setError(err.message);
        setStatus('error');
      });
    return () => {
      current = false;
    };
  }, [t, driverPick]);

  useEffect(() => {
    if (!onCompare) return;
    let current = true;
    fetch('/api/account/target-lap?info=1')
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (current) setSavedTarget(res.ok ? data.targetLap : null);
      })
      .catch(() => {
        if (current) setSavedTarget(null);
      });
    return () => {
      current = false;
    };
  }, [onCompare, targetLapVersion]);

  // Shows other drivers' laps, starting over with nothing picked
  const changeDrivers = (pick: DriverPick) => {
    setSelected(new Set());
    setFiles({});
    setLoading(new Set());
    setTargetPicks(new Set());
    setComparePicks([]);
    setError('');
    setStatus('loading');
    setDriverPick(pick);
  };

  const shownPick: DriverPick = driverPick ?? (currentUserId ? [currentUserId] : []);
  const driverPicker = drivers && (
    <DriverMultiSelect drivers={drivers} currentUserId={currentUserId} value={shownPick} onChange={changeDrivers} />
  );

  const allSessions = useMemo(() => groupSessions(laps), [laps]);
  const sessions = stintLimit === null ? allSessions : allSessions.slice(0, stintLimit);
  const moreStints = allSessions.length > sessions.length;

  // Report the picked laps whose CSVs have loaded, in the order they were driven
  useEffect(() => {
    onChange(
      laps
        .filter((lap) => selected.has(lap.id) && files[lap.id])
        .sort((a, b) => a.recordedAt.localeCompare(b.recordedAt) || a.id - b.id)
        .map((lap) => files[lap.id])
    );
  }, [laps, selected, files, onChange]);

  const loadCsvs = async (toLoad: CollectorLapSummary[]) => {
    const missing = toLoad.filter((lap) => !files[lap.id] && !loading.has(lap.id));
    if (missing.length === 0) return;
    setLoading((prev) => new Set([...prev, ...missing.map((lap) => lap.id)]));
    const results = await Promise.allSettled(
      missing.map(async (lap) => {
        const res = await fetch(`/api/collector/laps/${lap.id}`);
        if (!res.ok) throw new Error(fmt(t.lapCouldNotLoad, { lap: lap.lapNumber }));
        return toLapFile(lap, lapTrackName(tracks, lap), await res.text());
      })
    );
    const loaded: Record<number, LapFile> = {};
    const failed: number[] = [];
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') loaded[missing[i].id] = result.value;
      else failed.push(missing[i].id);
    });
    setFiles((prev) => ({ ...prev, ...loaded }));
    setLoading((prev) => new Set([...prev].filter((id) => !missing.some((lap) => lap.id === id))));
    if (failed.length > 0) {
      setSelected((prev) => new Set([...prev].filter((id) => !failed.includes(id))));
      setError(plural(failed.length, t.lapsCouldNotLoad));
    }
  };

  // Ticks (on) or unticks the picked laps. With clearFirst, every lap in clearFirst is unticked before
  // the picked ones are ticked, in one update (Select clean = Clear, then tick the clean laps).
  const select = (picked: CollectorLapSummary[], on: boolean, clearFirst: CollectorLapSummary[] = []) => {
    setError('');
    setSelected((prev) => {
      const next = new Set(prev);
      for (const lap of clearFirst) next.delete(lap.id);
      for (const lap of picked) {
        if (!on) next.delete(lap.id);
        else if (next.size < maxPicks) next.add(lap.id);
      }
      return next;
    });
    if (on) void loadCsvs(picked.slice(0, Math.max(0, maxPicks)));
  };

  // Only one target lap at a time: ticking one clears every other Target tick (in all sessions)
  const toggleTarget = (lap: CollectorLapSummary, on: boolean) => {
    setTargetPicks(on ? new Set([lap.id]) : new Set());
  };

  // At most two Compare ticks: a third tick unticks the oldest one
  const toggleCompare = (lap: CollectorLapSummary, on: boolean) => {
    setComparePicks((prev) => (on ? [...prev.filter((id) => id !== lap.id), lap.id].slice(-2) : prev.filter((id) => id !== lap.id)));
  };

  // The lap's CSV as a LapFile, from the cache or fetched (and cached)
  const lapFile = async (lap: CollectorLapSummary): Promise<LapFile> => {
    const cached = files[lap.id];
    if (cached) return cached;
    const res = await fetch(`/api/collector/laps/${lap.id}`);
    if (!res.ok) throw new Error(fmt(t.lapCouldNotLoad, { lap: lap.lapNumber }));
    const file = toLapFile(lap, lapTrackName(tracks, lap), await res.text());
    setFiles((prev) => ({ ...prev, [lap.id]: file }));
    return file;
  };

  // Sends the two Compare laps to Lap Compare: the faster one as the Target lap
  const compare = async () => {
    const picked = laps.filter((lap) => comparePicks.includes(lap.id));
    if (picked.length !== 2 || !onCompare) return;
    const [base, other] = [...picked].sort((a, b) => a.lapTimeSeconds - b.lapTimeSeconds);
    setError('');
    setComparing(true);
    try {
      const [baseFile, otherFile] = await Promise.all([lapFile(base), lapFile(other)]);
      onCompare(baseFile, otherFile);
    } catch (err) {
      setError(fmt(t.compareFailed, { error: err instanceof Error ? err.message : dictionary.common.unknownError }));
      setComparing(false);
    }
  };

  // Sends the user's Target Lap (as the Target lap) and the one Compare lap to Lap Compare. A Target Lap whose file
  // name isn't a lap file name takes the Compare lap's car and track, and its time from its 60 Hz rows.
  const compareToTarget = async () => {
    const lap = laps.find((l) => comparePicks.includes(l.id));
    if (comparePicks.length !== 1 || !lap || !savedTarget || !onCompare) return;
    setError('');
    setComparingTarget(true);
    try {
      const [lapToCompare, csv] = await Promise.all([
        lapFile(lap),
        fetch('/api/account/target-lap').then(async (res) => {
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || dictionary.api.failedLoadTargetLap);
          return res.text();
        }),
      ]);
      const parts = targetLapParts(savedTarget.fileName);
      const rows = csv.split(/\r?\n/).filter((line) => line.trim()).length - 1;
      const target: LapFile = {
        file: new File([csv], savedTarget.fileName, { type: 'text/csv' }),
        driverName: parts?.driver ?? savedTarget.fileName,
        carName: parts?.car ?? lapToCompare.carName,
        trackName: parts?.track ?? lapToCompare.trackName,
        lapTime: parts?.lapTime ?? secondsToLapTime(rows / 60),
        fileId: 'target',
      };
      onCompare(target, lapToCompare);
    } catch (err) {
      setError(fmt(t.compareFailed, { error: err instanceof Error ? err.message : dictionary.common.unknownError }));
      setComparingTarget(false);
    }
  };

  // Set Target opens the dialog for the one lap ticked in the session's Target column
  const openSetTarget = (session: Session) => {
    const lap = session.laps.find((l) => targetPicks.has(l.id));
    if (!lap) return;
    setTargetLap(lap);
    setTargetStep('confirm');
    setTargetError('');
    setTargetOpen(true);
  };

  const closeSetTarget = useCallback(() => setTargetOpen(false), []);

  // Saves the dialog's lap as the user's Target Lap (Debrief Coach's Target Lap card)
  const setTarget = async () => {
    if (!targetLap) return;
    setTargetError('');
    setTargetStep('saving');
    try {
      const file = await lapFile(targetLap);
      // With the weather the lap was driven in, for the Target Lap card
      await uploadTargetLap(file.file, dictionary.api.failedSaveTargetLap, weatherFromLapConditions(file.conditions, 'recordedLap', file.completedAt), file.simulator);
      setTargetStep('saved');
      onTargetLapSet?.();
    } catch (err) {
      setTargetError(fmt(t.setTargetFailed, { error: err instanceof Error ? err.message : dictionary.common.unknownError }));
      setTargetStep('confirm');
    }
  };

  if (status === 'loading') {
    return (
      <div className="space-y-2">
        {driverPicker}
        <p className="text-sm text-muted-foreground">{t.loading}</p>
      </div>
    );
  }
  if (status === 'signed-out') {
    return (
      <p className="text-sm text-muted-foreground">
        <a href="/login" className="text-primary hover:underline">{t.logIn}</a>
        {t.signedOut}
      </p>
    );
  }
  if (status === 'error') {
    return <p className="text-sm text-primary">{error}</p>;
  }
  if (laps.length === 0) {
    return (
      <div className="space-y-2">
        {driverPicker}
        <p className="text-sm text-muted-foreground">
          {t.noneBefore}
          <a href="/account" className="text-primary hover:underline">{t.account}</a>
          {t.noneAfter}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {driverPicker}
      {error && (
        <div className="px-4 py-3 rounded-lg border text-sm bg-primary/10 border-primary/40 text-red-300">{error}</div>
      )}
      <SetTargetLapDialog
        open={targetOpen}
        step={targetStep}
        fileName={targetLap ? lapFileName(targetLap, lapTrackName(tracks, targetLap)) : ''}
        error={targetError}
        onConfirm={() => void setTarget()}
        onClose={closeSetTarget}
      />
      {retention && (
        <p className="text-xs text-muted-foreground">
          {fmt(t.retentionNotice, {
            level: dictionary.pricing.levelNames[retention.level] ?? retention.level,
            days: retention.days,
          })}{' '}
          <a href="/privacy#lap-telemetry-retention" className="text-primary hover:underline">
            {t.privacyPolicy}
          </a>
        </p>
      )}
      {moreStints &&
        (stintLimit === STINT_LIMITS.bronze || stintLimit === STINT_LIMITS.silver ? (
          <p className="px-4 py-3 rounded-lg border text-sm bg-yellow-500/10 border-yellow-500/40 text-yellow-200">
            {stintLimit === STINT_LIMITS.bronze ? t.bronzeStintLimit : t.silverStintLimit}
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            {fmt(t.maxStintLimit, { n: stintLimit ?? STINT_LIMITS.max })}
          </p>
        ))}
      {/* Scrolls on its own so a long list doesn't run down the page */}
      <div className="max-h-[36rem] overflow-y-auto space-y-2 pr-1">
      {sessions.map((session, index) => {
        const first = session.laps[0];
        // An out lap starts in the pit stall, so it isn't a lap time to beat (unless it's all there is)
        const timed = session.laps.filter((lap) => !lap.pitOut);
        const best = Math.min(...(timed.length > 0 ? timed : session.laps).map((lap) => lap.lapTimeSeconds));
        // The colors of each lap's sector boxes, in the order the laps were driven
        const sectors = sectorColors(session.laps.map((lap) => lap.sectorTimes));
        const pickedCount = session.laps.filter((lap) => selected.has(lap.id)).length;
        const targetCount = session.laps.filter((lap) => targetPicks.has(lap.id)).length;
        // Compare can pair laps from different sessions; it's enabled in each session holding one of them
        const comparesHere = session.laps.some((lap) => comparePicks.includes(lap.id));
        const inTrackData = tracks.length === 0 || lapTrack(tracks, first) !== undefined;
        // How the session ended: its last lap with conditions (none for laps from collectors before 1.40.0)
        const endConditions = session.laps.findLast((lap) => lap.conditions !== null)?.conditions;
        // When the session's first lap is deleted
        const firstExpiry = Math.min(...session.laps.map((lap) => Date.parse(lap.expiresAt)));
        const expiresSoon = firstExpiry - loadedAt < EXPIRY_WARNING_MS;
        // The setup the stint was driven with: its last lap's (collectors from 1.111.0)
        const setupLap = session.laps.findLast((lap) => lap.setupName !== null);
        const showFuelTires = fuelTiresOpen.has(session.key);
        return (
          <details key={session.key} open={index === 0} className="bg-card border border-border rounded-lg">
            <summary className="cursor-pointer px-4 py-3 text-sm">
              <span className="font-semibold text-red-500">{first.driver} • </span>
              <span className="font-semibold text-foreground">{first.track}</span>
              <span className="text-muted-foreground"> • {simulatorShortName(first.simulator)} • {first.car}</span>
              {setupLap && (
                <span className="text-muted-foreground">
                  {' • '}
                  {fmt(t.fuelTires.setup, { name: setupLap.setupName ?? '' })}
                  {setupLap.setupFixed && (
                    <span className="ml-1.5 rounded bg-secondary px-1.5 py-0.5 text-[11px] font-semibold text-foreground">
                      {t.fuelTires.fixed}
                    </span>
                  )}
                </span>
              )}
              {/* Opens and closes the stint's Fuel & Tires; a press opens the stint too, and never toggles it */}
              <button
                type="button"
                aria-expanded={showFuelTires}
                data-track="fuel-tires"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const details = e.currentTarget.closest('details');
                  if (details && !showFuelTires) details.open = true;
                  setFuelTiresOpen((prev) => {
                    const next = new Set(prev);
                    if (next.has(session.key)) next.delete(session.key);
                    else next.add(session.key);
                    return next;
                  });
                }}
                className="ml-3 rounded-lg bg-orange-300 px-3 py-0.5 align-middle text-xs font-semibold text-orange-950 transition-colors hover:bg-orange-200"
              >
                {t.fuelTires.button}
              </button>
              <span className="block text-xs text-muted-foreground">
                {new Date(first.recordedAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })} •{' '}
                {dictionary.laps.sessionTypes[first.sessionType] ?? first.sessionType} •{' '}
                {plural(session.laps.length, t.lapCount)} • {fmt(t.best, { time: formatLapTime(secondsToLapTime(best)) })} •{' '}
                <span className={expiresSoon ? 'text-yellow-300' : undefined}>
                  {fmt(t.expires, { date: new Date(firstExpiry).toLocaleDateString(locale, { dateStyle: 'medium' }) })}
                </span>
                {pickedCount > 0 && <span className="text-primary"> • {fmt(t.selectedCount, { n: pickedCount })}</span>}
              </span>
              {endConditions && <SessionConditions conditions={endConditions} />}
            </summary>

            <div className="px-4 pb-3 space-y-2">
              {showFuelTires && <StintFuelTires laps={session.laps} />}
              {!inTrackData && (
                <p className="px-3 py-2 rounded-lg border text-xs bg-yellow-500/10 border-yellow-500/40 text-yellow-200">
                  {fmt(t.notInTrackData, { track: first.track })}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <button type="button" className={smallButtonClass} onClick={() => select(session.laps, false)}>
                  {t.clear}
                </button>
                <button
                  type="button"
                  className={smallButtonClass}
                  onClick={() => select(session.laps.filter(isClean), true, session.laps)}
                >
                  {t.selectClean}
                </button>
                <button type="button" className={smallButtonClass} onClick={() => select(session.laps, true)}>
                  {t.selectAll}
                </button>
                {/* Only enabled with exactly one lap ticked in this session's Target column */}
                <button
                  type="button"
                  disabled={targetCount !== 1}
                  onClick={() => openSetTarget(session)}
                  className="px-3 py-1 text-xs font-semibold rounded-lg text-white bg-green-600 hover:bg-green-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {t.setTarget}
                </button>
                {/* Only enabled with exactly two laps ticked in the Compare column */}
                {onCompare && (
                  <button
                    type="button"
                    disabled={comparePicks.length !== 2 || !comparesHere || comparing}
                    onClick={() => void compare()}
                    className="px-3 py-1 text-xs font-semibold rounded-lg text-white bg-blue-600 hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {comparing && comparesHere ? t.loadingShort : t.compare}
                  </button>
                )}
                {/* Only enabled with exactly one lap ticked in the Compare column and a Target Lap set */}
                {onCompare && (
                  <button
                    type="button"
                    disabled={comparePicks.length !== 1 || !comparesHere || !savedTarget || comparingTarget}
                    onClick={() => void compareToTarget()}
                    data-track="compare-to-target"
                    className="px-3 py-1 text-xs font-semibold rounded-lg text-white bg-blue-600 hover:bg-blue-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {comparingTarget && comparesHere
                      ? t.loadingShort
                      : savedTarget === null
                        ? t.noTargetSet
                        : t.compareToTarget}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-3 px-2 text-xs text-muted-foreground">
                <span className="w-5" />
                <span className="w-12 text-center">{t.debriefColumn}</span>
                <span className="w-12 text-center">{t.targetColumn}</span>
                {onCompare && <span className="w-12 text-center">{t.compareColumn}</span>}
              </div>
              <ul className="space-y-1">
                {session.laps.map((lap, lapIndex) => (
                  <li key={lap.id} className="flex items-center gap-3 px-2 py-1 rounded hover:bg-secondary text-sm">
                    {/* Downloads the lap's CSV (the same route that loads it for analysis) */}
                    <a
                      href={`/api/collector/laps/${lap.id}?download=${encodeURIComponent(lapFileName(lap, lapTrackName(tracks, lap)))}`}
                      download={lapFileName(lap, lapTrackName(tracks, lap))}
                      title={fmt(t.downloadLap, { lap: lap.lapNumber })}
                      aria-label={fmt(t.downloadLap, { lap: lap.lapNumber })}
                      data-track="download-lap"
                      className="w-5 flex justify-center text-muted-foreground hover:text-primary transition-colors"
                    >
                      <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M12 3v12" />
                        <path d="m7 10 5 5 5-5" />
                        <path d="M5 21h14" />
                      </svg>
                    </a>
                    <span className="w-12 flex justify-center">
                      <input
                        id={`debrief-lap-${lap.id}`}
                        type="checkbox"
                        checked={selected.has(lap.id)}
                        disabled={!selected.has(lap.id) && selected.size >= maxPicks}
                        onChange={(e) => select([lap], e.target.checked)}
                        className="accent-primary"
                      />
                    </span>
                    <span className="w-12 flex justify-center">
                      <input
                        type="checkbox"
                        checked={targetPicks.has(lap.id)}
                        onChange={(e) => toggleTarget(lap, e.target.checked)}
                        aria-label={fmt(t.useAsTarget, { lap: lap.lapNumber })}
                        className="accent-green-600"
                      />
                    </span>
                    {onCompare && (
                      <span className="w-12 flex justify-center">
                        <input
                          type="checkbox"
                          checked={comparePicks.includes(lap.id)}
                          onChange={(e) => toggleCompare(lap, e.target.checked)}
                          aria-label={fmt(t.compareLap, { lap: lap.lapNumber })}
                          className="accent-blue-600"
                        />
                      </span>
                    )}
                    <label
                      htmlFor={`debrief-lap-${lap.id}`}
                      title={fmt(t.lapDates, {
                        completed: new Date(lap.completedAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }),
                        expires: new Date(lap.expiresAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }),
                      })}
                      className="flex items-center gap-3 cursor-pointer"
                    >
                      <span className="w-14 text-muted-foreground">{fmt(t.lapN, { lap: lap.lapNumber })}</span>
                      {/* A box per timing sector (collectors from 1.110.0), its time shown on hover; a click on one
                          doesn't tick the lap's checkbox */}
                      {sectors[lapIndex].length > 0 && (
                        <span className="flex items-center gap-1" data-no-track onClick={(e) => e.preventDefault()}>
                          {sectors[lapIndex].map((color, k) => {
                            const time = lap.sectorTimes?.[k];
                            const label =
                              typeof time === 'number'
                                ? fmt(t.sectorTime, { n: k + 1, time: formatLapTime(secondsToLapTime(time)) })
                                : fmt(t.sectorNoTime, { n: k + 1 });
                            return (
                              <span
                                key={k}
                                tabIndex={0}
                                aria-label={label}
                                className="group relative flex h-4 items-center outline-none"
                              >
                                <span className={`block h-2.5 w-2.5 rounded-[2px] ${SECTOR_BOX_CLASS[color]}`} />
                                <span
                                  role="tooltip"
                                  className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-1 -translate-x-1/2 whitespace-nowrap rounded-md border border-border bg-card px-2 py-1 text-xs text-foreground opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus:opacity-100"
                                >
                                  {label}
                                </span>
                              </span>
                            );
                          })}
                        </span>
                      )}
                      <span className={`font-semibold ${lap.lapTimeSeconds === best ? 'text-purple-400' : 'text-foreground'}`}>
                        {formatLapTime(secondsToLapTime(lap.lapTimeSeconds))}
                      </span>
                      <span className="flex flex-wrap gap-1 text-xs">
                        {lap.pitOut ? (
                          <span className="px-1.5 rounded bg-sky-500/15 text-sky-300">{t.pitOut}</span>
                        ) : (
                          lap.pitRoad && <span className="px-1.5 rounded bg-secondary text-muted-foreground">{t.pitRoad}</span>
                        )}
                        {lap.offTrack && <span className="px-1.5 rounded bg-yellow-500/15 text-yellow-200">{t.offTrack}</span>}
                        {lap.incidents > 0 && (
                          <span className="px-1.5 rounded bg-primary/15 text-red-300">{lap.incidents}x</span>
                        )}
                        {LAP_FLAGS.filter((flag) => lap.flags.includes(flag)).map((flag) => (
                          <RaceFlag key={flag} flag={flag} label={dictionary.liveRacing.flags[flag]} className="h-4 w-5 self-center" />
                        ))}
                        {loading.has(lap.id) && <span className="text-muted-foreground">{t.loadingLap}</span>}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          </details>
        );
      })}
      </div>
    </div>
  );
}
