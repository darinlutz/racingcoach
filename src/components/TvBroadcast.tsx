'use client';

import { Maximize, Minimize, Mic, Minus, Play, Plus, Settings, SkipForward, Volume2, VolumeX, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import BroadcastVideoSwitcher from '@/components/BroadcastVideoSwitcher';
import DriverCarStatus from '@/components/DriverCarStatus';
import { useLanguage } from '@/components/LanguageProvider';
import TvEventFeed from '@/components/TvEventFeed';
import TvInputs from '@/components/TvInputs';
import TvLeaderboard from '@/components/TvLeaderboard';
import MapViewSwitch from '@/components/MapViewSwitch';
import TvMap from '@/components/TvMap';
import TvObsPanel from '@/components/TvObsPanel';
import TvLiveVideoDiagnostics from '@/components/TvLiveVideoDiagnostics';
import type { PlayerMetrics } from '@/components/LiveOBSPlayer';
import { useBroadcastTimeline } from '@/components/useBroadcastTimeline';
import { useEngineBed } from '@/components/useEngineBed';
import { useTvCommentary } from '@/components/useTvCommentary';
import { useTvFeed, type FeedStatus } from '@/components/useTvFeed';
import { useRadarCycle } from '@/components/useRadarCycle';
import { useTvRemote } from '@/components/useTvRemote';
import WeatherCenter from '@/components/WeatherCenter';
import WeatherRadar from '@/components/WeatherRadar';
import { engineBed } from '@/lib/engineBed';
import type { EngineBedConfig } from '@/lib/engineBedConfig';
import { formatLapTime } from '@/lib/liveRacingFormat';
import type { FlagKind } from '@/lib/raceFlags';
import { toneWav } from '@/lib/tvAudio';
import { isNewerSnapshot, type DirectorSnapshot } from '@/lib/videoDirector';

// TV Broadcast Mode's broadcast (src/app/tv/): the race the paired account may watch, as a TV graphics package on a
// 1920×1080 stage. Across the top the session, its flag, lap and time left, and the Weather Center (the conditions now
// and the outlook); on the left the leaderboard (TvLeaderboard, 15 rows) with the Race Announcer speaking and their
// line, and the race events, under it; on the right the followed driver (the account's own driving, else the first live
// driver; Next driver changes it), then, side by side like the Live Racing page's Split view, the OBS live video
// (TvObsPanel, always shown while the session has a stream, docs/live-video.md) and the track map with every car going
// round it (TvMap; the whole width when there's no stream), and under them the driver's inputs (TvInputs). Along the
// bottom the controls, worked with the remote's D-pad and Select: Start Broadcast (the TV's browser only plays sound
// after a button press, so commentary waits for it), Test sound, commentary and each announcer on or off, volume, mute,
// the Track map / Circle switch (MapViewSwitch, the map's panel showing the lap as a circle, LiveTrackMap's circle),
// next driver, full screen where the browser allows it, and Settings (the map's satellite imagery, screen edges,
// unpair), which the remote's Back closes. The choices are kept in the browser. While the broadcast runs the screen is
// kept awake (Wake Lock) where the browser allows it. The Broadcast Director (src/lib/videoDirector.ts) cuts the map's
// panel, and only it, to a recorded clip and back (BroadcastVideoSwitcher): the map carries on live behind the clip,
// and the OBS video and everything else beside it. While it's raining or the followed driver is on wet tires, the map
// switches to the weather radar (WeatherRadar) for 10 seconds of every minute, except during a clip. Beside the
// followed driver's name, their tires and a fuel gauge with the laps and time the fuel lasts.

const KEYS = {
  commentary: 'tv.commentary',
  lead: 'tv.leadAnnouncer',
  color: 'tv.colorAnnouncer',
  volume: 'tv.volume',
  muted: 'tv.muted',
  satellite: 'tv.satellite',
  circle: 'tv.circleMap',
  virtualCircuit: 'tv.virtualCircuit',
  videoSound: 'tv.videoSound',
} as const;
// The 3D Virtual Circuit in the map's panel (on by default): loaded only when shown
const TvVirtualCircuit = dynamic(() => import('@/components/virtualCircuit/TvVirtualCircuit'), { ssr: false });
const DEFAULT_VOLUME = 80;
const VOLUME_STEP = 10;

const FLAG_COLORS: Partial<Record<FlagKind, { bg: string; fg: string }>> = {
  green: { bg: '#00b140', fg: '#000' },
  yellow: { bg: '#ffd400', fg: '#000' },
  caution: { bg: '#ffd400', fg: '#000' },
  debris: { bg: '#ffd400', fg: '#000' },
  red: { bg: '#e10600', fg: '#fff' },
  white: { bg: '#ffffff', fg: '#000' },
  checkered: { bg: '#ffffff', fg: '#000' },
};

const ANNOUNCER_COLORS = { lead: '#e10600', color: '#2f7bff' } as const;

function clock(seconds: number | null): string {
  if (seconds == null) return '—';
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = String(s % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${rest}` : `${m}:${rest}`;
}

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // kept for this visit only
  }
}

type FullscreenDocument = Document & { webkitFullscreenEnabled?: boolean; webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
type FullscreenElement = HTMLElement & { webkitRequestFullscreen?: () => void };

// A control's look without its background, and with the usual one
const controlClass =
  'flex h-[68px] items-center justify-center gap-3 rounded-xl px-6 text-[24px] font-semibold text-white outline-none ' +
  'focus:ring-[6px] focus:ring-[#ffd400] disabled:opacity-40';
const buttonClass = `${controlClass} bg-[#1b222d]`;

function StatusPill({ status, recorded, t }: { status: FeedStatus; recorded: boolean; t: ReturnType<typeof useLanguage>['t']['tv'] }) {
  const live = status === 'live' || status === 'fallback';
  // Recorded footage is on screen with no live video beside it, so nothing here says LIVE
  if (recorded && live) return <span className="rounded-lg bg-[#3a4350] px-4 py-1 text-[26px] font-bold tracking-wide text-[#e6ebf2]">{t.director.recorded}</span>;
  return (
    <span
      className={`rounded-lg px-4 py-1 text-[26px] font-bold tracking-wide ${live ? 'bg-[#e10600] text-white' : 'bg-[#3a4350] text-[#e6ebf2]'}`}
    >
      {status === 'live' ? t.live : status === 'fallback' ? t.fallback : status === 'connecting' ? t.connecting : t.reconnecting}
    </span>
  );
}

export default function TvBroadcast({
  userName,
  announcers,
  announcersMembersOnly,
  engine,
  edges,
  onEdges,
}: {
  userName: string;
  announcers: boolean;
  announcersMembersOnly: boolean;
  engine: EngineBedConfig;
  edges: number;
  onEdges: (edges: number) => void;
}) {
  const { t, fmt } = useLanguage();
  const [driver, setDriver] = useState<number | null>(null);
  const unpaired = useCallback(() => window.location.reload(), []);
  const { state: liveState, status } = useTvFeed(driver, unpaired);
  // Live video (docs/live-video.md): with the synchronized broadcast on, what's drawn from telemetry is shown on the
  // video's delayed timeline (useBroadcastTimeline); the commentary is asked for from the live picture, and its lines
  // wait for that timeline
  const liveVideo = liveState?.focus?.liveVideo ?? null;
  // The session's OBS stream: shown beside the map whenever there is one, live or not
  const obsStream = liveVideo?.stream ?? null;
  const obsLive = obsStream?.status === 'LIVE';
  const [metrics, setMetrics] = useState<PlayerMetrics | null>(null);
  const timeline = useBroadcastTimeline(liveState, liveVideo?.sync ?? null, metrics, obsLive);
  const state = timeline.state;
  const liveFocus = liveState?.focus ?? null;
  const focus = state?.focus ?? null;
  // The Director's latest word: an older message arriving late doesn't undo it
  const incoming = focus?.director ?? null;
  const [director, setDirector] = useState<DirectorSnapshot | null>(null);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- follows the feed
    setDirector((current) => (!incoming ? null : isNewerSnapshot(current, incoming) ? incoming : current));
  }, [incoming]);
  const [recorded, setRecorded] = useState(false);

  const [started, setStarted] = useState(false);
  const [audioError, setAudioError] = useState('');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [commentaryOn, setCommentaryOn] = useState(true);
  const [lead, setLead] = useState(true);
  const [color, setColor] = useState(true);
  const [volume, setVolume] = useState(DEFAULT_VOLUME);
  const [muted, setMuted] = useState(false);
  const [satellite, setSatellite] = useState(true);
  // The Circle view in place of the track map (off by default)
  const [circleMap, setCircleMap] = useState(false);
  const [virtualCircuit, setVirtualCircuit] = useState(true);
  const [videoSound, setVideoSound] = useState(true);
  const [panelOpen, setPanelOpen] = useState(false);
  const [fullScreenSupported, setFullScreenSupported] = useState(false);
  const [fullScreen, setFullScreen] = useState(false);
  const wakeLock = useRef<WakeLockSentinel | null>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const settingsButton = useRef<HTMLButtonElement>(null);
  const testButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect -- read once from browser storage after hydration */
    setCommentaryOn(readStored(KEYS.commentary) !== '0');
    setLead(readStored(KEYS.lead) !== '0');
    setColor(readStored(KEYS.color) !== '0');
    const savedVolume = Number(readStored(KEYS.volume) ?? NaN);
    if (Number.isFinite(savedVolume)) setVolume(Math.min(Math.max(Math.round(savedVolume), 0), 100));
    setMuted(readStored(KEYS.muted) === '1');
    setSatellite(readStored(KEYS.satellite) !== '0');
    setCircleMap(readStored(KEYS.circle) === '1');
    setVirtualCircuit(readStored(KEYS.virtualCircuit) !== '0');
    setVideoSound(readStored(KEYS.videoSound) !== '0');
    const doc = document as FullscreenDocument;
    setFullScreenSupported(!!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled));
    /* eslint-enable react-hooks/set-state-in-effect */
    const onFullScreen = () => setFullScreen(!!(doc.fullscreenElement || doc.webkitFullscreenElement));
    document.addEventListener('fullscreenchange', onFullScreen);
    document.addEventListener('webkitfullscreenchange', onFullScreen);
    return () => {
      document.removeEventListener('fullscreenchange', onFullScreen);
      document.removeEventListener('webkitfullscreenchange', onFullScreen);
    };
  }, []);

  // The engine bed follows the TV's own volume and mute, like the voices
  useEngineBed(engine, muted ? 0 : volume / 100);

  const { speaking, problem, paused, getCue } = useTvCommentary(
    liveState?.focus ?? null,
    { started, enabled: announcers && commentaryOn, lead, color, volume, muted, delayMs: timeline.appliedDelayMs },
    audioRef,
    director,
    state?.clockOffset ?? 0
  );

  const radar = useRadarCycle(!!focus?.wet && !focus.offline, recorded, state?.clockOffset ?? 0);

  // This TV's player and timeline figures, for the Admin page's diagnostics, every 10 s while there's a stream
  const reportRef = useRef({ metrics, timeline });
  useEffect(() => {
    reportRef.current = { metrics, timeline };
  });
  const streaming = !!liveVideo?.stream?.playback;
  useEffect(() => {
    if (!streaming) return;
    const timer = window.setInterval(() => {
      const { metrics: m, timeline: tl } = reportRef.current;
      const measured = m?.measuredLatencyMs ?? null;
      const estimated = m?.latencyS != null ? Math.round(m.latencyS * 1000) : null;
      fetch('/api/tv/live-video/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: m?.status ?? 'UNKNOWN',
          latencyMs: measured != null ? Math.round(measured) : estimated,
          latencyBasis: measured != null ? 'measured' : estimated != null ? 'estimated' : 'none',
          appliedDelayMs: tl.appliedDelayMs,
          delayBasis: tl.delay.basis,
          syncErrorMs: tl.syncErrorMs,
          bufferMs: m?.bufferS != null ? Math.round(m.bufferS * 1000) : null,
          timelineSpanMs: tl.spanMs,
          lateSamples: tl.stats.late,
          outOfOrder: tl.stats.outOfOrder,
          duplicates: tl.stats.duplicates,
          droppedFrames: m?.droppedFrames ?? null,
          stalls: m?.stalls ?? 0,
          commentaryWaitMs: tl.appliedDelayMs > 0 ? tl.appliedDelayMs : null,
          degraded: tl.delay.degraded || tl.filling,
        }),
      }).catch(() => undefined);
    }, 10_000);
    return () => window.clearInterval(timer);
  }, [streaming]);

  const keepAwake = useCallback(async () => {
    try {
      if (document.visibilityState === 'visible' && 'wakeLock' in navigator) {
        wakeLock.current = await navigator.wakeLock.request('screen');
      }
    } catch {
      // not allowed here: the TV's own screensaver settings apply
    }
  }, []);
  useEffect(() => {
    if (!started) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') keepAwake();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      wakeLock.current?.release().catch(() => undefined);
    };
  }, [started, keepAwake]);

  // Plays a WAV made here on the audio element; Start Broadcast's press is what lets the TV's browser play sound
  const playTone = (wav: Uint8Array): Promise<void> => {
    const audio = (audioRef.current ??= new Audio());
    const url = URL.createObjectURL(new Blob([wav as BlobPart], { type: 'audio/wav' }));
    audio.src = url;
    audio.volume = volume / 100;
    audio.muted = muted;
    return audio.play().finally(() => window.setTimeout(() => URL.revokeObjectURL(url), 2000));
  };

  const startBroadcast = () => {
    // In the press itself, like the audio element's first play
    engineBed.unlock();
    playTone(toneWav(440, 150, 0))
      .then(() => {
        setStarted(true);
        setAudioError('');
        keepAwake();
      })
      .catch(() => setAudioError(t.tv.audioBlocked));
  };

  const testSound = () => {
    if (speaking) return;
    playTone(toneWav(660, 450, 0.4)).catch(() => setAudioError(t.tv.audioBlocked));
  };

  const toggle = (key: string, value: boolean, set: (v: boolean) => void) => {
    set(value);
    store(key, value ? '1' : '0');
  };
  const changeVolume = (delta: number) => {
    const next = Math.min(Math.max(volume + delta, 0), 100);
    setVolume(next);
    store(KEYS.volume, String(next));
    if (muted && delta > 0) toggle(KEYS.muted, false, setMuted);
  };

  const toggleFullScreen = () => {
    const doc = document as FullscreenDocument;
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      (doc.exitFullscreen?.bind(doc) ?? doc.webkitExitFullscreen?.bind(doc))?.();
      return;
    }
    const root = document.documentElement as FullscreenElement;
    if (root.requestFullscreen) root.requestFullscreen().catch(() => undefined);
    else root.webkitRequestFullscreen?.();
  };

  const nextDriver = () => {
    const list = state?.drivers ?? [];
    if (list.length < 2 || !focus) return;
    const at = list.findIndex((d) => d.id === focus.driverId);
    setDriver(list[(at + 1) % list.length].id);
  };

  // Settings opens as a history entry, so the remote's Back (which the browser may handle itself) closes it
  const openPanel = () => {
    window.history.pushState({ tvPanel: true }, '');
    setPanelOpen(true);
  };
  const closePanel = () => {
    if (panelOpen) window.history.back();
  };
  useEffect(() => {
    const onPop = () => setPanelOpen(false);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // The panel's first control when it opens, Settings again when it closes, and Test sound (in Start Broadcast's
  // place) once started
  const wasOpen = useRef(false);
  useEffect(() => {
    if (panelOpen) panelRef.current?.querySelector<HTMLElement>('[data-tv-focus]')?.focus();
    else if (wasOpen.current) settingsButton.current?.focus();
    wasOpen.current = panelOpen;
  }, [panelOpen]);
  useEffect(() => {
    if (started) testButton.current?.focus();
  }, [started]);

  useTvRemote(panelOpen ? panelRef : mainRef, {
    onBack: () => {
      if (!panelOpen) return false;
      window.history.back();
      return true;
    },
    onPlayPause: () => (started ? toggle(KEYS.muted, !muted, setMuted) : startBroadcast()),
  });

  const unpair = async () => {
    await fetch('/api/tv/session', { method: 'DELETE' }).catch(() => undefined);
    window.location.replace('/tv');
  };

  const session = focus ? [focus.sessionType, focus.sessionName && focus.sessionName !== focus.sessionType ? focus.sessionName : null].filter(Boolean).join(' · ') : '';
  const flagColors = focus?.flag ? FLAG_COLORS[focus.flag] : undefined;
  const commentaryLine = !announcers
    ? announcersMembersOnly
      ? t.tv.announcersMembersOnly
      : t.tv.aiDisabled
    : !commentaryOn || (!lead && !color)
      ? t.tv.commentaryOff
      : problem || (paused ? t.tv.commentaryPaused : started ? t.tv.commentaryWaiting : t.tv.startHint);

  return (
    <div className="relative h-full">
      <div ref={mainRef} className="flex h-full flex-col gap-5" aria-hidden={panelOpen}>
        {/* Session header */}
        <div className="flex h-[132px] shrink-0 gap-5">
        <header className="flex min-w-0 flex-1 items-center gap-5 rounded-2xl bg-[#10141b] px-6">
          {/* the track (two lines when its name is long), and under it the feed, the flag and the session */}
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 font-display text-[34px] font-bold leading-[1.05]">{focus?.track ?? t.tv.title}</p>
            <div className="mt-1.5 flex min-w-0 items-center gap-3">
              <StatusPill status={status} recorded={recorded && !obsLive} t={t.tv} />
              {focus?.flag && flagColors && (
                <span className="shrink-0 rounded-lg px-3 py-0.5 text-[22px] font-bold uppercase" style={{ backgroundColor: flagColors.bg, color: flagColors.fg }}>
                  {fmt(t.tv.eventFlag, { flag: t.tv.flags[focus.flag] })}
                </span>
              )}
              {session && <p className="min-w-0 truncate text-[22px] uppercase tracking-wide text-[#a7b0bd]">{session}</p>}
            </div>
          </div>
          {/* the lap, and the time left under it */}
          {focus && (
            <div className="shrink-0 space-y-1 border-l border-white/10 pl-5 text-right">
              <p className="flex items-baseline justify-end gap-3">
                <span className="text-[17px] uppercase tracking-wide text-[#8b95a3]">{t.tv.lap}</span>
                <span className="font-display text-[40px] font-bold leading-none tabular-nums">
                  {focus.lap == null ? '—' : focus.lapsTotal ? fmt(t.tv.lapOf, { n: focus.lap, total: focus.lapsTotal }) : focus.lap}
                </span>
              </p>
              {focus.timeRemain != null && (
                <p className="flex items-baseline justify-end gap-3">
                  <span className="text-[17px] uppercase tracking-wide text-[#8b95a3]">{t.tv.timeRemaining}</span>
                  <span className="font-display text-[40px] font-bold leading-none tabular-nums">{clock(focus.timeRemain)}</span>
                </p>
              )}
            </div>
          )}
        </header>
        {focus && <WeatherCenter weather={focus.weather} outlook={focus.outlook} outlookMinutes={focus.outlookMinutes} />}
        </div>

        {/* On the left the leaderboard, with the commentary and race events under it; on the right the followed driver,
            the OBS live video beside the track map, and their inputs */}
        <div className="flex min-h-0 flex-1 gap-5">
          <div className="flex w-[740px] shrink-0 flex-col gap-5">
            <section className="shrink-0 overflow-hidden rounded-2xl bg-[#0a0d12] py-2">
              {!state ? (
                <p className="p-8 text-[32px] text-[#a7b0bd]">{t.tv.connecting}</p>
              ) : !focus ? (
                <div className="p-10">
                  <p className="font-display text-[48px] font-bold">{t.tv.nobodyLive}</p>
                  <p className="mt-4 text-[28px] leading-snug text-[#a7b0bd]">{t.tv.nobodyLiveHint}</p>
                </div>
              ) : focus.rows ? (
                <TvLeaderboard rows={focus.rows} multiClass={focus.multiClass} isRace={focus.isRace} />
              ) : (
                <p className="p-8 text-[28px] text-[#a7b0bd]">{t.tv.noField}</p>
              )}
            </section>

            <div className="flex min-h-0 flex-1 gap-5">
              {/* The announcer speaking, as a lower third */}
              <div
                className="w-[400px] shrink-0 overflow-hidden rounded-2xl border-l-[10px] bg-[#10141b] px-4 py-3"
                style={{ borderColor: speaking ? ANNOUNCER_COLORS[speaking.speaker] : '#2a313c' }}
                aria-live="polite"
              >
                {speaking ? (
                  <>
                    <p className="flex items-center gap-2 text-[18px] font-bold uppercase tracking-wide" style={{ color: ANNOUNCER_COLORS[speaking.speaker] }}>
                      <Mic size={22} aria-hidden />
                      {speaking.speaker === 'lead' ? t.tv.leadAnnouncer : t.tv.colorAnnouncer}
                      {muted && <span className="text-[#8b95a3]">· {t.tv.muted}</span>}
                    </p>
                    <p className="mt-1 line-clamp-3 text-[22px] leading-snug">{speaking.text}</p>
                  </>
                ) : (
                  <>
                    <p className="text-[18px] font-bold uppercase tracking-wide text-[#8b95a3]">{t.tv.commentary}</p>
                    <p className="mt-1 line-clamp-3 text-[20px] leading-snug text-[#c9d1dc]">{audioError || commentaryLine}</p>
                  </>
                )}
              </div>

              <div className="min-w-0 flex-1 overflow-hidden rounded-2xl bg-[#10141b] px-4 py-3">
                <p className="mb-2 text-[18px] font-bold uppercase tracking-wide text-[#8b95a3]">{t.tv.events}</p>
                {focus && state && <TvEventFeed events={focus.events} driver={focus.driver} now={state.at} />}
              </div>
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col gap-5">
            {/* The followed driver */}
            <div className="flex h-[96px] shrink-0 items-center gap-5 rounded-2xl bg-[#10141b] px-5">
              {focus ? (
                <>
                  <span className="size-5 shrink-0 rounded-full border-2 border-white" style={{ backgroundColor: focus.color }} aria-hidden />
                  {/* the name and car, and under them the tires and fuel */}
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-baseline gap-3">
                      <p className="min-w-0 shrink truncate font-display text-[34px] font-bold leading-none">{focus.driver}</p>
                      <p className="min-w-0 flex-1 truncate text-[18px] text-[#a7b0bd]">{focus.car}</p>
                      {!focus.offline && (focus.onPitRoad || !focus.onTrack) && (
                        <span className="shrink-0 self-center rounded bg-[#ffd400] px-2.5 py-0.5 text-[17px] font-bold text-black">
                          {focus.onPitRoad ? t.tv.pitRoad : t.tv.inGarage}
                        </span>
                      )}
                    </div>
                    {!focus.offline && (
                      <div className="mt-1.5">
                        <DriverCarStatus tire={focus.tire} fuel={focus.fuel} damage={focus.damage ?? null} lapsNeeded={focus.lapsRemain} variant="tv" />
                      </div>
                    )}
                  </div>
                  {focus.offline ? (
                    <p className="text-[22px] text-[#ffd400]">{fmt(t.tv.driverOffline, { name: focus.driver })}</p>
                  ) : (
                    <>
                      <div className="grid shrink-0 grid-cols-2 gap-x-5 gap-y-1">
                      {[
                        [t.tv.position, focus.position == null ? '—' : focus.carsInSession ? fmt(t.tv.positionOf, { n: focus.position, total: focus.carsInSession }) : `P${focus.position}`],
                        [t.tv.lastLap, formatLapTime(focus.lastLapTime)],
                        [t.tv.bestLap, formatLapTime(focus.bestLapTime)],
                        [t.tv.incidents, focus.incidents == null ? '—' : fmt(t.tv.incidentsValue, { n: focus.incidents })],
                      ].map(([label, value]) => (
                        <div key={label} className="flex items-baseline justify-end gap-2 text-right">
                          <p className="text-[13px] uppercase tracking-wide text-[#8b95a3]">{label}</p>
                          <p className="text-[22px] font-bold leading-tight tabular-nums">{value}</p>
                        </div>
                      ))}
                      </div>
                    </>
                  )}
                </>
              ) : (
                <p className="text-[24px] text-[#a7b0bd]">{fmt(t.tv.pairedTo, { name: userName })}</p>
              )}
            </div>

            {/* The OBS live video, always on while the session has a stream, and the track map beside it. The Broadcast
                Director's recorded clips take the map's panel only */}
            <div className="flex min-h-0 flex-1 gap-5">
              {focus && state && liveVideo && obsStream && (
                <div className="min-w-0 flex-[5] overflow-hidden rounded-2xl bg-[#0a0d12] p-2" data-testid="tv-obs-panel">
                  <TvObsPanel
                    stream={obsStream}
                    liveVideo={liveVideo}
                    clockOffset={state.clockOffset}
                    volume={volume}
                    muted={muted}
                    started={started}
                    quiet={!!speaking || recorded}
                    videoSound={videoSound}
                    onMetrics={setMetrics}
                  />
                </div>
              )}
              <div className="relative min-w-0 flex-[3] overflow-hidden rounded-2xl bg-[#0a0d12] p-2" data-testid="tv-map-panel">
                {focus && state && (
                  <BroadcastVideoSwitcher
                    director={director}
                    clockOffset={state.clockOffset}
                    volume={volume}
                    muted={muted}
                    duck={!!speaking}
                    onRecordedChange={setRecorded}
                  >
                    {(() => {
                      const map = (
                        <TvMap
                          trackKey={focus.trackKey}
                          approximateFrom={focus.approximateOutlineFrom}
                          cars={focus.mapCars}
                          receivedAt={state.receivedAt}
                          satellite={satellite}
                          circle={circleMap}
                        />
                      );
                      // The Circle view is a choice of its own; otherwise the 3D circuit where there is one
                      return virtualCircuit && !circleMap ? (
                        <TvVirtualCircuit trackKey={focus.trackKey} cars={focus.mapCars} receivedAt={state.receivedAt} weather={focus.weather} getCue={getCue} fallback={map} />
                      ) : (
                        map
                      );
                    })()}
                  </BroadcastVideoSwitcher>
                )}
                {focus?.wet && <WeatherRadar weather={focus.weather} wetTires={focus.tire?.kind === 'wet' || focus.tire?.kind === 'intermediate'} visible={radar} size="tv" />}
              </div>
            </div>

            {/* The followed driver's inputs, in a strip under the video and the map */}
            <div className="h-[212px] shrink-0 rounded-2xl bg-[#10141b] px-5 py-4">
              {focus && state && !focus.offline ? (
                <TvInputs
                  driverId={focus.driverId}
                  color={focus.color}
                  // The live picture's inputs, played back as far behind as the synchronized map
                  inputs={liveFocus?.driverId === focus.driverId ? liveFocus.inputs : focus.inputs}
                  inputsAgeMs={liveFocus?.driverId === focus.driverId ? liveFocus.inputsAgeMs : focus.inputsAgeMs}
                  receivedAt={liveFocus?.driverId === focus.driverId && liveState ? liveState.receivedAt : state.receivedAt}
                  syncDelayMs={liveFocus?.driverId === focus.driverId ? timeline.appliedDelayMs : 0}
                />
              ) : (
                <p className="text-[22px] leading-snug text-[#a7b0bd]">{t.liveRacing.inputsWaiting}</p>
              )}
            </div>
          </div>
        </div>

        {/* Controls */}
        <nav className="flex h-[76px] shrink-0 items-center gap-3">
          {!started ? (
            <button type="button" data-tv-focus autoFocus onClick={startBroadcast} className={`${controlClass} w-[440px] bg-[#e10600] text-[30px]`}>
              <Play size={34} aria-hidden />
              {t.tv.startBroadcast}
            </button>
          ) : (
            <button ref={testButton} type="button" data-tv-focus onClick={testSound} className={buttonClass}>
              <Volume2 size={28} aria-hidden />
              {t.tv.testSound}
            </button>
          )}
          {announcers && (
            <>
              <button type="button" data-tv-focus onClick={() => toggle(KEYS.commentary, !commentaryOn, setCommentaryOn)} className={buttonClass} aria-pressed={commentaryOn}>
                {t.tv.commentary}: {commentaryOn ? t.tv.on : t.tv.off}
              </button>
              <button type="button" data-tv-focus onClick={() => toggle(KEYS.lead, !lead, setLead)} className={buttonClass} aria-pressed={lead}>
                <span className="h-4 w-4 rounded-full" style={{ backgroundColor: lead ? ANNOUNCER_COLORS.lead : '#3a4350' }} aria-hidden />
                {t.tv.lead}
              </button>
              <button type="button" data-tv-focus onClick={() => toggle(KEYS.color, !color, setColor)} className={buttonClass} aria-pressed={color}>
                <span className="h-4 w-4 rounded-full" style={{ backgroundColor: color ? ANNOUNCER_COLORS.color : '#3a4350' }} aria-hidden />
                {t.tv.color}
              </button>
            </>
          )}
          <button type="button" data-tv-focus onClick={() => changeVolume(-VOLUME_STEP)} className={buttonClass} aria-label={t.tv.volumeDown}>
            <Minus size={30} aria-hidden />
          </button>
          <span className="w-[170px] text-center text-[24px] tabular-nums text-[#c9d1dc]">{fmt(t.tv.volume, { n: volume })}</span>
          <button type="button" data-tv-focus onClick={() => changeVolume(VOLUME_STEP)} className={buttonClass} aria-label={t.tv.volumeUp}>
            <Plus size={30} aria-hidden />
          </button>
          <button type="button" data-tv-focus onClick={() => toggle(KEYS.muted, !muted, setMuted)} className={buttonClass} aria-pressed={muted}>
            {muted ? <VolumeX size={28} aria-hidden /> : <Volume2 size={28} aria-hidden />}
            {muted ? t.tv.unmute : t.tv.mute}
          </button>
          <MapViewSwitch
            tv
            circle={circleMap}
            onChange={(on) => toggle(KEYS.circle, on, setCircleMap)}
            label={t.liveRacing.mapView}
            trackMapLabel={t.liveRacing.trackMapView}
            circleLabel={t.liveRacing.circleView}
          />
          <div className="flex-1" />
          {(state?.drivers.length ?? 0) > 1 && (
            <button type="button" data-tv-focus onClick={nextDriver} className={buttonClass}>
              <SkipForward size={28} aria-hidden />
              {t.tv.nextDriver}
            </button>
          )}
          {fullScreenSupported && (
            <button type="button" data-tv-focus onClick={toggleFullScreen} className={buttonClass} aria-label={fullScreen ? t.tv.exitFullScreen : t.tv.fullScreen}>
              {fullScreen ? <Minimize size={28} aria-hidden /> : <Maximize size={28} aria-hidden />}
            </button>
          )}
          <button ref={settingsButton} type="button" data-tv-focus onClick={openPanel} className={buttonClass} aria-label={t.tv.settings}>
            <Settings size={28} aria-hidden />
          </button>
        </nav>
      </div>

      {panelOpen && (
        <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/80">
          <div ref={panelRef} role="dialog" aria-label={t.tv.settings} className="max-h-[1000px] w-[880px] overflow-y-auto rounded-2xl bg-[#10141b] p-10">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-[44px] font-bold">{t.tv.settings}</h2>
              <button type="button" data-tv-focus onClick={closePanel} className={buttonClass} aria-label={t.tv.close}>
                <X size={30} aria-hidden />
              </button>
            </div>
            <p className="mt-2 text-[24px] text-[#a7b0bd]">{fmt(t.tv.pairedTo, { name: userName })}</p>
            <p className="mt-8 text-[22px] uppercase tracking-wide text-[#8b95a3]">{t.tv.satellite}</p>
            <div className="mt-3 flex gap-3">
              {[true, false].map((on) => (
                <button
                  key={String(on)}
                  type="button"
                  data-tv-focus
                  onClick={() => toggle(KEYS.satellite, on, setSatellite)}
                  aria-pressed={satellite === on}
                  className={`${controlClass} ${satellite === on ? 'bg-[#e10600]' : 'bg-[#1b222d]'}`}
                >
                  {on ? t.tv.satelliteOn : t.tv.satelliteOff}
                </button>
              ))}
            </div>
            <p className="mt-8 text-[22px] uppercase tracking-wide text-[#8b95a3]">{t.tv.virtualCircuit}</p>
            <div className="mt-3 flex gap-3">
              {[true, false].map((on) => (
                <button
                  key={String(on)}
                  type="button"
                  data-tv-focus
                  onClick={() => toggle(KEYS.virtualCircuit, on, setVirtualCircuit)}
                  aria-pressed={virtualCircuit === on}
                  className={`${controlClass} ${virtualCircuit === on ? 'bg-[#e10600]' : 'bg-[#1b222d]'}`}
                >
                  {on ? t.tv.on : t.tv.off}
                </button>
              ))}
            </div>
            <p className="mt-2 text-[20px] text-[#8b95a3]">{t.tv.virtualCircuitNote}</p>
            <p className="mt-8 text-[22px] uppercase tracking-wide text-[#8b95a3]">{t.tv.screenEdges}</p>
            <div className="mt-3 flex gap-3">
              {t.tv.screenEdgeValues.map((label, i) => (
                <button
                  key={label}
                  type="button"
                  data-tv-focus
                  onClick={() => onEdges(i)}
                  aria-pressed={edges === i}
                  className={`${controlClass} ${edges === i ? 'bg-[#e10600]' : 'bg-[#1b222d]'}`}
                >
                  {label}
                </button>
              ))}
            </div>
            {liveVideo && (
              <>
                <p className="mt-8 text-[22px] uppercase tracking-wide text-[#8b95a3]">{t.liveVideo.tv.videoVolume}</p>
                <div className="mt-3 flex gap-3">
                  {[true, false].map((on) => (
                    <button
                      key={String(on)}
                      type="button"
                      data-tv-focus
                      onClick={() => toggle(KEYS.videoSound, on, setVideoSound)}
                      aria-pressed={videoSound === on}
                      className={`${controlClass} ${videoSound === on ? 'bg-[#e10600]' : 'bg-[#1b222d]'}`}
                    >
                      {on ? t.tv.on : t.tv.off}
                    </button>
                  ))}
                </div>
                <TvLiveVideoDiagnostics liveVideo={liveVideo} mapPanel={recorded ? 'VIDEO_CLIP' : 'TRACK_MAP'} metrics={metrics} timeline={timeline} />
              </>
            )}
            <div className="mt-10 flex items-center justify-between">
              <button type="button" data-tv-focus onClick={unpair} className={`${controlClass} bg-[#3a1215]`}>
                {t.tv.unpair}
              </button>
              <p className="text-[22px] text-[#8b95a3]">{t.tv.backCloses}</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
