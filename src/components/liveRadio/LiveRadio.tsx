'use client';

import { useEffect, useMemo, useState } from 'react';
import { Mic, MicOff, PhoneOff, Radio, Repeat, Square, Volume2 } from 'lucide-react';
import { useLanguage } from '@/components/LanguageProvider';
import { clock, type RadioState } from '@/lib/liveRadio/radioClient';
import RadioComms from './RadioComms';
import RadioIntel from './RadioIntel';
import RadioObjective from './RadioObjective';
import RadioStats from './RadioStats';
import RadioTranscript from './RadioTranscript';
import RadioWaveform from './RadioWaveform';
import { useLiveRadio } from './useLiveRadio';

// The Live Racing page's Live Radio tab (docs/live-radio.md): two-way voice with the AI Race Engineer over WebRTC.
// Connection panel, real waveforms, push to talk (the button or the Space bar) or open mic, mute, interrupt, repeat,
// volume and devices, quick radio buttons, the session as the engineer sees it, and the radio log.

const QUICK = ['fuel', 'gapAhead', 'gapBehind', 'position', 'pace', 'lastLap', 'tires', 'pit', 'weather', 'losingTime', 'brakeBias', 'balance', 'repeat'] as const;

const STATE_COLORS: Record<RadioState, string> = {
  disconnected: 'bg-zinc-500',
  connecting: 'bg-amber-400 animate-pulse',
  standby: 'bg-emerald-600',
  listening: 'bg-emerald-400',
  transmitting: 'bg-red-500 animate-pulse',
  processing: 'bg-amber-400 animate-pulse',
  retrieving: 'bg-violet-400 animate-pulse',
  engineer: 'bg-sky-400 animate-pulse',
  interrupted: 'bg-orange-500',
  muted: 'bg-zinc-400',
  reconnecting: 'bg-amber-500 animate-pulse',
  error: 'bg-red-700',
  monitoring: 'bg-emerald-500',
  analyzing: 'bg-violet-400 animate-pulse',
  waitingOpportunity: 'bg-amber-300',
};

// Nearest-rank percentiles of the replies measured in this tab
function percentile(sorted: number[], p: number) {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

function isTyping(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName));
}

