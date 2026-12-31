'use client';

import { useRef, useState } from 'react';

// Plays a video from the site's address for it (/api/race-director/videos/[id]/file or /api/watch/[token]/file), which
// redirects to private storage for a limited time. When that runs out in the middle, it's asked for once more and carries
// on from the same place; `error` is shown if that fails too.
export default function VideoPlayer({ src, label, error, width, height, autoPlay = false }: { src: string; label: string; error: string; width: number; height: number; autoPlay?: boolean }) {
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const from = useRef<{ time: number; playing: boolean } | null>(null);
  // Where it last failed: failing again without having got any further is a real failure
  const failedAt = useRef(-1);
  return (
    <div>
      <video
        key={attempt}
        src={attempt === 0 ? src : `${src}?again=${attempt}`}
        controls
        playsInline
        preload="metadata"
        autoPlay={autoPlay}
        aria-label={label}
        className="mx-auto max-h-[75vh] max-w-full rounded-lg bg-black"
        style={{ aspectRatio: `${width} / ${height}`, width: height > width ? `min(100%, ${(75 * width) / height}vh)` : '100%' }}
        onLoadedMetadata={(e) => {
          if (!from.current) return;
          e.currentTarget.currentTime = from.current.time;
          if (from.current.playing) void e.currentTarget.play().catch(() => {});
          from.current = null;
        }}
        onError={(e) => {
          const time = from.current?.time ?? e.currentTarget.currentTime;
          if (time <= failedAt.current) return setFailed(true);
          from.current = { time, playing: from.current?.playing ?? !e.currentTarget.paused };
          failedAt.current = time;
          setAttempt((n) => n + 1);
        }}
      />
      {failed && <p role="alert" className="mt-2 text-sm text-bad-text">{error}</p>}
    </div>
  );
}
