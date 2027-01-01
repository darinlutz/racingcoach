'use client';

import { driverMapLabel } from '@/lib/driverMapLabel';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DriverCarStatus from '@/components/DriverCarStatus';
import PitLimiterIndicator from '@/components/PitLimiterIndicator';
import TelemetryAdjustmentBadge from '@/components/TelemetryAdjustmentBadge';
import { pitLimiterView } from '@/lib/lighting/pitLimiterView';
import { adjustmentView } from '@/lib/telemetryAdjustment';
import { useLanguage } from '@/components/LanguageProvider';
import LiveDriverMessage from '@/components/LiveDriverMessage';
import LiveDriverRadio from '@/components/LiveDriverRadio';
import LiveInputs, { inputsDelay, INPUT_TRACE_MS, type TimedSample } from '@/components/LiveInputs';
import LiveLeaderboard, { type LeaderboardDriver, runningOrder } from '@/components/LiveLeaderboard';
import LiveSessionBanner from '@/components/LiveSessionBanner';
import LiveSessionStatus from '@/components/LiveSessionStatus';
import LiveTrackMap, { type MapCar } from '@/components/LiveTrackMap';
import type { LiveCameraCue, LiveTrackCars } from '@/components/virtualCircuit/liveCarsStore';
import { parseCameraCue, type CameraCue } from '@/lib/broadcastCues';
import dynamic from 'next/dynamic';
import LiveOBSPlayer, { type PlayerMetrics } from '@/components/LiveOBSPlayer';
import PtzCameraButtons from '@/components/PtzCameraButtons';
import { useDelayedDrivers, useLiveRacingVideo } from '@/components/useLiveRacingVideo';
import { effectiveDelay } from '@/lib/liveVideo/broadcastTimeline';
import { useUnits } from '@/components/UnitsProvider';
import { useEngineBed } from '@/components/useEngineBed';
import { useRadarCycle } from '@/components/useRadarCycle';
import WeatherRadar from '@/components/WeatherRadar';
import { damageStatus, fittedTire, fuelStatus, isWetSession } from '@/lib/liveCarStatus';
import { audioComms, AUDIO_PRIORITY } from '@/lib/audioComms';
import { engineBed, linkSpeech } from '@/lib/engineBed';
import { ELEVENLABS_PROVIDER, SPEECH_PROVIDER_HEADER, type EngineBedConfig } from '@/lib/engineBedConfig';
import type { InputSample, LiveDriver, LiveField } from '@/lib/liveRacing';
import { formatLapTime as lapTime } from '@/lib/liveRacingFormat';
import { liveLimitPauseMs, reportRateLimit } from '@/lib/rateLimitClient';
import { useMapSettings } from '@/lib/satelliteImagery';
import { CommentaryQueue } from '@/lib/tvAudio';
import type { TrackOutline } from '@/lib/trackOutlines';
import { sessionCarColors, WATCHED_COLORS, watchedDriverColors } from '@/lib/driverColors';
import { METERS_PER_FOOT, SPEED_UNIT, speedFromMetersPerSecond } from '@/lib/units';

// The Live Racing page's tracks: each track someone the user may watch is driving, headed by each session's flag,
// session and weather (LiveSessionBanner), then in three columns (while it's raining or a watched driver there is on
// wet tires, the map switches to the weather radar, WeatherRadar, for 10 seconds of every minute). On the left the
// session's lap and time remaining over a leaderboard of every car in it (from collectors that send the field); in
// the middle the map, with a dot per car (or, with the Track map / Circle switch under it, MapViewSwitch, the lap as a
// circle, LiveTrackMap's circle, kept in the browser), and under it each watched driver's lap details; on the right one driver's
// (the user, until they pick another in the list) Driver Inputs and incidents, the Lead and Color Announcer checkboxes (the Race
// Announcers commentate on what happens in that driver's session, POST /api/live/announcer, in the voices picked on
// the Account page; shown while the Admin page's Enable AI Features is on, announcers; both on until turned off, and
// about the user's own driving never over their In-Car AI Coach, see coachQuiet) and Message Driver, which
// their In-Car AI Coach says in their car (POST /api/live/message), and Driver Radio: what that driver said over the
// radio, as text, each new message played in the site's Driver Radio voice (GET /api/live/radio-speech) while Play
// driver radio is on (on until turned off; for the user's own, never over their In-Car AI Coach). Narrower than xl, the columns stack: map, inputs, leaderboard. Asks GET /api/live every second while the page is showing (less often with nobody live, after a failed request or once signed out, see IDLE_POLL_MS), and each
// track's map from GET /api/live/outline (again every minute while it's missing or approximate, as an exact one
// appears once a lap with track positions uploads).

const POLL_MS = 1000;
// Asked less often while there's nothing to move: nobody online (a driver who starts shows within this long), after a
// failed request, and once the sign-in has ended (the session lasts a week; a page left open would otherwise ask every
// second for good). The page picks up again by itself at the next answer.
const IDLE_POLL_MS = 3000;
const ERROR_POLL_MS = 5000;
const SIGNED_OUT_POLL_MS = 30_000;
const ANNOUNCER_KEYS = { lead: 'liveRacing.leadAnnouncer', color: 'liveRacing.colorAnnouncer', reporter: 'liveRacing.reporter' } as const;
const RADIO_KEY = 'liveRacing.playRadio';
// The satellite imagery's opacity under the maps (0-100), kept in the browser
const IMAGERY_KEY = 'liveRacing.satelliteOpacity';
const DEFAULT_IMAGERY_OPACITY = 60;
// The map's view, 3D, Track map or Circle, kept in the browser (3D by default)
const MAP_VIEW_KEY = 'liveRacing.mapView';
type MapView = 'track' | 'circle' | '3d';
const MAP_VIEWS: MapView[] = ['3d', 'track', 'circle'];
// The 3D map is the track's 3D Virtual Circuit (three.js), downloaded only when picked
const LiveVirtualCircuit = dynamic(() => import('@/components/virtualCircuit/LiveVirtualCircuit'), { ssr: false });
// The live video's view (Track map by default) and Sync map to video, kept in the browser
const VIDEO_VIEW_KEY = 'liveRacing.trackView';
const VIDEO_SYNC_KEY = 'liveRacing.syncMapToVideo';
type VideoView = 'map' | 'video' | 'split';
type Announcer = keyof typeof ANNOUNCER_KEYS;
// A new clock offset this close to the last is noise (network timing), and the samples keep the old one
const OFFSET_TOLERANCE_MS = 400;
const OUTLINE_RETRY_MS = 60_000;
// The user's own dot, then the others' in turn; every other car its own color (src/lib/driverColors.ts)
const COLORS = WATCHED_COLORS;

type LiveTrack = {
  name: string | null;
  lengthFeet: number | null;
  outline: TrackOutline | null;
  areas: { name: string; start: number; end: number }[];
  approximate: boolean;
};