export default function LiveRadio({ active }: { active: boolean }) {
  const { t } = useLanguage();
  const text = t.liveRadio;
  const messages = useMemo(
    () => ({
      ...text.refusals,
      connected: text.transcript.connected,
      reconnected: text.transcript.reconnected,
      disconnected: text.transcript.disconnected,
      repeatSay: text.quick.repeat.say,
    }),
    [text]
  );
  const radio = useLiveRadio(messages, active);
  const connected = radio.connection === 'connected';
  const busy = radio.connection === 'connecting' || radio.connection === 'reconnecting';
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!radio.onAirSince && !radio.desk) return;
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [radio.onAirSince, radio.desk]);

  // Space bar: push to talk while the tab is shown and the driver isn't typing
  const { pressTalk, releaseTalk, mode } = radio;
  useEffect(() => {
    if (!active || !connected || mode !== 'pushToTalk') return;
    const down = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || isTyping(e.target)) return;
      e.preventDefault();
      if (!e.repeat) pressTalk();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || isTyping(e.target)) return;
      e.preventDefault();
      releaseTalk();
    };
    const blur = () => releaseTalk();
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, [active, connected, mode, pressTalk, releaseTalk]);

  const stats = useMemo(() => {
    if (!radio.latencies.length) return null;
    const sorted = [...radio.latencies].sort((a, b) => a - b);
    return {
      last: radio.latencies[radio.latencies.length - 1],
      mean: Math.round(sorted.reduce((a, b) => a + b, 0) / sorted.length),
      median: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      p99: percentile(sorted, 99),
    };
  }, [radio.latencies]);

  const p = text.panel;
  const onAir = radio.onAirSince ? Math.max(0, (nowMs - radio.onAirSince) / 1000) : null;
  const sessionLeft = radio.session && connected ? Math.max(0, radio.session.maxSeconds - (nowMs - radio.session.startedAt) / 1000) : null;
  const monthLeft = radio.session?.remainingSeconds ?? null;

  const row = (label: string, value: string) => (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-mono tabular-nums text-foreground">{value}</span>
    </div>
  );

  const button = 'inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-40';

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-border bg-card p-4">
        <div className="flex flex-wrap items-center gap-3">
          <Radio className="text-primary" size={22} aria-hidden />
          <div className="mr-auto">
            <h2 className="text-xl font-bold text-foreground">{text.title}</h2>
            <p className="text-sm text-muted-foreground">{text.subtitle}</p>
          </div>
          <div className="flex items-center gap-2 rounded-full border border-border bg-background px-3 py-1.5" role="status" aria-live="polite">
            <span className={`h-3 w-3 rounded-full ${STATE_COLORS[radio.state]}`} aria-hidden />
            <span className="text-sm font-bold uppercase tracking-wider text-foreground">{text.states[radio.state]}</span>
          </div>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">{text.intro}</p>
        <p className="mt-1 text-xs text-muted-foreground">{text.privacy}</p>
        {radio.error && <p className="mt-3 rounded-md border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-500">{radio.error}</p>}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)_minmax(0,22rem)]">
        {/* Connection panel and controls */}
        <section className="space-y-4 rounded-xl border border-border bg-card p-4">
          <h3 className="text-sm font-bold uppercase tracking-widest text-foreground">{p.connection}</h3>
          <div className="space-y-1.5">
            {row(p.engineer, connected ? p.engineerOnline : p.engineerOffline)}
            {row(p.mode, text.modes[radio.mode])}
            {row(p.quality, radio.pingMs !== null ? p.qualityValue.replace('{ms}', String(radio.pingMs)) : connected ? p.qualityUnknown : '—')}
            {row(p.duration, onAir !== null ? clock(onAir) : '—')}
            {row(p.latency, stats ? `${stats.last} ms` : '—')}
            {row(p.averageLatency, stats ? `${stats.mean} ms` : '—')}
            {stats && (
              <p className="text-right font-mono text-xs text-muted-foreground">
                {p.latencyStats.replace('{median}', String(stats.median)).replace('{p95}', String(stats.p95)).replace('{p99}', String(stats.p99))}
              </p>
            )}
            {row(
              p.usage,
              radio.session
                ? radio.session.monthlySeconds === null
                  ? p.usageUnlimited
                  : p.usageLeft.replace('{left}', String(Math.floor((monthLeft ?? 0) / 60))).replace('{total}', String(Math.round(radio.session.monthlySeconds / 60)))
                : '—'
            )}
            {sessionLeft !== null && row(p.sessionLeft.replace('{time}', ''), clock(sessionLeft))}
          </div>

          {!connected ? (
            <button type="button" onClick={radio.connect} disabled={busy} className={`${button} w-full bg-primary py-3 text-primary-foreground hover:bg-primary-strong`}>
              <Radio size={18} aria-hidden />
              {busy ? text.states[radio.state] : text.controls.connect}
            </button>
          ) : (
            <button type="button" onClick={() => void radio.disconnect()} className={`${button} w-full border border-border bg-background text-foreground hover:bg-secondary`}>
              <PhoneOff size={18} aria-hidden />
              {text.controls.disconnect}
            </button>
          )}

          <fieldset className="space-y-1">
            <legend className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{p.mode}</legend>
            <div className="flex overflow-hidden rounded-md border border-border text-sm">
              {(['pushToTalk', 'openMic'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => radio.setMode(m)}
                  className={`flex-1 px-3 py-1.5 font-semibold ${radio.mode === m ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                >
                  {text.modes[m]}
                </button>
              ))}
            </div>
          </fieldset>

          {radio.mode === 'pushToTalk' ? (
            <button
              type="button"
              disabled={!connected}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                radio.pressTalk();
              }}
              onPointerUp={radio.releaseTalk}
              onPointerCancel={radio.releaseTalk}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                  e.preventDefault();
                  e.stopPropagation();
                  radio.pressTalk();
                }
              }}
              onKeyUp={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  radio.releaseTalk();
                }
              }}
              className={`${button} w-full touch-none select-none py-6 text-base ${
                radio.state === 'transmitting' ? 'bg-red-600 text-white' : 'bg-secondary text-foreground hover:bg-secondary/80'
              }`}
              title={text.controls.talkHint}
            >
              <Mic size={20} aria-hidden />
              {radio.state === 'transmitting' ? text.controls.talking : text.controls.talk}
            </button>
          ) : (
            <button
              type="button"
              disabled={!connected}
              onClick={() => radio.setMuted(!radio.muted)}
              className={`${button} w-full py-4 ${radio.muted ? 'bg-zinc-600 text-white' : 'bg-secondary text-foreground hover:bg-secondary/80'}`}
            >
              {radio.muted ? <MicOff size={18} aria-hidden /> : <Mic size={18} aria-hidden />}
              {radio.muted ? text.controls.unmute : text.controls.mute}
            </button>
          )}
          <p className="text-xs text-muted-foreground">{radio.mode === 'pushToTalk' ? text.controls.talkHint : ''}</p>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={!connected || !radio.engineerSpeaking}
              onClick={radio.interrupt}
              title={text.controls.interruptHint}
              className={`${button} border border-border bg-background text-foreground hover:bg-secondary`}
            >
              <Square size={16} aria-hidden />
              {text.controls.interrupt}
            </button>
            <button type="button" disabled={!connected} onClick={radio.repeat} className={`${button} border border-border bg-background text-foreground hover:bg-secondary`}>
              <Repeat size={16} aria-hidden />
              {text.controls.repeat}
            </button>
          </div>

          <label className="block space-y-1">
            <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
              <Volume2 size={14} aria-hidden />
              {text.controls.volume}
            </span>
            <input type="range" min={0} max={1} step={0.05} value={radio.volume} onChange={(e) => radio.setVolume(Number(e.target.value))} className="w-full accent-primary" />
          </label>

          <label className="block space-y-1">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{p.microphone}</span>
            <select
              value={radio.inputId}
              onChange={(e) => void radio.chooseInput(e.target.value)}
              className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground"
            >
              <option value="">{p.defaultDevice}</option>
              {radio.devices.inputs.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || d.deviceId.slice(0, 8)}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{p.output}</span>
            {radio.devices.outputSelectable ? (
              <select
                value={radio.outputId}
                onChange={(e) => void radio.chooseOutput(e.target.value)}
                className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm text-foreground"
              >
                <option value="">{p.defaultDevice}</option>
                {radio.devices.outputs.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>
                    {d.label || d.deviceId.slice(0, 8)}
                  </option>
                ))}
              </select>
            ) : (
              <p className="text-sm text-muted-foreground">{p.outputUnsupported}</p>
            )}
          </label>
        </section>

        {/* Waveforms, quick radio and the log */}
        <div className="flex min-w-0 flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <RadioWaveform conversation={radio.conversation} source="input" label={text.waveform.driver} color="#ef4444" live={connected} />
            <RadioWaveform conversation={radio.conversation} source="output" label={text.waveform.engineer} color="#38bdf8" live={connected} />
          </div>
          <section className="rounded-xl border border-border bg-card p-4">
            <h3 className="text-sm font-bold uppercase tracking-widest text-foreground">{text.quick.title}</h3>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
              {QUICK.map((key) => (
                <button
                  key={key}
                  type="button"
                  disabled={!connected}
                  onClick={() => radio.say(text.quick[key].say)}
                  data-track={`liveRadio.quick.${key}`}
                  className={`${button} border border-border bg-background text-left text-foreground hover:border-primary hover:bg-secondary`}
                >
                  {text.quick[key].label}
                </button>
              ))}
            </div>
          </section>
          <RadioTranscript text={text} entries={radio.transcript} />
        </div>

        <div className="flex min-w-0 flex-col gap-4">
          <RadioComms text={text} status={radio.desk?.status ?? null} choice={radio.profileChoice} onChoose={(p) => void radio.chooseProfile(p)} saveFailed={radio.profileError} />
          <RadioObjective text={text} objective={radio.desk?.objective ?? null} />
          <RadioIntel text={text} snapshot={radio.snapshot?.snapshot ?? null} driverName={radio.snapshot?.driverName ?? null} />
          <RadioStats text={text} stats={radio.desk?.stats ?? null} driverTurns={radio.driverTurns} averageLatency={stats?.mean ?? null} now={nowMs} />
        </div>
      </div>
    </div>
  );
}
