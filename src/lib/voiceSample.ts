// The Account page's Listen and Preview buttons fetch their voice sample before playing it, rather than handing the URL
// to an <audio> element, which can't read why a request was refused. A refusal (a rate limit, a membership level,
// an unconfirmed email address) gives the server's own message, and a 429 also opens the rate limit dialog
// (reportRateLimit). Browser only.
import { reportRateLimit } from './rateLimitClient';

export type VoiceSampleResult = { ok: true; response: Response; blob: Blob } | { ok: false; message: string };

export async function fetchVoiceSample(url: string, fallback: string): Promise<VoiceSampleResult> {
  let response: Response;
  try {
    response = await fetch(url);
  } catch {
    return { ok: false, message: fallback };
  }
  if (response.ok) return { ok: true, response, blob: await response.blob() };
  const data: unknown = await response.json().catch(() => null);
  reportRateLimit(response, data);
  const error = (data as { error?: unknown } | null)?.error;
  return { ok: false, message: typeof error === 'string' && error ? error : fallback };
}