// A driver as received, with when (performance.now()) their collector's update was sampled
type Received = LiveDriver & { sampledAt: number };

const groupKey = (d: LiveDriver) => (d.trackKey ? d.trackKey.toLowerCase() : `name:${d.track}`);

// A session's field, from the watched driver in it whose update is newest
type SessionField = { key: string; field: LiveField; from: Received; isRace: boolean };

// The sessions the group's drivers are in: one field per subsession (offline sessions, 0, are each driver's own)
function sessionFields(group: Received[]): SessionField[] {
  const bySession = new Map<string, Received>();
  for (const d of group) {
    if (!d.field || d.offline) continue;
    const key = d.field.subSessionId > 0 ? `s:${d.field.subSessionId}` : `u:${d.userId}`;
    const current = bySession.get(key);
    if (!current || d.ageMs < current.ageMs) bySession.set(key, d);
  }
  return [...bySession.entries()].map(([key, from]) => ({
    key,
    field: from.field!,
    from,
    isRace: from.sessionType?.toLowerCase() === 'race',
  }));
}

// Plays a base64 WAV (a Race Announcer's line) at volume (0-1), resolving when it ends or can't play. An ElevenLabs line
// (engine: whether another is coming) plays over the engine bed
function playWav(base64: string, volume = 1, engine?: { continuing: () => boolean }): Promise<void> {
  return new Promise((resolve) => {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
    const audio = new Audio(url);
    // Ducked, or muted, while Live Radio's engineer or the driver's own transmission is on air (src/lib/audioComms.ts)
    const unfollow = audioComms.follow(audio, AUDIO_PRIORITY.leadAnnouncer, Math.min(Math.max(volume, 0), 1));
    const unlink = engine ? linkSpeech(engineBed, audio, engine.continuing) : null;
    const done = () => {
      unfollow();
      unlink?.();
      URL.revokeObjectURL(url);
      resolve();
    };
    audio.onended = done;
    audio.onerror = done;
    audio.play().catch(done);
  });
}

// The radio beeps around a driver's own Driver Radio message: before their voice, and after it
const RADIO_START_BEEPS_URL = '/assets/sounds/startBeeps.wav';
const RADIO_END_BEEPS_URL = '/assets/sounds/endBeeps.wav';

// Plays an audio element already loading, resolving when it ends or can't play
function playAudio(audio: HTMLAudioElement): Promise<void> {
  return new Promise((resolve) => {
    audio.onended = () => resolve();
    audio.onerror = () => resolve();
    audio.play().catch(() => resolve());
  });
}

// An audio element for src, loading at once so it can start the moment it's played
function preloaded(src: string): HTMLAudioElement {
  const audio = new Audio(src);
  audio.preload = 'auto';
  audio.load();
  return audio;
}

// Plays an MP3 (a Driver Radio message), resolving when it ends or can't play. ElevenLabs speech plays over the engine
// bed (engine: whether more is coming). With beeps, the start beeps play first, the voice straight after them (loaded
// while they play), then the end beeps; the engine bed only under the voice
function playMp3(blob: Blob, engine?: { continuing: () => boolean }, beeps = false): Promise<void> {
  const url = URL.createObjectURL(blob);
  const voice = preloaded(url);
  const endBeeps = beeps ? preloaded(RADIO_END_BEEPS_URL) : null;
  return (async () => {
    try {
      if (beeps) await playAudio(preloaded(RADIO_START_BEEPS_URL));
      const unlink = engine ? linkSpeech(engineBed, voice, engine.continuing) : null;
      try {
        await playAudio(voice);
      } finally {
        unlink?.();
      }
      if (endBeeps) await playAudio(endBeeps);
    } finally {
      URL.revokeObjectURL(url);
    }
  })();
}

// How long audio at src plays, in ms, read from the browser before it's played (fallback when it can't tell)
function audioDurationMs(src: string, fallback: number): Promise<number> {
  return new Promise((resolve) => {
    const audio = new Audio();
    audio.onloadedmetadata = () => resolve(Number.isFinite(audio.duration) ? Math.round(audio.duration * 1000) : fallback);
    audio.onerror = () => resolve(fallback);
    audio.preload = 'metadata';
    audio.src = src;
  });
}

// How long an MP3 plays, in ms, read from the browser before it's played
async function mp3DurationMs(blob: Blob): Promise<number> {
  const url = URL.createObjectURL(blob);
  try {
    return await audioDurationMs(url, 8000);
  } finally {
    URL.revokeObjectURL(url);
  }
}

// How long the radio beeps around a driver's message play together, in ms
async function radioBeepsMs(): Promise<number> {
  const [start, end] = await Promise.all([
    audioDurationMs(RADIO_START_BEEPS_URL, 1500),
    audioDurationMs(RADIO_END_BEEPS_URL, 1500),
  ]);
  return start + end;
}

// How long a base64 WAV plays, in ms, from its header's byte rate (a guess when it has no header)
function wavDurationMs(base64: string): number {
  const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  if (bytes.length <= 44) return 0;
  const byteRate = new DataView(bytes.buffer).getUint32(28, true);
  return byteRate > 0 ? Math.round(((bytes.length - 44) / byteRate) * 1000) : 8000;
}

const delay = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

// Before an announcer line about the user's own driving: how long the collector has to hear of it (its next live
// update, within half a second in the car) before it plays, and a little extra on the hold after it ends
const HOLD_LEAD_MS = 700;
const HOLD_MARGIN_MS = 300;
// How long a line waits for the In-Car AI Coach to finish before it's dropped, the moment having passed
const COACH_WAIT_MS = 15_000;

// Resolves true once the user's In-Car AI Coach isn't speaking (as their collector last said), false after COACH_WAIT_MS
async function coachQuiet(me: { current: Received | null }): Promise<boolean> {
  const until = Date.now() + COACH_WAIT_MS;
  while (me.current?.coachSpeaking && !me.current.offline) {
    if (Date.now() > until) return false;
    await delay(200);
  }
  return true;
}

// The car index of each watched driver in this session
function driversInSession(group: Received[], session: SessionField): Map<number, Received> {
  const cars = new Map<number, Received>();
  for (const d of group) {
    if (d.field?.myCarIdx == null) continue;
    const same = session.field.subSessionId > 0 ? d.field.subSessionId === session.field.subSessionId : d === session.from;
    if (same) cars.set(d.field.myCarIdx, d);
  }
  return cars;
}

