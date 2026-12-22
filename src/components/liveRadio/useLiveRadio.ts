'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Conversation, type VoiceConversation } from '@elevenlabs/react';
import { AUDIO_PRIORITY, audioComms } from '@/lib/audioComms';
import {
  appendEntry,
  hasWords,
  LatencyMeter,
  radioState,
  RECONNECT_DELAYS_MS,
  shouldRenew,
  type RadioState,
  type TranscriptEntry,
  type TranscriptSource,
} from '@/lib/liveRadio/radioClient';
import type { CommProfile } from '@/lib/liveRadio/comms';
import type { DeskAnswer } from '@/lib/liveRadio/radioDesk';
import { RADIO_CALL_HEADER } from '@/lib/liveRadio/radioEngine';
import type { RadioSnapshot } from '@/lib/liveRadio/snapshot';
import { announceRadio, askVisualCoaching, RADIO_PING_MS } from '@/lib/visualCoaching/radioBridge';

// The Live Radio tab's connection (docs/live-radio.md): a WebRTC conversation with the ElevenLabs Race Engineer
// agent, started with a single-use token from /api/voice/conversation-token (the API key never reaches the browser).
// It keeps the session's heartbeats, sends the live session's facts as contextual updates, runs the agent's client
// tools through /api/voice/tools, measures each reply's latency from real audio levels, renews a conversation the
// agent's own time limit ends, and reconnects a dropped link a few times. Everything said is kept in this tab only.
// While connected it polls the radio desk (/api/voice/desk, the Intelligent Radio Decision Engine) instead of the
// snapshot: the desk says when the engineer should speak up on its own, and the tab passes that call to the agent as a
// labelled text message (ElevenLabs has no documented way to make an agent say a given line; sendUserMessage is the
// documented way to start a turn). Between turns it sends sendUserActivity, ElevenLabs' documented reset of the
// agent's turn timeout, so the agent doesn't re-engage a quiet driver on its own every few seconds.

export type RadioMode = 'pushToTalk' | 'openMic';

type TokenAnswer = {
  sessionId: string;
  conversationToken: string;
  conversationId: string;
  mode: RadioMode;
  maxSeconds: number;
  remainingSeconds: number | null;
  monthlySeconds: number | null;
  heartbeatSeconds: number;
  contextIntervalSeconds: number;
  maxDurationOverride: number | null;
  agentMaxSeconds: number | null;
  toolsAvailable: boolean;
  agentTools: string[];
  consultAvailable?: boolean;
  context: string;
};

export type SnapshotAnswer = {
  snapshot: RadioSnapshot;
  driverName: string;
  digest: string;
  context: string;
  desk?: DeskAnswer | null;
  profileChoice?: CommProfile | null;
};

export type RadioDevices = { inputs: MediaDeviceInfo[]; outputs: MediaDeviceInfo[]; outputSelectable: boolean };

type Messages = {
  failed: string;
  microphoneDenied: string;
  microphoneMissing: string;
  unsupported: string;
  timeUp: string;
  reconnectFailed: string;
  sessionEnded: string;
  connected: string;
  reconnected: string;
  disconnected: string;
  repeatSay: string;
};

// After Push to Talk is let go the microphone stays open this long, so the end of the last word isn't cut off
const PTT_TAIL_MS = 400;
const INTERRUPTED_SHOW_MS = 1_500;
const SNAPSHOT_POLL_MS = 2_000;
// The radio desk's poll while connected (the decision engine runs on each)
const DESK_POLL_MS = 1_500;
// sendUserActivity this often while nobody is talking: the agent's turn timeout (1-30 s) re-engages a quiet driver
const KEEP_ALIVE_MS = 4_000;
const CONSULT_TOOL = 'consult_engineering_team';
// Runs in this browser: the driver's request goes to an open Visual Coaching tab (src/lib/visualCoaching/radioBridge.ts)
const VISUAL_COACHING_TOOL = 'control_visual_coaching';
const ENGINEER_SOURCE = 'liveRadio.engineer';
const DRIVER_SOURCE = 'liveRadio.driver';

const now = () => performance.now();

