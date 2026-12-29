// Realtime ElevenLabs dictation, adapted from TalkNinja. Only submitted questions are stored.
// Mono. Echo cancellation keeps the page's own voices (the speaker buttons) out, and gain control evens out quiet
// microphones. The browser's noise suppression is off: it clips the soft consonants (s, f, h, t) and tone contours
// that speech recognition needs, and Scribe handles background noise better on its own.
const MIC_CONSTRAINTS: MediaStreamConstraints = {
  audio: { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: true },
};

// Opens the microphone (the browser asks for permission the first time).
export function openMicrophone(): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return Promise.reject(new Error('unsupported'));
  }
  return navigator.mediaDevices.getUserMedia(MIC_CONSTRAINTS);
}

export function closeMicrophone(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((track) => track.stop());
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

const SCRIBE_ERRORS = new Set([
  'error', 'auth_error', 'quota_exceeded', 'commit_throttled', 'unaccepted_terms', 'rate_limited', 'queue_overflow',
  'resource_exhausted', 'session_time_limit_exceeded', 'input_error', 'invalid_request', 'chunk_size_exceeded',
  'insufficient_audio_activity', 'transcriber_error',
]);

export interface ScribeHandlers {
  // The text of the part not yet committed (changes as more is heard); '' when there is none
  onPartial: (text: string) => void;
  // A finished piece of the transcript
  onCommitted: (text: string) => void;
  onError: () => void;
}

export interface ScribeRecognizer {
  // Ends a preRollChunks capture: from here on everything said is kept until connect()
  arm: () => void;
  // Opens the session at `url` (from /api/ai-coach/voice) and sends what's been captured so far
  connect: (url: string) => void;
  // Sends what's left, commits, and resolves once the final transcript arrives (or after `finalWaitMs`, default 3 s).
  // Called before the session has started, it waits for it first, so a quick attempt still gets transcribed.
  finish: (finalWaitMs?: number) => Promise<void>;
  // Stops at once, without waiting for a transcript
  abort: () => void;
}

const CHUNK_SAMPLES = 1600; // 100 ms at 16 kHz
// Scribe is asked to commit at least this often, so a long attempt never holds too much uncommitted audio
const MAX_UNCOMMITTED_SAMPLES = 16_000 * 20;
// Less than this much uncommitted audio at the end (0.3 s) means no transcript is coming
const MIN_TRANSCRIBED_SAMPLES = 4_800;
const CONNECT_TIMEOUT_MS = 8_000;
const FINAL_TRANSCRIPT_TIMEOUT_MS = 3_000;
// Audio kept while the session opens (12 s); anything older is dropped
const MAX_PENDING_CHUNKS = 120;

// Starts capturing `stream` (from openMicrophone) straight away, resampled to `sampleRate`, and keeps it until
// connect() opens the Scribe session, so the driver can start speaking while the session is still being set up.
// `context` is an AudioContext created during the click on Speak, so the browser lets it run.
export async function startScribe(input: {
  sampleRate: number;
  context: AudioContext;
  stream: MediaStream;
  handlers: ScribeHandlers;
  automaticCommit?: boolean;
  // Keeps only this many 100 ms chunks until arm(), so a capture can wait for the driver to speak without holding what
  // was heard before
  preRollChunks?: number;
  // Each chunk as it's captured (16-bit), e.g. to hear whether the driver started speaking
  onChunk?: (pcm: Int16Array) => void;
}): Promise<ScribeRecognizer> {
  const { sampleRate, context, stream, handlers } = input;
  if (context.sampleRate < sampleRate || !context.audioWorklet) throw new Error('unsupported');

  await context.audioWorklet.addModule('/coach-pcm.js');
  if (context.state === 'suspended') await context.resume().catch(() => undefined);

  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, 'coach-pcm', {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    processorOptions: { targetRate: sampleRate, chunk: CHUNK_SAMPLES },
  });
  // Before going down to 16 kHz, everything above ~7 kHz is filtered out (a 4th-order Butterworth low-pass: two
  // biquads, whose Q is in dB). Without it, the hiss of "s", "sh" and "ch" folds back into the speech band as noise.
  const filters: BiquadFilterNode[] = [];
  if (context.sampleRate > sampleRate * 1.01) {
    for (const qDb of [-5.33, 2.32]) {
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = sampleRate * 0.45;
      filter.Q.value = qDb;
      filters.push(filter);
    }
  }
  // A silent output keeps the worklet running in every browser; nothing is played
  const mute = context.createGain();
  mute.gain.value = 0;
  let chain: AudioNode = source;
  for (const filter of filters) chain = chain.connect(filter);
  chain.connect(node).connect(mute).connect(context.destination);

  let socket: WebSocket | null = null;
  // Audio from before the session started is kept and sent once it has, so the first word isn't lost
  const pending: { audio: string; samples: number; last: boolean }[] = [];
  let keep = input.preRollChunks ?? MAX_PENDING_CHUNKS;
  let started = false;
  let closed = false;
  let failed = false;
  let uncommitted = 0; // samples sent since the last commit
  let partial = '';
  let finishing: Promise<void> | null = null;
  let resolveFinal: (() => void) | null = null;
  let connectTimer: number | undefined;
  let finalWait = FINAL_TRANSCRIPT_TIMEOUT_MS;

  const transmit = (audio: string, samples: number, last: boolean) => {
    uncommitted += samples;
    const pendingSamples = uncommitted;
    // The final chunk commits; so does a long stretch without one
    const commit = last || (!input.automaticCommit && uncommitted >= MAX_UNCOMMITTED_SAMPLES);
    if (commit) uncommitted = 0;
    if (socket?.readyState !== WebSocket.OPEN) return fail();
    socket.send(JSON.stringify({ message_type: 'input_audio_chunk', audio_base_64: audio, commit, sample_rate: sampleRate }));
    if (last) {
      // Nothing (or almost nothing) uncommitted means no transcript is coming
      const waiting = partial || pendingSamples >= MIN_TRANSCRIBED_SAMPLES;
      window.setTimeout(() => resolveFinal?.(), waiting ? finalWait : Math.min(600, finalWait));
    }
  };

  const cleanUp = () => {
    if (closed) return;
    closed = true;
    window.clearTimeout(connectTimer);
    node.port.onmessage = null;
    try {
      source.disconnect();
      for (const filter of filters) filter.disconnect();
      node.disconnect();
      mute.disconnect();
    } catch {
      // Already disconnected
    }
    if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) socket.close();
    resolveFinal?.();
  };

  const fail = () => {
    if (failed || closed) return;
    failed = true;
    handlers.onError();
    cleanUp();
  };

  node.port.onmessage = (event: MessageEvent<{ pcm: ArrayBuffer; last: boolean }>) => {
    const { pcm, last } = event.data;
    const samples = pcm.byteLength / 2;
    if (closed || (samples === 0 && !last)) return;
    input.onChunk?.(new Int16Array(pcm));
    const audio = toBase64(pcm);
    if (!started) {
      pending.push({ audio, samples, last });
      while (pending.length > keep) pending.shift();
      return;
    }
    transmit(audio, samples, last);
  };

  const onMessage = (event: MessageEvent) => {
    if (closed) return;
    let message: { message_type?: string; text?: string; error?: string };
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    const type = message.message_type ?? '';
    if (type === 'session_started') {
      started = true;
      window.clearTimeout(connectTimer);
      for (const chunk of pending.splice(0)) transmit(chunk.audio, chunk.samples, chunk.last);
    } else if (type === 'partial_transcript') {
      partial = (message.text ?? '').trim();
      handlers.onPartial(partial);
    } else if (type === 'committed_transcript') {
      const text = (message.text ?? '').trim();
      partial = '';
      handlers.onPartial('');
      if (text) handlers.onCommitted(text);
      // Once finishing, the commit we asked for has arrived
      if (finishing) resolveFinal?.();
    } else if (type === 'insufficient_audio_activity') {
      // Nothing was said: not a failure, the attempt just ends with nothing heard
      if (finishing) resolveFinal?.();
    } else if (SCRIBE_ERRORS.has(type)) {
      fail();
    }
  };

  return {
    arm() {
      keep = MAX_PENDING_CHUNKS;
    },
    connect(url: string) {
      if (closed || socket) return;
      socket = new WebSocket(url);
      socket.onmessage = onMessage;
      socket.onerror = () => fail();
      socket.onclose = () => {
        if (!closed && !finishing) fail();
        else resolveFinal?.();
      };
      connectTimer = window.setTimeout(() => {
        if (!started) fail();
      }, CONNECT_TIMEOUT_MS);
    },
    finish(finalWaitMs?: number) {
      if (finishing) return finishing;
      if (finalWaitMs !== undefined) finalWait = finalWaitMs;
      finishing = new Promise<void>((resolve) => {
        if (closed) {
          resolve();
          return;
        }
        resolveFinal = resolve;
        // The last chunk commits (kept until the session starts, if it hasn't yet)
        node.port.postMessage('flush');
        // Never wait forever
        window.setTimeout(resolve, (started ? 0 : CONNECT_TIMEOUT_MS) + finalWait + 1000);
      }).then(cleanUp);
      return finishing;
    },
    abort() {
      finishing ??= Promise.resolve();
      cleanUp();
    },
  };
}