// announcersMembersOnly: AI features are on but the user isn't a Silver or Gold member (canUseVoiceAi), so they're told
// why in place of the announcer checkboxes, and Hold to Talk is hidden
export default function LiveRacing({
  announcers: showAnnouncers,
  reporter: reporterName = null,
  announcersMembersOnly = false,
  engine,
  ptzCamera = false,
  onLiveTracks,
  onCameraCue,
}: {
  announcers: boolean;
  // The Trackside & Pit Lane Reporter's name when the Admin's rollout gives it to this user, else null (no checkbox)
  reporter?: string | null;
  announcersMembersOnly?: boolean;
  engine: EngineBedConfig;
  // Admins: the PTZ camera's Sim / Driver / Wheel / Auto buttons over the OBS video (docs/lighting/PTZ_CAMERA.md)
  ptzCamera?: boolean;
  // Each track's cars as drawn on its map, after every update, for the 3D Virtual Circuit tab (liveCarsStore.ts)
  onLiveTracks?: (tracks: LiveTrackCars[]) => void;
  // Each commentary line's camera cue as it starts playing (null when a line has none), for the 3D Virtual Circuit
  onCameraCue?: (cue: LiveCameraCue | null) => void;
}) {
  const { t, fmt } = useLanguage();
  const units = useUnits();
  useEngineBed(engine);
  const [drivers, setDrivers] = useState<Received[] | null>(null);
  // The driver whose inputs are shown (null: the user, else the first listed), and their recent inputs
  const [picked, setPicked] = useState<number | null>(null);
  const focusRef = useRef<number | null>(null);
  const [commentaryDriver, setCommentaryDriver] = useState<number | null>(null);
  const [samples, setSamples] = useState<TimedSample[]>([]);
  // Page clock (ms) minus the collector's SessionTime (ms), for the focused driver's samples
  const offset = useRef<{ driver: number; ms: number } | null>(null);
  // The focused driver's inputs received so far (by SessionTime), and the map's synchronization delay, which they're
  // played back behind too
  const rawInputs = useRef<{ driver: number; samples: InputSample[] } | null>(null);
  const inputDelayRef = useRef(0);
  // The Race Announcers turned on, and the focused driver's newest race event already commentated (or there when the
  // page started watching them); one request at a time, its lines queued (CommentaryQueue: one at a time, a more
  // important commentary replacing less important lines still waiting, lines past their moment dropped) and played
  // while the next is asked for
  const [announcers, setAnnouncers] = useState<Record<Announcer, boolean>>({ lead: true, color: true, reporter: true });
  const [announcerError, setAnnouncerError] = useState('');
  const commentated = useRef<{ driver: number; seq: number } | null>(null);
  const commentating = useRef(false);
  // Until when the announcers and radio playback stop asking, after the live broadcast limit refused them
  const announcersPausedUntil = useRef(0);
  const radioPausedUntil = useRef(0);
  const commentary = useRef(new CommentaryQueue());
  const commentaryPlaying = useRef(false);
  const cueRef = useRef(onCameraCue);
  // The camera cue of the commentary line playing now, for the 3D map's director
  const currentCue = useRef<LiveCameraCue | null>(null);
  const getCue = useCallback(() => currentCue.current, []);
  // Tracks the 3D map has no circuit for (LiveVirtualCircuit's onMissing), which show the track map instead
  const [noCircuit, setNoCircuit] = useState<ReadonlySet<string>>(() => new Set());
  const markNoCircuit = useCallback((key: string) => setNoCircuit((known) => (known.has(key) ? known : new Set(known).add(key))), []);
  useEffect(() => {
    cueRef.current = onCameraCue;
  }, [onCameraCue]);
  // The user's own live state as last polled, for whether their In-Car AI Coach is speaking
  const meRef = useRef<Received | null>(null);
  // Driver Radio: played while on, the focused driver's newest radio message already played (or there when the page
  // started watching them), one at a time
  const [playRadio, setPlayRadio] = useState(true);
  const [imageryOpacity, setImageryOpacity] = useState(DEFAULT_IMAGERY_OPACITY);
  const [mapView, setMapView] = useState<MapView>('3d');
  const mapSettings = useMapSettings();
  const [radioError, setRadioError] = useState('');
  const radioHeard = useRef<{ driver: number; seq: number } | null>(null);
  const radioPlaying = useRef(false);

  useEffect(() => {
    try {
      // The announcers are on unless turned off
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from browser storage after hydration
      setAnnouncers({
        lead: window.localStorage.getItem(ANNOUNCER_KEYS.lead) !== '0',
        color: window.localStorage.getItem(ANNOUNCER_KEYS.color) !== '0',
        reporter: window.localStorage.getItem(ANNOUNCER_KEYS.reporter) !== '0',
      });
      setPlayRadio(window.localStorage.getItem(RADIO_KEY) !== '0');
      const opacity = Number(window.localStorage.getItem(IMAGERY_KEY) ?? NaN);
      if (Number.isFinite(opacity)) setImageryOpacity(Math.min(Math.max(opacity, 0), 100));
      const storedView = window.localStorage.getItem(MAP_VIEW_KEY);
      if (MAP_VIEWS.includes(storedView as MapView)) setMapView(storedView as MapView);
    } catch {
      // storage blocked: announcers and radio on, the imagery at its default
    }
  }, []);
  const changeImageryOpacity = (opacity: number) => {
    setImageryOpacity(opacity);
    try {
      window.localStorage.setItem(IMAGERY_KEY, String(opacity));
    } catch {
      // kept for this visit only
    }
  };
  const changeMapView = (next: MapView) => {
    setMapView(next);
    try {
      window.localStorage.setItem(MAP_VIEW_KEY, next);
    } catch {
      // kept for this visit only
    }
  };
  const togglePlayRadio = (on: boolean) => {
    setPlayRadio(on);
    setRadioError('');
    try {
      window.localStorage.setItem(RADIO_KEY, on ? '1' : '0');
    } catch {
      // kept for this visit only
    }
  };
  const toggleAnnouncer = (announcer: Announcer, on: boolean) => {
    setAnnouncers((current) => ({ ...current, [announcer]: on }));
    setAnnouncerError('');
    try {
      window.localStorage.setItem(ANNOUNCER_KEYS[announcer], on ? '1' : '0');
    } catch {
      // kept for this visit only
    }
  };
  const [error, setError] = useState('');
  const [tracks, setTracks] = useState<Record<string, LiveTrack | null>>({});
  // When each track's map was last asked for, and whether it was asked with a driver's approximate outline
  const asked = useRef(new Map<string, { at: number; withApproximate: boolean }>());

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    const poll = async () => {
      let next = POLL_MS;
      if (document.visibilityState === 'visible') {
        try {
          const focus = focusRef.current;
          const response = await fetch(focus ? `/api/live?inputs=${focus}` : '/api/live', { cache: 'no-store' });
          if (response.status === 401) next = SIGNED_OUT_POLL_MS;
          else if (!response.ok) next = ERROR_POLL_MS;
          const data = await response.json();
          if (!response.ok) throw new Error(data.error || t.api.failedLoadLiveRacing);
          const now = performance.now();
          // offline drivers stay listed for a few minutes after their last update
          if ((data.drivers as LiveDriver[]).every((d) => d.offline)) next = IDLE_POLL_MS;
          if (!stopped) {
            const received = (data.drivers as LiveDriver[]).map((d) => ({ ...d, sampledAt: now - d.ageMs }));
            setDrivers(received);
            meRef.current = received.find((d) => d.isMe) ?? null;
            setError('');
            const focused = received.find((d) => d.userId === focus);
            const inputs = focused?.inputs;
            if (focused && inputs && inputs.length > 0) {
              const ms = focused.sampledAt - inputs[inputs.length - 1][0] * 1000;
              const kept = offset.current?.driver === focused.userId && Math.abs(offset.current.ms - ms) < OFFSET_TOLERANCE_MS;
              if (!kept) offset.current = { driver: focused.userId, ms };
              const base = offset.current!.ms;
              // The server keeps only its last 12 s, so the page adds each answer's newer samples to its own, enough
              // to play them back as far behind live as the synchronized map is (by SessionTime; a SessionTime going
              // back is a new session, and another driver starts over)
              const raw = rawInputs.current;
              const newest = raw?.samples[raw.samples.length - 1]?.[0] ?? -Infinity;
              const restart = !raw || raw.driver !== focused.userId || inputs[inputs.length - 1][0] < newest;
              const keepS = (inputsDelay(inputDelayRef.current) + INPUT_TRACE_MS + 4000) / 1000;
              const merged = [...(restart ? [] : raw.samples), ...inputs.filter((s) => restart || s[0] > newest)];
              const cutoff = merged[merged.length - 1][0] - keepS;
              rawInputs.current = { driver: focused.userId, samples: merged.filter((s) => s[0] > cutoff) };
              setSamples(rawInputs.current.samples.map((sample) => ({ at: base + sample[0] * 1000, sample })));
            } else if (!focused?.onTrack) {
              rawInputs.current = null;
              setSamples([]);
            }
          }
        } catch (err) {
          // A request that never got an answer (offline, the server restarting) waits too
          if (next === POLL_MS) next = ERROR_POLL_MS;
          if (!stopped) setError(err instanceof Error ? err.message : t.common.unknownError);
        }
      }
      if (!stopped) timer = window.setTimeout(poll, next);
    };
    poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [t]);

  // Live video (docs/live-video.md): the view (Track map, OBS live, Split view, kept in the browser and this viewer's
  // own; it never changes what a TV shows) and, with Sync map to video on, the tracks drawn as far behind live as the
  // video is. The announcers, radio and the Driver Inputs stay live
  const video = useLiveRacingVideo();
  const [view, setView] = useState<VideoView>('map');
  const [syncMap, setSyncMap] = useState(false);
  const [videoMuted, setVideoMuted] = useState(true);
  const [videoMetrics, setVideoMetrics] = useState<PlayerMetrics | null>(null);
  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(VIDEO_VIEW_KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from browser storage after hydration
      if (saved === 'map' || saved === 'video' || saved === 'split') setView(saved);
      setSyncMap(window.localStorage.getItem(VIDEO_SYNC_KEY) === '1');
    } catch {
      // storage blocked: the map, unsynchronized
    }
  }, []);
  const changeView = (next: VideoView) => {
    setView(next);
    try {
      window.localStorage.setItem(VIDEO_VIEW_KEY, next);
    } catch {
      // kept for this visit only
    }
  };
  const changeSyncMap = (on: boolean) => {
    setSyncMap(on);
    try {
      window.localStorage.setItem(VIDEO_SYNC_KEY, on ? '1' : '0');
    } catch {
      // kept for this visit only
    }
  };
  const liveStreams = video.enabled ? video.streams : [];
  const anyStreamLive = liveStreams.some((s) => s.status === 'LIVE');
  const mapDelay = effectiveDelay({
    syncEnabled: syncMap && view !== 'map' && anyStreamLive,
    mode: video.settings.sync.mode,
    manualOffsetMs: video.settings.sync.manualOffsetMs,
    maxBufferMs: video.settings.sync.maxBufferMs,
    measuredLatencyMs: videoMetrics?.measuredLatencyMs ?? null,
    estimatedLatencyMs: videoMetrics?.latencyS != null ? videoMetrics.latencyS * 1000 : null,
  });
  const shownDrivers = useDelayedDrivers(drivers, mapDelay.delayMs);
  useEffect(() => {
    inputDelayRef.current = mapDelay.delayMs;
  }, [mapDelay.delayMs]);

  const groups = useMemo(() => {
    const byTrack = new Map<string, Received[]>();
    for (const d of shownDrivers ?? []) {
      const key = groupKey(d);
      byTrack.set(key, [...(byTrack.get(key) ?? []), d]);
    }
    // The user's own track first
    return [...byTrack.entries()].sort(([, a], [, b]) => Number(b.some((d) => d.isMe)) - Number(a.some((d) => d.isMe)));
  }, [shownDrivers]);

  // The focused driver: the one picked, else the user, else the first listed
  const focus = useMemo(() => {
    const list = drivers ?? [];
    return (list.find((d) => d.userId === picked) ?? list.find((d) => d.isMe) ?? list[0])?.userId ?? null;
  }, [drivers, picked]);
  useEffect(() => {
    focusRef.current = focus;
  }, [focus]);
  const focused = drivers?.find((d) => d.userId === focus) ?? null;
  // A live driver of each track in the rain or on wet tires, for its weather radar
  const wetDriver = (group: Received[]) => group.find((d) => !d.offline && isWetSession(d.weather, fittedTire(d.tires))) ?? null;
  const radar = useRadarCycle(!!drivers?.some((d) => !d.offline && isWetSession(d.weather, fittedTire(d.tires))));

  // Plays the queued announcer lines one after another. Watching themselves, the driver hears their In-Car AI Coach
  // too: each line waits for it to finish (a line it held up too long is dropped), then holds it while it plays
  const playCommentary = useCallback(async () => {
    if (commentaryPlaying.current) return;
    commentaryPlaying.current = true;
    try {
      for (let line = commentary.current.next(Date.now()); line; line = commentary.current.next(Date.now())) {
        if (meRef.current && focusRef.current === meRef.current.userId) {
          if (!(await coachQuiet(meRef))) continue;
          await fetch('/api/live/announcing', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ms: wavDurationMs(line.audio) + HOLD_LEAD_MS + HOLD_MARGIN_MS }),
          }).catch(() => undefined);
          await delay(HOLD_LEAD_MS);
        }
        setCommentaryDriver(focusRef.current);
        const cue = parseCameraCue(line.cue);
        currentCue.current = cue && focusRef.current != null ? { driverId: focusRef.current, cue, at: Date.now() } : null;
        cueRef.current?.(currentCue.current);
        await playWav(line.audio, line.volume ?? 1, line.elevenLabs ? { continuing: () => !!commentary.current.peek()?.elevenLabs } : undefined);
        // a breath between speakers, when the broadcast asks for one
        if (line.pauseAfterMs && commentary.current.peek()) await delay(Math.min(line.pauseAfterMs, 3000));
      }
    } finally {
      commentaryPlaying.current = false;
      setCommentaryDriver(null);
      currentCue.current = null;
      cueRef.current?.(null);
    }
  }, []);

  // The Race Announcers commentate on the focused driver's race events as they happen
  useEffect(() => {
    if (!focused) return;
    const seen = commentated.current;
    if (!seen || seen.driver !== focused.userId) {
      commentated.current = { driver: focused.userId, seq: focused.eventSeq };
      commentary.current.clear();
      return;
    }
    const withReporter = !!reporterName && announcers.reporter;
    const on = showAnnouncers && (announcers.lead || announcers.color || withReporter) && Date.now() >= announcersPausedUntil.current;
    if (!on || focused.offline) {
      seen.seq = focused.eventSeq;
      if (!on) commentary.current.clear();
      return;
    }
    if (focused.eventSeq <= seen.seq || commentating.current) return;
    commentating.current = true;
    const driver = focused.userId;
    const latest = focused.eventSeq;
    (async () => {
      try {
        const response = await fetch('/api/live/announcer', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ driverId: driver, after: seen.seq, lead: announcers.lead, color: announcers.color, reporter: withReporter }),
        });
        const data = await response.json().catch(() => ({}));
        if (commentated.current?.driver === driver) {
          commentated.current.seq = Math.max(commentated.current.seq, latest, data.seq ?? 0);
        }
        if (!response.ok) {
          reportRateLimit(response, data);
          const pause = liveLimitPauseMs(response, data);
          if (pause !== null) announcersPausedUntil.current = Date.now() + pause;
          throw new Error(data.error || t.liveRacing.announcerFailed);
        }
        setAnnouncerError('');
        if (commentated.current?.driver !== driver) return;
        const now = Date.now();
        // Preferences changed since the page loaded take effect without reloading it
        if (data.engineBed) engineBed.configure(data.engineBed);
        type Line = { speaker: Announcer; text: string; audio: string; priority?: number; ttlMs?: number; volume?: number; elevenLabs?: boolean; pauseAfterMs?: number; cue?: CameraCue | null };
        commentary.current.push(
          ((data.lines ?? []) as Line[]).map((l) => ({ ...l, expiresAt: l.ttlMs != null ? now + l.ttlMs : undefined })),
          now,
          !!data.replaceQueued
        );
        playCommentary();
      } catch (err) {
        setAnnouncerError(err instanceof Error ? err.message : t.liveRacing.announcerFailed);
      } finally {
        commentating.current = false;
      }
    })();
  }, [focused, announcers, showAnnouncers, reporterName, t, playCommentary]);

  // Driver Radio: each of the focused driver's new radio messages, said in the Driver Radio voice
  useEffect(() => {
    if (!focused) return;
    const heard = radioHeard.current;
    if (!heard || heard.driver !== focused.userId) {
      radioHeard.current = { driver: focused.userId, seq: focused.radioSeq };
      return;
    }
    if (!playRadio || focused.offline || Date.now() < radioPausedUntil.current) {
      heard.seq = focused.radioSeq;
      return;
    }
    if (focused.radioSeq <= heard.seq || radioPlaying.current) return;
    radioPlaying.current = true;
    const driver = focused.userId;
    const mine = focused.isMe;
    const waiting = focused.radio.filter((r) => r.seq > heard.seq);
    heard.seq = focused.radioSeq;
    (async () => {
      try {
        for (const [i, message] of waiting.entries()) {
          // The driver's own collector already says the Race Engineer's answers in their car
          if (mine && message.from === 'engineer') continue;
          const response = await fetch(`/api/live/radio-speech?driverId=${driver}&seq=${message.seq}`);
          if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            reportRateLimit(response, data);
            const pause = liveLimitPauseMs(response, data);
            if (pause !== null) radioPausedUntil.current = Date.now() + pause;
            throw new Error(data.error || t.liveRacing.radioFailed);
          }
          const blob = await response.blob();
          const elevenLabs = response.headers.get(SPEECH_PROVIDER_HEADER) === ELEVENLABS_PROVIDER;
          // The driver's own words come between the radio's start and end beeps; the Race Engineer's answers don't
          const beeps = message.from !== 'engineer';
          // Watching themselves, the driver hears their In-Car AI Coach too, so the two take turns, as for the announcers
          if (mine) {
            if (!(await coachQuiet(meRef))) continue;
            const ms = (await mp3DurationMs(blob)) + (beeps ? await radioBeepsMs() : 0);
            await fetch('/api/live/announcing', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ms: ms + HOLD_LEAD_MS + HOLD_MARGIN_MS }),
            }).catch(() => undefined);
            await delay(HOLD_LEAD_MS);
          }
          await playMp3(blob, elevenLabs ? { continuing: () => i < waiting.length - 1 } : undefined, beeps);
        }
        setRadioError('');
      } catch (err) {
        setRadioError(err instanceof Error ? err.message : t.liveRacing.radioFailed);
      } finally {
        radioPlaying.current = false;
      }
    })();
  }, [focused, playRadio, t]);

  // Each car keeps its color while it's listed
  const colors = useMemo(() => watchedDriverColors(drivers ?? []), [drivers]);

  // Ask for the maps of tracks that don't have one yet
  useEffect(() => {
    const now = Date.now();
    for (const [key, group] of groups) {
      const trackKey = group.find((d) => d.trackKey)?.trackKey;
      if (!trackKey) continue;
      const known = tracks[key];
      const withDriver = group.find((d) => d.hasApproximateOutline);
      const previous = asked.current.get(key);
      const exact = known?.outline && !known.approximate;
      if (exact) continue;
      const due = !previous || now - previous.at > OUTLINE_RETRY_MS || (!!withDriver && !previous.withApproximate);
      if (!due) continue;
      asked.current.set(key, { at: now, withApproximate: !!withDriver });
      const params = new URLSearchParams({ key: trackKey });
      if (withDriver) params.set('driver', String(withDriver.userId));
      fetch(`/api/live/outline?${params}`)
        .then((response) => (response.ok ? response.json() : null))
        .then((data) => {
          if (data) setTracks((current) => ({ ...current, [key]: data.track }));
        })
        .catch(() => {
          // asked again in a minute
        });
    }
  }, [groups, tracks]);

  // The cars each track's map draws (for the 3D Virtual Circuit tab), collected while rendering below and handed on
  // after it by PublishLiveTracks
  const published: LiveTrackCars[] = [];

  if (drivers === null) {
    return error ? <p className="text-sm text-red-300">{error}</p> : <p className="text-muted-foreground">{t.common.loading}</p>;
  }

  if (groups.length === 0) {
    return (
      <div className="bg-card rounded-lg border border-border px-6 py-10 text-center">
        <p className="text-foreground font-medium">{t.liveRacing.nobodyLive}</p>
        <p className="mt-2 text-sm text-muted-foreground">{t.liveRacing.nobodyLiveHint}</p>
        {error && <p className="mt-3 text-sm text-red-300">{error}</p>}
      </div>
    );
  }

  const status = (d: LiveDriver) =>
    d.offline ? t.liveRacing.offline : !d.onTrack ? t.liveRacing.inGarage : d.onPitRoad ? t.liveRacing.pitRoad : t.liveRacing.onTrack;

  return (
    <div className="space-y-6">
      {error && <p className="text-sm text-red-300">{error}</p>}
      {groups.map(([key, group]) => {
        const track = tracks[key];
        const sessions = sessionFields(group);
        const cars: MapCar[] = group.map((d) => ({
          id: `driver:${d.userId}`,
          label: driverMapLabel(d.driver),
          race: { session: d.field && d.field.subSessionId > 0 ? `s:${d.field.subSessionId}` : `u:${d.userId}`,
            brake: d.brake, steering: d.steering, number: d.field?.cars.find(car => car.idx === d.field?.myCarIdx)?.details?.number,
            position: d.position, lap: d.lap, gear: d.gear, measuredSpeed: d.speed != null, idx: d.field?.myCarIdx ?? null,
            commentary: commentaryDriver === d.userId, unavailable: !!d.onPitRoad },
          title: d.driver,
          color: colors.get(d.userId) ?? COLORS[0],
          pct: d.onTrack && !d.offline && d.pct != null ? d.pct : null,
          speed: d.speed ?? 0,
          // Synchronized with the video: the pace the car really went to its next update
          rate: (d as Received & { syncedRate?: number }).syncedRate ?? null,
          sampledAt: d.sampledAt,
          moving: d.onTrack && !d.offline,
          highlight: d.isMe,
          dim: !!d.onPitRoad,
          onPitRoad: !!d.onPitRoad,
          carName: d.car || null,
          carKey: d.field?.cars.find((c) => c.idx === d.field?.myCarIdx)?.details?.carPath ?? null,
        }));
        // Published with the field's cars too: the array is filled in below before the effect runs
        published.push({
          trackKey: group.find((d) => d.trackKey)?.trackKey ?? null,
          trackName: track?.name ?? group[0].track,
          cars,
          weather: (group.find((d) => !d.offline && d.weather) ?? group.find((d) => d.weather))?.weather ?? null,
        });
        // This track's OBS stream: a live one of a driver here, else any of theirs
        const streamHere =
          liveStreams.find((s) => s.status === 'LIVE' && group.some((d) => d.userId === s.ownerId)) ?? liveStreams.find((s) => group.some((d) => d.userId === s.ownerId)) ?? null;
        const trackView: VideoView = streamHere ? view : 'map';
        // Every car's color in each session, the same on the leaderboard and the map
        const sessionColors = new Map(
          sessions.map((session) => {
            const ours = driversInSession(group, session);
            const watched = new Map([...ours].map(([idx, d]) => [idx, colors.get(d.userId) ?? COLORS[0]]));
            return [session.key, sessionCarColors(session.field.cars.filter((car) => car.details).map((car) => car.idx), watched)];
          })
        );
        // The other cars in their sessions, leaving out the watched drivers' own (drawn above)
        for (const session of sessions) {
          const ours = driversInSession(group, session);
          const carColors = sessionColors.get(session.key);
          for (const car of session.field.cars) {
            if (ours.has(car.idx) || !car.details) continue;
            cars.push({
              id: `car:${session.key}:${car.idx}`,
              label: driverMapLabel(car.details.name),
              race: { session: session.key, position: car.position, lap: car.lap, gear: car.gear,
                number: car.details.number, idx: car.idx,
                measuredSpeed: false, unavailable: !!car.onPitRoad || !!car.offTrack },
              color: carColors?.get(car.idx) ?? car.details.classColor ?? '#cbd5e1',
              pct: car.pct ?? null,
              speed: 0,
              rate: car.rate ?? 0,
              sampledAt: session.from.sampledAt,
              moving: true,
              highlight: false,
              fieldCar: true,
              dim: !!car.onPitRoad || !!car.offTrack,
              onPitRoad: !!car.onPitRoad,
              carName: car.details.car ?? null,
              carKey: car.details.carPath ?? null,
              title: [`#${car.details.number ?? '?'} ${car.details.name}`, car.details.car, car.position ? fmt(t.liveRacing.position, { n: car.position }) : null]
                .filter(Boolean)
                .join(' · '),
            });
          }
        }
        // The lap and time left: each session's, from the driver whose field it is, else the group's first driver's
        const statusOf = (from: Received, field: LiveField | null) => {
          const leader = field ? runningOrder(field.cars)[0] : undefined;
          return (
            <LiveSessionStatus
              lap={leader?.lap ?? from.lap ?? null}
              totalLaps={from.sessionLapsTotal ?? null}
              timeRemain={from.sessionTimeRemain ?? null}
              sampledAt={from.sampledAt}
              counting={!from.offline}
            />
          );
        };
        // By account, as a track synchronized with the video lists the drivers as they were, not the live objects
        const focusedHere = focused && group.some((d) => d.userId === focused.userId) ? focused : null;
        const adjustment = focusedHere && adjustmentView(focusedHere);
        const wetHere = wetDriver(group);
        // The 3D map is the track's 3D Virtual Circuit; a track without one (it says so) shows the track map, with a note
        const trackKeyHere = group.find((d) => d.trackKey)?.trackKey ?? null;
        const show3d = mapView === '3d' && !noCircuit.has(trackKeyHere ?? '');
        const circleMap = mapView === 'circle';
        return (
          <div key={key} className="bg-card rounded-lg border border-border overflow-hidden">
            <div className="px-4 py-3 border-b border-border">
              <h2 className="text-lg font-semibold text-foreground">{track?.name ?? group[0].track}</h2>
            </div>
            {(sessions.length > 0 ? sessions.map((session) => session.from) : [group.find((d) => !d.offline) ?? group[0]]).map((d) => (
              <LiveSessionBanner key={d.userId} driver={d} driverName={d.driver} />
            ))}
            <div className="grid xl:grid-cols-[minmax(0,1fr)_minmax(0,2.5fr)_minmax(0,1fr)]">
              <div className="order-3 xl:order-1 border-t xl:border-t-0 xl:border-r border-border divide-y divide-border">
                {sessions.length === 0 && <div className="p-3">{statusOf(group[0], null)}</div>}
                {sessions.map((session) => {
                  const ours = driversInSession(group, session);
                  const racingCoachDrivers = new Map<number, LeaderboardDriver>(
                    [...ours].map(([idx, d]) => [idx, { name: d.driver, color: colors.get(d.userId) ?? COLORS[0], isMe: d.isMe }])
                  );
                  return (
                    <div key={session.key} className="py-3 space-y-3">
                      <div className="px-3">{statusOf(session.from, session.field)}</div>
                      <div className="px-3 flex items-baseline gap-2">
                        <h3 className="text-sm font-semibold text-foreground">{t.liveRacing.leaderboard}</h3>
                        <span className="text-xs text-muted-foreground">
                          {[session.from.sessionType, fmt(t.liveRacing.cars, { n: session.field.cars.length })].filter(Boolean).join(' · ')}
                        </span>
                      </div>
                      <LiveLeaderboard
                        field={session.field}
                        isRace={session.isRace}
                        racingCoachDrivers={racingCoachDrivers}
                        carColors={sessionColors.get(session.key) ?? new Map()}
                      />
                    </div>
                  );
                })}
              </div>
              <div className="order-1 xl:order-2 min-w-0">
                <div className="p-4">
                  {streamHere && (
                    <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="video-view-switch">
                      <div role="radiogroup" aria-label={t.liveVideo.views.label} className="inline-flex rounded-md border border-border overflow-hidden text-xs">
                        {(['map', 'video', 'split'] as const).map((option) => (
                          <button
                            key={option}
                            type="button"
                            role="radio"
                            aria-checked={trackView === option}
                            onClick={() => changeView(option)}
                            data-track={`liveRacing.videoView.${option}`}
                            className={`px-3 py-1.5 font-medium ${trackView === option ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground hover:bg-muted/40'}`}
                          >
                            {t.liveVideo.views[option]}
                          </button>
                        ))}
                      </div>
                      <span className={`text-xs font-semibold ${streamHere.status === 'LIVE' ? 'text-red-400' : 'text-muted-foreground'}`}>
                        {t.liveVideo.status[streamHere.status]}
                      </span>
                      {trackView !== 'map' && (
                        <label className="flex items-center gap-2 text-xs text-muted-foreground" title={t.liveVideo.views.syncHint}>
                          <input type="checkbox" checked={syncMap} onChange={(event) => changeSyncMap(event.target.checked)} className="accent-primary" />
                          {t.liveVideo.views.syncMap}
                          {syncMap && mapDelay.delayMs > 0 && (
                            <span className="tabular-nums">
                              ({fmt(t.liveVideo.views.syncDelay, { s: (mapDelay.delayMs / 1000).toFixed(1), basis: t.liveVideo.basis[mapDelay.basis] })})
                            </span>
                          )}
                        </label>
                      )}
                    </div>
                  )}
                  <div className={trackView === 'split' ? 'grid gap-3 lg:grid-cols-2 lg:items-center' : ''}>
                  {streamHere && trackView !== 'map' && (
                    <div className="min-w-0">
                    {ptzCamera && <PtzCameraButtons className="mb-2" />}
                    <LiveOBSPlayer
                      src={streamHere.playback?.hls ?? null}
                      sourceKey={streamHere.id}
                      serverStatus={streamHere.status}
                      muted={videoMuted}
                      volume={video.settings.obsVolume / 100}
                      clockOffset={video.clockOffset}
                      onMutedChange={setVideoMuted}
                      onMetrics={setVideoMetrics}
                      className="rounded-lg"
                    />
                    </div>
                  )}
                  <div className={`relative aspect-[4/3] w-full overflow-hidden rounded-lg ${trackView === 'video' ? 'hidden' : ''}`}>
                    {wetHere && (
                      <WeatherRadar
                        weather={wetHere.weather ?? null}
                        wetTires={['wet', 'intermediate'].includes(fittedTire(wetHere.tires)?.kind ?? '')}
                        visible={radar}
                      />
                    )}
                    {show3d ? (
                      <LiveVirtualCircuit
                        trackKey={trackKeyHere}
                        cars={cars}
                        weather={published[published.length - 1]?.weather ?? null}
                        followId={focusedHere ? `driver:${focusedHere.userId}` : null}
                        getCue={getCue}
                        onMissing={markNoCircuit}
                      />
                    ) : (
                    <LiveTrackMap
                      outline={track?.outline ?? null}
                      areas={track?.areas ?? []}
                      cars={cars}
                      startFinishLabel={t.liveRacing.startFinish}
                      lengthMeters={track?.lengthFeet ? track.lengthFeet * METERS_PER_FOOT : null}
                      imageryOpacity={imageryOpacity / 100}
                      circle={circleMap}
                      sectorLabel={t.liveRacing.sector}
                    />
                    )}
                  </div>
                  </div>
                  {trackView !== 'video' && (
                    <div className="mt-2 flex flex-wrap items-center gap-x-6 gap-y-2">
                      <div role="radiogroup" aria-label={t.liveRacing.mapView} data-testid="map-view-picker"
                        className="inline-flex rounded-md border border-border overflow-hidden text-xs">
                        {MAP_VIEWS.map((option) => (
                          <button
                            key={option}
                            type="button"
                            role="radio"
                            aria-checked={mapView === option}
                            onClick={() => changeMapView(option)}
                            data-track={`liveRacing.mapView.${option}`}
                            className={`px-3 py-1.5 font-medium ${mapView === option ? 'bg-primary text-primary-foreground' : 'bg-card text-muted-foreground hover:bg-muted/40'}`}
                          >
                            {option === 'track' ? t.liveRacing.trackMapView : option === 'circle' ? t.liveRacing.circleView : t.liveRacing.map3dView}
                          </button>
                        ))}
                      </div>
                  {!circleMap && !show3d && track?.outline?.kind === 'latlon' && mapSettings?.available && (
                    <label className="flex items-center gap-2 text-xs text-muted-foreground">
                      {t.liveRacing.satellite}
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={imageryOpacity}
                        onChange={(event) => changeImageryOpacity(Number(event.target.value))}
                        data-track="liveRacing.satelliteOpacity"
                        className="w-32 accent-primary"
                      />
                      <span className="w-9 tabular-nums">{imageryOpacity}%</span>
                    </label>
                  )}
                    </div>
                  )}
                  {!circleMap && !show3d && (!track?.outline || track.approximate) && (
                    <p className="mt-2 text-xs text-muted-foreground">{track?.outline ? t.liveRacing.approximateMap : t.liveRacing.noMap}</p>
                  )}
                  {mapView === '3d' && !show3d && <p className="mt-2 text-xs text-muted-foreground">{t.liveRacing.map3d.noCircuit}</p>}
                </div>
                {/* Only drivers whose collector is live: an offline driver's card was just their name and "Offline" */}
                {group.some((d) => !d.offline) && (
                <ul className="grid sm:grid-cols-2 border-t border-border divide-y sm:divide-y-0 divide-border">
                  {group.filter((d) => !d.offline).map((d) => (
                    <li
                      key={d.userId}
                      onClick={() => setPicked(d.userId)}
                      title={t.liveRacing.showInputs}
                      className={`px-4 py-3 cursor-pointer sm:border-b border-border ${d.offline ? 'opacity-60' : ''} ${
                        d.userId === focus ? 'bg-primary/10' : 'hover:bg-muted/40'
                      }`}
                    >
                      <div className="flex items-center gap-2">
                        <span className="size-3 rounded-full shrink-0" style={{ backgroundColor: colors.get(d.userId) }} />
                        <span className="font-semibold text-foreground truncate">{d.driver}</span>
                        <span className="ml-auto text-xs text-muted-foreground">{status(d)}</span>
                      </div>
                      <p className="mt-0.5 text-sm text-muted-foreground truncate">
                        {[d.car, d.sessionType, d.lap != null && d.lap > 0 ? fmt(t.liveRacing.lap, { n: d.lap }) : null,
                          d.position ? fmt(t.liveRacing.position, { n: d.position }) : null].filter(Boolean).join(' · ')}
                      </p>
                      <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-1 text-sm">
                        <div>
                          <dt className="text-xs text-muted-foreground">{t.liveRacing.speed}</dt>
                          <dd className="font-semibold text-foreground tabular-nums">
                            {d.speed != null && d.onTrack ? `${Math.round(speedFromMetersPerSecond(d.speed, units))} ${SPEED_UNIT[units]}` : '—'}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">{t.liveRacing.gear}</dt>
                          <dd className="font-semibold text-foreground">
                            {d.gear == null || !d.onTrack ? '—' : d.gear === -1 ? 'R' : d.gear === 0 ? 'N' : d.gear}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">{t.liveRacing.vsBest}</dt>
                          <dd
                            className={`font-semibold tabular-nums ${
                              d.deltaToBest == null || !d.bestLapTime || d.bestLapTime <= 0
                                ? 'text-foreground'
                                : d.deltaToBest > 0
                                  ? 'text-red-400'
                                  : 'text-green-500'
                            }`}
                          >
                            {d.deltaToBest == null || !d.bestLapTime || d.bestLapTime <= 0
                              ? '—'
                              : `${d.deltaToBest > 0 ? '+' : d.deltaToBest < 0 ? '−' : ''}${Math.abs(d.deltaToBest).toFixed(3)}`}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">{t.liveRacing.current}</dt>
                          <dd className="font-mono text-foreground">{lapTime(d.currentLapTime)}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">{t.liveRacing.last}</dt>
                          <dd className="font-mono text-foreground">{lapTime(d.lastLapTime)}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">{t.liveRacing.best}</dt>
                          <dd className="font-mono text-foreground">{lapTime(d.bestLapTime)}</dd>
                        </div>
                      </dl>
                    </li>
                  ))}
                </ul>
                )}
              </div>
              <div className="order-2 xl:order-3 border-t xl:border-t-0 xl:border-l border-border divide-y divide-border">
                {focusedHere ? (
                  <>
                    {/* the driver, with their tires and fuel */}
                    <div className="px-4 py-3 space-y-2.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="size-3 rounded-full shrink-0" style={{ backgroundColor: colors.get(focusedHere.userId) ?? COLORS[0] }} />
                        <h3 className="font-display text-2xl font-bold leading-none text-foreground truncate">{focusedHere.driver}</h3>
                        <span className="ml-auto text-xs text-muted-foreground truncate">{focusedHere.car}</span>
                      </div>
                      <DriverCarStatus
                        tire={fittedTire(focusedHere.tires)}
                        fuel={fuelStatus(focusedHere)}
                        damage={damageStatus(focusedHere.damage)}
                        lapsNeeded={focusedHere.sessionLapsRemain ?? null}
                      />
                      <PitLimiterIndicator view={pitLimiterView(focusedHere)} />
                      {adjustment && <TelemetryAdjustmentBadge profile={adjustment} />}
                    </div>
                    <LiveInputs
                      driver={focusedHere.isMe ? t.liveRacing.you : focusedHere.driver}
                      driverId={focusedHere.userId}
                      color={colors.get(focusedHere.userId) ?? COLORS[0]}
                      incidents={focusedHere.incidents ?? null}
                      samples={samples}
                      syncDelayMs={mapDelay.delayMs}
                    />
                    <LiveDriverRadio radio={focusedHere.radio ?? []} play={playRadio} onPlayChange={togglePlayRadio} error={radioError} />
                    {showAnnouncers && (
                      <div className="px-4 py-3">
                        <p className="text-sm font-semibold text-foreground">{t.raceAnnouncers.title}</p>
                        <div className="mt-1 flex flex-wrap gap-x-5 gap-y-1">
                          {(reporterName ? (['lead', 'color', 'reporter'] as const) : (['lead', 'color'] as const)).map((announcer) => (
                            <label key={announcer} className="inline-flex items-center gap-2 text-sm text-foreground cursor-pointer">
                              <input
                                type="checkbox"
                                checked={announcers[announcer]}
                                onChange={(e) => toggleAnnouncer(announcer, e.target.checked)}
                              />
                              {t.raceAnnouncers[announcer]}
                            </label>
                          ))}
                        </div>
                        {announcerError && <p className="mt-1 text-xs text-red-300">{announcerError}</p>}
                      </div>
                    )}
                    {announcersMembersOnly && (
                      <div className="px-4 py-3">
                        <p className="text-sm font-semibold text-foreground">{t.raceAnnouncers.title}</p>
                        <p className="mt-1 text-sm text-muted-foreground">{t.raceAnnouncers.membersOnly}</p>
                      </div>
                    )}
                    <LiveDriverMessage
                      key={focusedHere.userId}
                      driverId={focusedHere.userId}
                      driver={focusedHere.driver}
                      disabled={!!focusedHere.offline}
                      voice={showAnnouncers}
                    />
                  </>
                ) : (
                  <p className="px-4 py-3 text-sm text-muted-foreground">{t.liveRacing.showInputs}</p>
                )}
              </div>
            </div>
          </div>
        );
      })}
      {onLiveTracks && <PublishLiveTracks tracks={published} onPublish={onLiveTracks} />}
    </div>
  );
}

// Hands the tracks' cars, as this render drew them, to the 3D Virtual Circuit tab once the render is committed
function PublishLiveTracks({ tracks, onPublish }: { tracks: LiveTrackCars[]; onPublish: (tracks: LiveTrackCars[]) => void }) {
  useEffect(() => {
    onPublish(tracks);
  }, [tracks, onPublish]);
  return null;
}