function micError(error: unknown, m: Messages): string {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotAllowedError' || name === 'SecurityError') return m.microphoneDenied;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return m.microphoneMissing;
  return m.failed;
}

export function useLiveRadio(messages: Messages, active: boolean) {
  const [connection, setConnection] = useState<'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error'>('idle');
  const [error, setError] = useState<string | null>(null);
  const [mode, setModeState] = useState<RadioMode>('pushToTalk');
  const [transmitting, setTransmitting] = useState(false);
  const [muted, setMutedState] = useState(false);
  const [hearingVoice, setHearingVoice] = useState(false);
  const [engineerSpeaking, setEngineerSpeaking] = useState(false);
  const [awaitingReply, setAwaitingReply] = useState(false);
  const [retrieving, setRetrieving] = useState(0);
  const [interrupted, setInterrupted] = useState(false);
  const [volume, setVolumeState] = useState(0.9);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [latencies, setLatencies] = useState<number[]>([]);
  const [pingMs, setPingMs] = useState<number | null>(null);
  const [onAirSince, setOnAirSince] = useState<number | null>(null);
  const [session, setSession] = useState<{ maxSeconds: number; remainingSeconds: number | null; monthlySeconds: number | null; startedAt: number } | null>(null);
  const [snapshot, setSnapshot] = useState<SnapshotAnswer | null>(null);
  const [devices, setDevices] = useState<RadioDevices>({ inputs: [], outputs: [], outputSelectable: false });
  const [inputId, setInputId] = useState('');
  const [outputId, setOutputId] = useState('');
  const [desk, setDesk] = useState<DeskAnswer | null>(null);
  // The driver's communication profile: null is automatic (by the session type); undefined until loaded
  const [profileChoice, setProfileChoice] = useState<CommProfile | null | undefined>(undefined);
  const profileLoaded = useRef(false);
  const [driverTurns, setDriverTurns] = useState(0);

  const conversationRef = useRef<VoiceConversation | null>(null);
  const tokenRef = useRef<TokenAnswer | null>(null);
  const meter = useRef(new LatencyMeter());
  const entryId = useRef(0);
  const counters = useRef({ turns: 0, interruptions: 0, toolCalls: 0, toolErrors: 0, connectMs: null as number | null, unsent: [] as number[] });
  const pendingTools = useRef<TranscriptEntry['tools']>([]);
  const userEnded = useRef(false);
  const reconnects = useRef(0);
  const conversationStartedAt = useRef(0);
  const lastDigest = useRef('');
  const lastContextAt = useRef(0);
  const pttTail = useRef<ReturnType<typeof setTimeout> | null>(null);
  const silencedTurn = useRef(false);
  const volumeRef = useRef(volume);
  const snapshotRef = useRef<SnapshotAnswer | null>(null);
  const messagesRef = useRef(messages);
  const modeRef = useRef(mode);
  const mutedRef = useRef(muted);
  const startRef = useRef<(renewal: boolean) => Promise<void>>(async () => {});
  const inputIdRef = useRef(inputId);
  const outputIdRef = useRef(outputId);
  const transmittingRef = useRef(transmitting);
  // The conversation's state the desk is told on each poll: it never interrupts the driver or the engineer
  const talk = useRef({ engineerSpeaking: false, awaitingReply: false, lastDriverAt: null as number | null, lastEngineerAt: null as number | null });
  // An engineer's call the desk approved is being said: the next engineer message is its answer, not a reply
  const proactivePending = useRef(0);
  const sentCalls = useRef(new Set<string>());
  useEffect(() => {
    talk.current.engineerSpeaking = engineerSpeaking;
    talk.current.awaitingReply = awaitingReply;
  }, [engineerSpeaking, awaitingReply]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);
  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);
  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);
  useEffect(() => {
    transmittingRef.current = transmitting;
  }, [transmitting]);
  useEffect(() => {
    inputIdRef.current = inputId;
    outputIdRef.current = outputId;
  }, [inputId, outputId]);

  const log = useCallback((speaker: TranscriptEntry['speaker'], text: string, source: TranscriptSource, extra?: Partial<TranscriptEntry>) => {
    const snap = snapshotRef.current?.snapshot;
    entryId.current += 1;
    const entry: TranscriptEntry = {
      id: entryId.current,
      at: Date.now(),
      speaker,
      text,
      source,
      lap: snap?.live ? snap.lap : null,
      corner: snap?.live ? snap.corner : null,
      latencyMs: null,
      tools: [],
      ...extra,
    };
    setTranscript((list) => appendEntry(list, entry));
    return entry.id;
  }, []);

  // A reply's latency is measured when its audio starts, which may be before or after its text arrives: whichever
  // comes second puts the two together
  const pendingLatency = useRef<number | null>(null);
  const entryAwaitingLatency = useRef<number | null>(null);
  const attachLatency = useCallback((ms: number) => {
    const id = entryAwaitingLatency.current;
    if (id === null) {
      pendingLatency.current = ms;
      return;
    }
    entryAwaitingLatency.current = null;
    setTranscript((list) => list.map((e) => (e.id === id ? { ...e, latencyMs: ms } : e)));
  }, []);
  const newTurn = useCallback(() => {
    pendingLatency.current = null;
    entryAwaitingLatency.current = null;
  }, []);

  // The engineer's audio at the chosen volume, times what the page's audio priorities allow (always 1 today: nothing
  // ranks above the engineer but a critical warning), or silent for the rest of an interrupted reply
  const applyVolume = useCallback(() => {
    const conversation = conversationRef.current;
    if (!conversation) return;
    const gain = silencedTurn.current ? 0 : audioComms.gainFor(AUDIO_PRIORITY.engineerReply, ENGINEER_SOURCE);
    try {
      conversation.setVolume({ volume: Math.max(0, Math.min(1, volumeRef.current * gain)) });
    } catch {
      // The conversation is closing
    }
  }, []);
  useEffect(() => audioComms.subscribe(applyVolume), [applyVolume]);

  const report = useCallback(async (end?: string) => {
    const token = tokenRef.current;
    if (!token) return null;
    const c = counters.current;
    const latencyMs = c.unsent;
    c.unsent = [];
    try {
      const response = await fetch(`/api/voice/sessions/${token.sessionId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        keepalive: Boolean(end),
        body: JSON.stringify({
          end,
          report: {
            mode: modeRef.current,
            profile: snapshotRef.current?.snapshot.profile,
            connectMs: c.connectMs,
            turns: c.turns,
            interruptions: c.interruptions,
            toolCalls: c.toolCalls,
            toolErrors: c.toolErrors,
            latencyMs,
          },
        }),
      });
      return (await response.json().catch(() => null)) as { stop?: boolean; reason?: string | null; remainingSeconds?: number | null } | null;
    } catch {
      c.unsent = [...latencyMs, ...c.unsent];
      return null;
    }
  }, []);

  const releaseAudio = useCallback(() => {
    audioComms.deactivate(ENGINEER_SOURCE);
    audioComms.deactivate(DRIVER_SOURCE);
    setEngineerSpeaking(false);
    setTransmitting(false);
    setHearingVoice(false);
    setAwaitingReply(false);
    setRetrieving(0);
  }, []);

  // Ends the conversation with ElevenLabs and the session on the server
  const close = useCallback(
    async (reason: string) => {
      const conversation = conversationRef.current;
      conversationRef.current = null;
      releaseAudio();
      meter.current.reset();
      if (conversation) await conversation.endSession().catch(() => {});
      await report(reason);
      tokenRef.current = null;
    },
    [releaseAudio, report]
  );

  const disconnect = useCallback(async () => {
    userEnded.current = true;
    await close('user');
    setConnection('idle');
    setOnAirSince(null);
    setSession(null);
    log('system', messagesRef.current.disconnected, 'radio');
  }, [close, log]);

  const fail = useCallback(
    async (message: string, reason = 'error') => {
      userEnded.current = true;
      await close(reason);
      setError(message);
      setConnection('error');
      setOnAirSince(null);
      setSession(null);
      log('system', message, 'radio');
    },
    [close, log]
  );

  // The agent's client tools: each runs on the server for the signed-in driver's own open session, never with an ID
  // the model gave. Registered for every gateway tool; the agent only calls the ones registered in its dashboard.
  const clientTools = useCallback(
    (names: string[]) =>
      Object.fromEntries(
        names.map((name) => [
          name,
          async (parameters?: Record<string, unknown>) => {
            if (name === VISUAL_COACHING_TOOL) {
              const request = typeof parameters?.request === 'string' ? parameters.request.slice(0, 300) : '';
              counters.current.toolCalls += 1;
              const started = now();
              const answer = request ? await askVisualCoaching(request) : ({ ok: false, error: 'unavailable' } as const);
              if (!answer.ok) counters.current.toolErrors += 1;
              pendingTools.current.push({ name, ok: answer.ok, ms: Math.round(now() - started) });
              return JSON.stringify(answer);
            }
            const token = tokenRef.current;
            // consult_engineering_team's one parameter, the driver's question; the gateway caps it
            const question = name === CONSULT_TOOL && typeof parameters?.question === 'string' ? parameters.question.slice(0, 300) : undefined;
            counters.current.toolCalls += 1;
            setRetrieving((n) => n + 1);
            const started = now();
            try {
              const response = await fetch('/api/voice/tools', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ sessionId: token?.sessionId, tool: name, ...(question ? { question } : {}) }),
              });
              const answer = await response.json().catch(() => null);
              const ok = response.ok && answer?.ok !== false;
              if (!ok) counters.current.toolErrors += 1;
              pendingTools.current.push({ name, ok, ms: Math.round(now() - started), data: answer });
              return JSON.stringify(answer ?? { ok: false, error: 'unavailable' });
            } catch {
              counters.current.toolErrors += 1;
              pendingTools.current.push({ name, ok: false, ms: Math.round(now() - started) });
              return JSON.stringify({ ok: false, error: 'unavailable' });
            } finally {
              setRetrieving((n) => Math.max(0, n - 1));
            }
          },
        ])
      ),
    []
  );

  const refreshDevices = useCallback(async () => {
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices({
        inputs: list.filter((d) => d.kind === 'audioinput' && d.deviceId),
        outputs: list.filter((d) => d.kind === 'audiooutput' && d.deviceId),
        outputSelectable: typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype,
      });
    } catch {
      // Device names need the microphone permission; the lists stay empty until then
    }
  }, []);

  const start = useCallback(
    async (renewal: boolean) => {
      const m = messagesRef.current;
      if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === 'undefined') {
        setError(m.unsupported);
        setConnection('error');
        return;
      }
      userEnded.current = false;
      setError(null);
      setConnection(renewal ? 'reconnecting' : 'connecting');
      const clickedAt = now();
      let token: TokenAnswer;
      try {
        const response = await fetch('/api/voice/conversation-token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ mode: modeRef.current, renewal }),
        });
        const body = await response.json().catch(() => null);
        if (!response.ok || !body?.conversationToken) {
          setError(body?.error ?? m.failed);
          setConnection('error');
          setOnAirSince(null);
          setSession(null);
          return;
        }
        token = body as TokenAnswer;
      } catch {
        setError(m.failed);
        setConnection('error');
        return;
      }
      tokenRef.current = token;
      counters.current = { turns: 0, interruptions: 0, toolCalls: 0, toolErrors: 0, connectMs: null, unsent: [] };
      lastDigest.current = '';
      silencedTurn.current = false;
      proactivePending.current = 0;

      try {
        const conversation = (await Conversation.startSession({
          conversationToken: token.conversationToken,
          connectionType: 'webrtc',
          textOnly: false,
          stripAudioTags: true,
          ...(token.maxDurationOverride ? { overrides: { conversation: { maxDurationSeconds: token.maxDurationOverride } } } : {}),
          ...(inputIdRef.current ? { inputDeviceId: inputIdRef.current } : {}),
          ...(outputIdRef.current ? { outputDeviceId: outputIdRef.current } : {}),
          clientTools: clientTools(token.agentTools),
          onConnect: () => {
            counters.current.connectMs = Math.round(now() - clickedAt);
          },
          onDisconnect: (details) => {
            const conversation = conversationRef.current;
            if (!conversation) return;
            conversationRef.current = null;
            releaseAudio();
            meter.current.reset();
            if (userEnded.current) return;
            const ran = (now() - conversationStartedAt.current) / 1000;
            const endedBy = details.reason;
            const t = tokenRef.current;
            const left = t ? Math.max(0, t.maxSeconds - ran) : null;
            const sessionLeft = t?.remainingSeconds === null ? null : left;
            void (async () => {
              await report(endedBy === 'error' ? 'error' : endedBy === 'agent' ? 'agent' : 'user');
              tokenRef.current = null;
              if (shouldRenew(endedBy, ran, t?.agentMaxSeconds ?? null, sessionLeft) && reconnects.current < RECONNECT_DELAYS_MS.length) {
                const delay = endedBy === 'error' ? RECONNECT_DELAYS_MS[reconnects.current] : 0;
                reconnects.current += 1;
                setConnection('reconnecting');
                await new Promise((resolve) => setTimeout(resolve, delay));
                if (!userEnded.current) await startRef.current(true);
                return;
              }
              if (endedBy === 'error') {
                setError(messagesRef.current.reconnectFailed);
                setConnection('error');
              } else {
                setConnection('idle');
                log('system', messagesRef.current.disconnected, 'radio');
              }
              setOnAirSince(null);
              setSession(null);
            })();
          },
          onError: (message) => {
            console.warn('Live Radio error:', message);
          },
          onModeChange: ({ mode: agentMode }) => {
            const speaking = agentMode === 'speaking';
            meter.current.engineerMode(speaking);
            setEngineerSpeaking(speaking);
            talk.current.lastEngineerAt = Date.now();
            if (speaking) {
              audioComms.activate(ENGINEER_SOURCE, AUDIO_PRIORITY.engineerReply);
              setAwaitingReply(false);
            } else {
              audioComms.deactivate(ENGINEER_SOURCE);
              // An interrupted reply stays silent only until it ends
              if (silencedTurn.current) {
                silencedTurn.current = false;
                applyVolume();
              }
            }
          },
          onMessage: ({ message, source }) => {
            if (!message?.trim() || !hasWords(message)) return;
            // The desk's call, if the SDK echoes text sent with sendUserMessage: not the driver's words
            if (source === 'user' && message.trimStart().startsWith(RADIO_CALL_HEADER)) return;
            if (source === 'user') {
              talk.current.lastDriverAt = Date.now();
              setDriverTurns((n) => n + 1);
              counters.current.turns += 1;
              if (!meter.current.waiting) newTurn();
              meter.current.turnEnded(now());
              setAwaitingReply(true);
              log('driver', message, 'voice');
            } else {
              const tools = pendingTools.current;
              pendingTools.current = [];
              if (proactivePending.current > 0) {
                // The engineer's own call: no driver turn to measure a reply's latency from
                proactivePending.current -= 1;
                log('engineer', message, 'proactive', { tools });
                return;
              }
              const latencyMs = pendingLatency.current;
              pendingLatency.current = null;
              const id = log('engineer', message, 'live', { tools, latencyMs });
              if (latencyMs === null && meter.current.waiting) entryAwaitingLatency.current = id;
            }
          },
          onInterruption: () => {
            counters.current.interruptions += 1;
          },
          onAgentToolResponse: (props) => {
            // Server-side tools the agent ran (its own, e.g. language detection), so the log can say what it used
            if (props && 'tool_name' in props && props.tool_type !== 'client') {
              pendingTools.current.push({ name: props.tool_name, ok: !props.is_error, ms: null });
            }
          },
          onPing: (props) => {
            if (props && typeof props.ping_ms === 'number') setPingMs(props.ping_ms);
          },
        })) as VoiceConversation;
        conversationRef.current = conversation;
      } catch (e) {
        tokenRef.current = token;
        await fail(micError(e, m));
        return;
      }

      const conversation = conversationRef.current;
      if (!conversation) return;
      conversationStartedAt.current = now();
      reconnects.current = renewal ? reconnects.current : 0;
      conversation.setMicMuted(modeRef.current === 'pushToTalk' || mutedRef.current);
      applyVolume();
      // What the engineer knows before the first word: the rules of the radio and the session's facts
      try {
        conversation.sendContextualUpdate(token.context);
        lastContextAt.current = Date.now();
      } catch {
        // Sent again with the next facts
      }
      setConnection('connected');
      setSession((current) => ({
        maxSeconds: token.maxSeconds,
        remainingSeconds: token.remainingSeconds,
        monthlySeconds: token.monthlySeconds,
        startedAt: renewal && current ? current.startedAt : Date.now(),
      }));
      setOnAirSince((current) => (renewal && current ? current : Date.now()));
      log('system', renewal ? m.reconnected : m.connected, 'radio');
      void refreshDevices();
    },
    [applyVolume, clientTools, fail, log, newTurn, refreshDevices, releaseAudio, report]
  );
  useEffect(() => {
    startRef.current = start;
  }, [start]);

  useEffect(() => {
    if (!navigator.mediaDevices?.addEventListener) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- lists the devices once, then on each change
    void refreshDevices();
    navigator.mediaDevices.addEventListener('devicechange', refreshDevices);
    return () => navigator.mediaDevices.removeEventListener('devicechange', refreshDevices);
  }, [refreshDevices]);

  const connect = useCallback(() => {
    reconnects.current = 0;
    void start(false);
  }, [start]);

  // Heartbeats: the server's clock decides how long the session ran, and may say to stop (minutes used up, radio off)
  useEffect(() => {
    if (connection !== 'connected') return;
    const seconds = tokenRef.current?.heartbeatSeconds ?? 20;
    const timer = setInterval(async () => {
      const answer = await report();
      if (answer?.stop) void fail(messagesRef.current.sessionEnded, answer.reason === 'allowanceUsed' ? 'allowanceUsed' : 'error');
      else if (answer && answer.remainingSeconds !== undefined) setSession((s) => (s ? { ...s, remainingSeconds: answer.remainingSeconds ?? null } : s));
    }, seconds * 1000);
    return () => clearInterval(timer);
  }, [connection, fail, report]);

  // The session's own time limit
  useEffect(() => {
    if (connection !== 'connected' || !session) return;
    const ends = session.startedAt + session.maxSeconds * 1000 - Date.now();
    const timer = setTimeout(() => void fail(messagesRef.current.timeUp, 'timeUp'), Math.max(0, ends));
    return () => clearTimeout(timer);
  }, [connection, session, fail]);

  // The Session Intelligence panel, and the facts the engineer gets when they change (at most every interval). While
  // connected, the radio desk: the decision engine's call to say, and what the driver said on the wheel's radio button
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let running = false;
    const poll = async () => {
      if (running) return;
      running = true;
      try {
        const token = tokenRef.current;
        const connected = Boolean(conversationRef.current && token);
        const at = Date.now();
        const t = talk.current;
        const response = connected
          ? await fetch('/api/voice/desk', {
              method: 'POST',
              cache: 'no-store',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                sessionId: token?.sessionId,
                conversation: {
                  driverTransmitting: transmittingRef.current,
                  engineerSpeaking: t.engineerSpeaking,
                  awaitingReply: t.awaitingReply,
                  driverAgoMs: t.lastDriverAt === null ? null : at - t.lastDriverAt,
                  engineerAgoMs: t.lastEngineerAt === null ? null : at - t.lastEngineerAt,
                },
              }),
            })
          : await fetch(profileLoaded.current ? '/api/voice/snapshot' : '/api/voice/snapshot?profile=1', { cache: 'no-store' });
        if (!response.ok) return;
        const answer = (await response.json()) as SnapshotAnswer;
        if (stopped) return;
        snapshotRef.current = answer;
        setSnapshot(answer);
        setDesk(answer.desk ?? null);
        if (answer.profileChoice !== undefined) {
          profileLoaded.current = true;
          setProfileChoice(answer.profileChoice);
        }
        const conversation = conversationRef.current;
        if (conversation && answer.desk) {
          for (const said of answer.desk.driverMessages) {
            try {
              conversation.sendUserMessage(said.text);
              talk.current.lastDriverAt = Date.now();
              setDriverTurns((n) => n + 1);
              setAwaitingReply(true);
              log('driver', said.text, 'collector');
            } catch {
              // The conversation is closing
            }
          }
          for (const call of answer.desk.calls) {
            if (sentCalls.current.has(call.id)) continue;
            sentCalls.current.add(call.id);
            try {
              conversation.sendUserMessage(call.text);
              proactivePending.current += 1;
            } catch {
              // The conversation is closing
            }
          }
        }
        const interval = (tokenRef.current?.contextIntervalSeconds ?? 15) * 1000;
        if (conversation && answer.digest !== lastDigest.current && Date.now() - lastContextAt.current >= interval) {
          lastDigest.current = answer.digest;
          lastContextAt.current = Date.now();
          try {
            conversation.sendContextualUpdate(answer.context);
          } catch {
            // Sent with the next change
          }
        }
      } catch {
        // Tried again on the next poll
      } finally {
        running = false;
      }
    };
    void poll();
    const timer = setInterval(poll, connection === 'connected' ? DESK_POLL_MS : SNAPSHOT_POLL_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [active, connection, log]);

  // The keep-alive: while nobody is talking, ElevenLabs' documented sendUserActivity resets the agent's turn timeout,
  // so a quiet driver isn't re-engaged ("are you there?") every few seconds. It makes no sound and starts no turn.
  useEffect(() => {
    if (connection !== 'connected') return;
    const timer = setInterval(() => {
      const conversation = conversationRef.current;
      if (!conversation || talk.current.engineerSpeaking || transmittingRef.current) return;
      try {
        conversation.sendUserActivity();
      } catch {
        // The conversation is closing
      }
    }, KEEP_ALIVE_MS);
    return () => clearInterval(timer);
  }, [connection]);

  // Visual Coaching in another tab hears that Live Radio is connected, and keeps its narration to captions meanwhile so
  // the engineer and the narration never speak together (src/lib/visualCoaching/radioBridge.ts)
  useEffect(() => {
    if (connection !== 'connected') return;
    announceRadio(true);
    const timer = setInterval(() => announceRadio(true), RADIO_PING_MS);
    return () => {
      clearInterval(timer);
      announceRadio(false);
    };
  }, [connection]);

  // The driver's communication profile (null: automatic, by the session type), saved on their account
  const [profileError, setProfileError] = useState(false);
  const chooseProfile = useCallback(async (profile: CommProfile | null) => {
    setProfileError(false);
    setProfileChoice(profile);
    try {
      const response = await fetch('/api/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ liveRadioProfile: profile }),
      });
      if (!response.ok) setProfileError(true);
    } catch {
      setProfileError(true);
    }
  }, []);

  // Audio levels each frame: the latency meter, the open mic's "transmitting" light
  useEffect(() => {
    if (connection !== 'connected') return;
    let frame = 0;
    let lastHeard = false;
    const tick = () => {
      const conversation = conversationRef.current;
      if (conversation) {
        const t = now();
        const input = conversation.getInputVolume();
        meter.current.input(input, t);
        const heard = input >= 0.04;
        if (heard !== lastHeard) {
          lastHeard = heard;
          setHearingVoice(heard);
        }
        const sample = meter.current.output(conversation.getOutputVolume(), t);
        if (sample !== null) {
          counters.current.unsent.push(sample);
          setLatencies((list) => [...list.slice(-199), sample]);
          attachLatency(sample);
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [attachLatency, connection]);
  // The page closes: end the session so its minutes stop counting
  useEffect(() => {
    const onHide = () => {
      if (!tokenRef.current) return;
      userEnded.current = true;
      void close('pageClosed');
    };
    window.addEventListener('pagehide', onHide);
    return () => {
      window.removeEventListener('pagehide', onHide);
      onHide();
    };
  }, [close]);

  // Push to talk
  const pressTalk = useCallback(() => {
    const conversation = conversationRef.current;
    if (!conversation || modeRef.current !== 'pushToTalk') return;
    if (pttTail.current) {
      clearTimeout(pttTail.current);
      pttTail.current = null;
    }
    conversation.setMicMuted(false);
    talk.current.lastDriverAt = Date.now();
    try {
      conversation.sendUserActivity();
    } catch {
      // Only a hint to the agent
    }
    audioComms.activate(DRIVER_SOURCE, AUDIO_PRIORITY.driverTransmitting);
    setTransmitting(true);
    newTurn();
  }, [newTurn]);

  const releaseTalk = useCallback(() => {
    if (modeRef.current !== 'pushToTalk' || pttTail.current) return;
    pttTail.current = setTimeout(() => {
      pttTail.current = null;
      conversationRef.current?.setMicMuted(true);
      audioComms.deactivate(DRIVER_SOURCE);
      setTransmitting(false);
      meter.current.turnEnded(now());
      setAwaitingReply(true);
    }, PTT_TAIL_MS);
  }, []);

  const setMode = useCallback((next: RadioMode) => {
    setModeState(next);
    modeRef.current = next;
    const conversation = conversationRef.current;
    if (conversation) conversation.setMicMuted(next === 'pushToTalk' || mutedRef.current);
    if (next === 'openMic') {
      audioComms.deactivate(DRIVER_SOURCE);
      setTransmitting(false);
    }
  }, []);

  const setMuted = useCallback((next: boolean) => {
    setMutedState(next);
    mutedRef.current = next;
    const conversation = conversationRef.current;
    if (conversation && modeRef.current === 'openMic') conversation.setMicMuted(next);
  }, []);

  const setVolume = useCallback(
    (next: number) => {
      volumeRef.current = next;
      setVolumeState(next);
      applyVolume();
    },
    [applyVolume]
  );

  // Silences the rest of the engineer's current reply in this browser. The SDK has no call that stops the agent
  // talking (it stops when the driver speaks over it), so the reply is muted here until it ends.
  const interrupt = useCallback(() => {
    if (!conversationRef.current || !engineerSpeaking) return;
    silencedTurn.current = true;
    counters.current.interruptions += 1;
    applyVolume();
    setInterrupted(true);
    setTimeout(() => setInterrupted(false), INTERRUPTED_SHOW_MS);
  }, [applyVolume, engineerSpeaking]);

  // A quick radio button, or Repeat: said to the engineer as text, which it answers like speech, with the same tools
  const say = useCallback(
    (text: string) => {
      const conversation = conversationRef.current;
      if (!conversation) return;
      const sentAt = now();
      try {
        conversation.sendUserMessage(text);
      } catch {
        return;
      }
      counters.current.turns += 1;
      talk.current.lastDriverAt = Date.now();
      setDriverTurns((n) => n + 1);
      newTurn();
      meter.current.turnEnded(sentAt, sentAt);
      setAwaitingReply(true);
      log('driver', text, 'quick');
    },
    [log, newTurn]
  );
  const repeat = useCallback(() => say(messagesRef.current.repeatSay), [say]);

  const chooseInput = useCallback(async (id: string) => {
    setInputId(id);
    inputIdRef.current = id;
    const conversation = conversationRef.current;
    if (conversation) await conversation.changeInputDevice({ inputDeviceId: id || undefined }).catch(() => {});
    if (conversation) conversation.setMicMuted(modeRef.current === 'pushToTalk' ? !pttTail.current && !transmittingRef.current : mutedRef.current);
  }, []);

  const chooseOutput = useCallback(async (id: string) => {
    setOutputId(id);
    outputIdRef.current = id;
    const conversation = conversationRef.current;
    if (conversation) await conversation.changeOutputDevice({ outputDeviceId: id || undefined }).catch(() => {});
  }, []);

  const state: RadioState = radioState({
    connection,
    openMic: mode === 'openMic',
    transmitting,
    muted,
    hearingVoice,
    engineerSpeaking,
    awaitingReply,
    retrieving: retrieving > 0,
    interrupted,
    monitoring: Boolean(snapshot?.snapshot.live),
    analyzing: Boolean(desk?.status.analyzing),
    waiting: (desk?.status.waiting ?? 0) > 0,
  });

  return {
    state,
    connection,
    error,
    mode,
    muted,
    volume,
    transcript,
    latencies,
    pingMs,
    onAirSince,
    session,
    snapshot,
    devices,
    inputId,
    outputId,
    engineerSpeaking,
    desk,
    driverTurns,
    chooseProfile,
    profileChoice,
    profileError,
    conversation: conversationRef,
    connect,
    disconnect,
    pressTalk,
    releaseTalk,
    setMode,
    setMuted,
    setVolume,
    interrupt,
    say,
    repeat,
    chooseInput,
    chooseOutput,
  };
}
