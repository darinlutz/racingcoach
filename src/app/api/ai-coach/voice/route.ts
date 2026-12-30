import { NextResponse } from 'next/server';
import { getCoachVoice, getEngineerVoices, synthesizeSpeech } from '@/lib/coachVoice';
import { query } from '@/lib/db';
import type { Language } from '@/lib/i18n/languages';
import { assertMeteredServicesOn } from '@/lib/meteredServices';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { conversationParts } from '@/lib/readAloud';
import { readJsonLimited } from '@/lib/requestBody';
import { canUseExpertLaps, canUseInCarCoach } from '@/lib/roles';
import { getCurrentUser } from '@/lib/session';
import type { ProposalSummary } from '@/lib/setups';
import { keyLabel } from '@/lib/setupYaml';
import { getEnableAiFeatures } from '@/lib/siteSettings';

const codes = { en: 'eng', pt: 'por', es: 'spa', de: 'deu', fr: 'fra', it: 'ita' };

async function dictation(language: Language, conversation: boolean) {
  await assertMeteredServicesOn();
  const key = process.env.ELEVENLABS_API_KEY || process.env.ELEVEN_LABS_API_KEY;
  if (!key) throw new Error('Missing Scribe configuration');
  const res = await fetch('https://api.elevenlabs.io/v1/single-use-token/realtime_scribe?max_session_duration_seconds=60', {
    method: 'POST', headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error('Scribe unavailable');
  const { token } = await res.json();
  if (!token || typeof token !== 'string') throw new Error('Missing Scribe token');
  const params = new URLSearchParams({
    token, language_code: codes[language], model_id: process.env.ELEVENLABS_SCRIBE_MODEL_ID || 'scribe_v3_live',
    audio_format: 'pcm_16000', commit_strategy: conversation ? 'vad' : 'manual',
  });
  if (conversation) params.set('vad_silence_threshold_secs', '1.2');
  if (process.env.ELEVENLABS_SCRIBE_ZERO_RETENTION === 'true') params.set('enable_logging', 'false');
  return NextResponse.json({ url: `wss://api.elevenlabs.io/v1/speech-to-text/realtime?${params}` }, { headers: { 'Cache-Control': 'no-store' } });
}

// Speak only saved responses belonging to this account. Split long answers for the providers' input limits.
async function answerText(userId: number, id: number, engineer: boolean) {
  if (!engineer) {
    const [row] = await query<{ answer: string }>('SELECT answer FROM racingcoach."CoachQuestions" WHERE user_id = $1 AND id = $2', [userId, id]);
    return row?.answer;
  }
  const [row] = await query<Pick<ProposalSummary, 'answer' | 'changes'>>(
    'SELECT answer, changes FROM racingcoach."SetupProposals" WHERE user_id = $1 AND id = $2', [userId, id]);
  if (!row) return;
  const a = row.answer;
  return [a.summary, ...a.findings, ...a.hypotheses, ...a.recommendations,
    ...row.changes.map(c => `${keyLabel(c.path.split('.').at(-1)!)}: ${c.current} → ${c.proposed}. ${c.reason} ${c.expectedEffect}`),
  ].join('\n');
}

export async function POST(request: Request) {
  const user = await getCurrentUser();
  if (!user) return new NextResponse(null, { status: 401 });
  const body = await readJsonLimited(request, 1024).catch(() => null);
  const engineer = body?.speaker === 'setupEngineer';
  if (!engineer && body?.speaker !== 'raceCoach') return new NextResponse(null, { status: 400 });
  if (!(engineer ? canUseInCarCoach(user) : canUseExpertLaps(user)) || !(await getEnableAiFeatures())) {
    return new NextResponse(null, { status: 403 });
  }
  let limit: AiRateLimit | null = null;
  try {
    if (body.dictate === true) {
      limit = await aiRateLimit(request, 'driverRadio', user);
      if (limit.response) return limit.response;
      return await dictation(user.preferredLanguage, !engineer && body.conversation === true);
    }
    const { id, part } = body;
    if (!Number.isSafeInteger(id) || id < 1 || !Number.isSafeInteger(part) || part < 0) return new NextResponse(null, { status: 400 });
    const text = await answerText(user.id, id, engineer);
    const parts = text && body.conversation === true ? conversationParts(text) : text?.match(/[\s\S]{1,1200}(?:\s|$)|[\s\S]{1,1200}/gu);
    if (!parts?.[part]) return new NextResponse(null, { status: 404 });
    limit = await aiRateLimit(request, 'speech', user);
    if (limit.response) return limit.response;
    const settings = await getCoachVoice(user.id);
    const voice = engineer ? (await getEngineerVoices(user.id)).setupEngineer : settings.voice;
    const audio = await synthesizeSpeech(parts[part], voice, user.preferredLanguage, settings.spanishAccent, body.speaker, 'mp3');
    return new NextResponse(new Uint8Array(audio), { headers: {
      'Content-Type': 'audio/mpeg', 'Cache-Control': 'private, no-store', 'X-More-Audio': String(part + 1 < parts.length),
    } });
  } catch (error) {
    console.error('AI Coach voice error:', error);
    await limit?.refund();
    return new NextResponse(null, { status: 502 });
  }
}
