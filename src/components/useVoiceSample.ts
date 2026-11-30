'use client';

import { useEffect, useRef, useState } from 'react';
import { fetchVoiceSample } from '@/lib/voiceSample';

// The Account page's Listen buttons (Coach voice, Setup Engineer and Race Strategist, Race Announcers): fetches a voice
// sample and plays it, one at a time. play() answers null once it plays, or the message to show: the server's own
// reason when it refused (e.g. the member's AI limit reached, which also opens the rate limit dialog), else fallback
export function useVoiceSample() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const objectUrl = useRef<string | null>(null);
  const [loading, setLoading] = useState(false);

  const stop = () => {
    audio.current?.pause();
    audio.current = null;
    if (objectUrl.current) URL.revokeObjectURL(objectUrl.current);
    objectUrl.current = null;
  };
  useEffect(() => stop, []);

  const play = async (url: string, fallback: string): Promise<string | null> => {
    stop();
    setLoading(true);
    try {
      const result = await fetchVoiceSample(url, fallback);
      if (!result.ok) return result.message;
      const src = URL.createObjectURL(result.blob);
      objectUrl.current = src;
      const sample = new Audio(src);
      audio.current = sample;
      await sample.play();
      return null;
    } catch {
      return fallback;
    } finally {
      setLoading(false);
    }
  };

  return { play, loading };
}
