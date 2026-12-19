'use client';

import { useEffect, useRef, type RefObject } from 'react';
import type { VoiceConversation } from '@elevenlabs/react';

// One of the Live Radio tab's two waveforms: the driver's microphone or the engineer's voice, drawn each frame from the
// conversation's own frequency data (the SDK's analysers on the real audio, 100-8000 Hz). Disconnected, or silent, it's
// a flat line: nothing is ever drawn that wasn't heard.
export default function RadioWaveform({
  conversation,
  source,
  label,
  color,
  live,
}: {
  conversation: RefObject<VoiceConversation | null>;
  source: 'input' | 'output';
  label: string;
  color: string;
  live: boolean;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d');
    if (!el || !ctx) return;
    let frame = 0;
    const draw = () => {
      const ratio = window.devicePixelRatio || 1;
      const width = el.clientWidth;
      const height = el.clientHeight;
      if (el.width !== Math.round(width * ratio) || el.height !== Math.round(height * ratio)) {
        el.width = Math.round(width * ratio);
        el.height = Math.round(height * ratio);
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
      ctx.clearRect(0, 0, width, height);
      const mid = height / 2;
      let data: Uint8Array | null = null;
      const c = live ? conversation.current : null;
      if (c) {
        try {
          data = source === 'input' ? c.getInputByteFrequencyData() : c.getOutputByteFrequencyData();
        } catch {
          data = null;
        }
      }
      ctx.fillStyle = color;
      const bars = 48;
      const gap = 2;
      const barWidth = Math.max(1, (width - gap * (bars - 1)) / bars);
      for (let i = 0; i < bars; i++) {
        let value = 0;
        if (data && data.length) {
          // Bars spread over the analyser's bins, the lower (voice) bins given more of them
          const from = Math.floor((i / bars) ** 1.6 * data.length);
          const to = Math.max(from + 1, Math.floor(((i + 1) / bars) ** 1.6 * data.length));
          let sum = 0;
          for (let j = from; j < to && j < data.length; j++) sum += data[j];
          value = sum / (to - from) / 255;
        }
        const h = Math.max(1.5, value * (height - 4));
        ctx.globalAlpha = value > 0.02 ? 0.95 : 0.35;
        ctx.fillRect(i * (barWidth + gap), mid - h / 2, barWidth, h);
      }
      ctx.globalAlpha = 1;
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [conversation, source, color, live]);

  return (
    <div className="rounded-lg border border-border bg-background/60 px-3 py-2">
      <div className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground">{label}</div>
      <canvas ref={canvas} className="mt-1 block h-14 w-full" aria-hidden />
    </div>
  );
}
