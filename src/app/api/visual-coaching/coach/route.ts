import { NextResponse } from 'next/server';
import { getCoachVoice, synthesizeSpeech, withPronunciations } from '@/lib/coachVoice';
import { LANGUAGE_LOCALES } from '@/lib/i18n/languages';
import { readEngineerSnapshot } from '@/lib/liveRacing';
import { aiRateLimit, type AiRateLimit } from '@/lib/rateLimits';
import { readJsonLimited } from '@/lib/requestBody';
import { getEnableAiFeatures } from '@/lib/siteSettings';
import { coachAnswer } from '@/lib/visualCoaching/coach';
import type { OfferedLesson } from '@/lib/visualCoaching/coachRules';
import {
  generatedKey, lessonKey, MAX_MESSAGE_LENGTH, quickCommands, validateCommands, type CoachCommand, type CommandContext,
} from '@/lib/visualCoaching/commands';
import { fill, formatters } from '@/lib/visualCoaching/format';
import { listGeneratedLessons } from '@/lib/visualCoaching/generatedLessons';
import { DEFAULT_TRACK_KEY, recommendedLessons } from '@/lib/visualCoaching/lessonSource';
import { narratedLesson, planNarration } from '@/lib/visualCoaching/narrationStore';
import type { LessonPayload } from '@/lib/visualCoaching/payload';
import { PLAYBACK_RATES } from '@/lib/visualCoaching/timeline';
import { cleanCar, cleanTrackKey, refusalResponse, visualCoachingViewer } from '../guard';
import { lessonFromSource } from '../source';

// Conversational Visual Coaching (docs/visual-coaching.md, Phase 5): the driver's question or request about a lesson,
// typed, spoken (coach/voice turns speech into text first) or passed on from Live Radio, answered with what to say and
// the page commands to run (src/lib/visualCoaching/commands.ts).
//
// Body: { message, via: 'page' | 'radio', speak, track, car, lesson: { source, narrated, ms, rate, playing } | null }.
// The lesson is named by its source and rebuilt here (retimed to its narration when the page plays it narrated, so the
// position means the same thing); nothing about it is taken from the page but where it is and how it's playing.
//
// Short requests ("pause", "slower", "replay that") are recognized without the AI and cost nothing. Anything else is
// the Coach (AI feature visualCoachingCoach, rate limited, one unit, plus one when its reply is spoken in the coach
// voice), needing Enable AI Features. Commands are validated against the lesson and the lessons offered, and nothing
// that plays or opens a lesson runs while the driver is out on track.
export async function POST(request: Request) {
  const ctx = await visualCoachingViewer();
  if (!ctx) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  // Not in the member's level: no Coach at all, not even the quick playback requests
  if (!ctx.entitlement.coach) return NextResponse.json({ error: ctx.text.limits.notIncluded, reason: 'notIncluded', visualCoachingLimit: true }, { status: 403 });
  const body = (await readJsonLimited(request, 4096).catch(() => null)) as Record<string, unknown> | null;
  const message = typeof body?.message === 'string' ? body.message.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim() : '';
  if (!body || !message || message.length > MAX_MESSAGE_LENGTH) return NextResponse.json({ error: 'Bad request' }, { status: 400 });
  const via = body.via === 'radio' ? 'radio' : 'page';
  const speak = body.speak === true && via === 'page';
  const text = ctx.text.coach;

  // The lesson open, rebuilt
  const lessonIn = (typeof body.lesson === 'object' && body.lesson !== null ? body.lesson : null) as Record<string, unknown> | null;
  let payload: LessonPayload | null = null;
  if (lessonIn) {
    const built = await lessonFromSource(ctx, lessonIn.source);
    if (built instanceof NextResponse) return built;
    payload = built;
    if (lessonIn.narrated === true) {
      try {
        payload = { ...payload, definition: narratedLesson(payload, await planNarration(ctx.user.id, payload, ctx.language)).definition };
      } catch (error) {
        console.error('Visual Coaching Coach: the narrated timing could not be read:', error instanceof Error ? error.message : error);
      }
    }
  }
  const rate = (PLAYBACK_RATES as readonly number[]).includes(Number(lessonIn?.rate)) ? Number(lessonIn?.rate) : 1;
  const ms = payload ? Math.min(Math.max(Number(lessonIn?.ms) || 0, 0), payload.definition.durationMs) : 0;
  const playing = lessonIn?.playing === true;

  // Out on track: live, and not on pit road (the lessons are for reviewing a session)
  const live = readEngineerSnapshot(ctx.user.id)?.update;
  const driving = Boolean(live?.onTrack && live.onPitRoad !== true);
  const aiEnabled = await getEnableAiFeatures();
  const lessonContext = payload ? { chapters: payload.definition.chapters.map((c) => c.id), charts: payload.definition.charts } : null;

  // A short request: no AI
  const quick = quickCommands(message, ctx.language, { lesson: payload !== null, rate });
  if (quick) {
    const { commands, rejected } = validateCommands(quick.commands, { lesson: lessonContext, lessons: new Set(), areas: new Set(), aiEnabled, driving });
    const reply = rejected.some((r) => r.reason === 'driving') ? text.driving : fill(text.quick[quick.kind], { rate });
    return answer({ reply, commands, audio: null, handled: 'quick' });
  }
  if (!aiEnabled) return answer({ reply: text.aiOff, commands: [], audio: null, handled: 'none' });

  // The lessons offered for the lesson's (or the page's) track and car
  const trackKey = payload ? payload.definition.track.key : cleanTrackKey(typeof body.track === 'string' ? body.track : null, DEFAULT_TRACK_KEY);
  const car = payload ? payload.definition.car : cleanCar(typeof body.car === 'string' ? body.car : null);
  let limit: AiRateLimit | null = null;
  try {
    const [offered, generated] = await Promise.all([
      recommendedLessons(ctx.viewer, { trackKey, car }, ctx.text, ctx.units, ctx.language),
      listGeneratedLessons(ctx.user.id, { trackKey, car }),
    ]);
    const lessons: OfferedLesson[] = offered.library.map((c) => ({
      key: lessonKey(c.areaIndex, c.template),
      areaIndex: c.areaIndex,
      areaName: c.areaName,
      template: c.template,
      title: c.title,
      recommended: c.recommended,
      deltaSeconds: c.deltaSeconds,
      generated: false,
    }));
    for (const g of generated) {
      if (g.status !== 'ready' || !g.template || !g.title) continue;
      const card = offered.library.find((c) => c.areaIndex === g.areaIndex);
      lessons.push({ key: generatedKey(g.id), areaIndex: g.areaIndex, areaName: g.areaName, template: g.template, title: g.title, recommended: false, deltaSeconds: card?.deltaSeconds ?? null, generated: true });
    }
    const areas = new Map<number, string>();
    for (const c of offered.library) areas.set(c.areaIndex, c.areaName);
    if (payload) areas.set(areaIndexOf(payload, offered.library) ?? -1, payload.definition.area.name);
    areas.delete(-1);
    const context: CommandContext = { lesson: lessonContext, lessons: new Set(lessons.map((l) => l.key)), areas: new Set(areas.keys()), aiEnabled, driving };

    // The monthly cost limit (the quick requests above cost nothing and carry on)
    const refused = await refusalResponse(ctx, 'coach');
    if (refused) return refused;
    limit = await aiRateLimit(request, 'visualCoachingCoach', ctx.user, speak ? 2 : 1);
    if (limit.response) return limit.response;
    const result = await limit.track(() =>
      coachAnswer({
        message,
        language: ctx.language,
        context,
        track: offered.track?.name ?? payload?.definition.track.name ?? trackKey,
        car: car ?? '',
        areas: [...areas].map(([index, name]) => ({ index, name })).sort((a, b) => a.index - b.index),
        lessons,
        lesson: payload ? { definition: payload.definition, evidence: payload.evidence, ms, rate, playing } : null,
        driving,
        aiEnabled,
        formatters: formatters(ctx.units, LANGUAGE_LOCALES[ctx.language]),
      })
    );
    const reply =
      result.reply ??
      (result.rejected.some((r) => r.reason === 'driving') ? text.driving : result.commands.length > 0 ? text.fallback : text.cantAnswer);
    let audio: string | null = null;
    if (speak) {
      try {
        const { voice, spanishAccent, pronunciations } = await getCoachVoice(ctx.user.id);
        audio = (await synthesizeSpeech(withPronunciations(reply, pronunciations), voice, ctx.language, spanishAccent, 'raceCoach', 'mp3')).toString('base64');
      } catch (error) {
        console.error('Visual Coaching Coach speech error:', error instanceof Error ? error.message : error);
      }
    }
    return answer({ reply, commands: result.commands, audio, handled: 'ai' });
  } catch (error) {
    console.error('Visual Coaching Coach error:', error instanceof Error ? error.message : error);
    await limit?.refund();
    return NextResponse.json({ error: text.failed }, { status: 502 });
  }
}

// The open lesson's corner: the library card with its corner's name (a lesson is always one of them)
function areaIndexOf(payload: LessonPayload, library: { areaIndex: number; areaName: string }[]): number | null {
  return library.find((c) => c.areaName === payload.definition.area.name)?.areaIndex ?? null;
}

function answer(body: { reply: string; commands: CoachCommand[]; audio: string | null; handled: 'quick' | 'ai' | 'none' }) {
  return NextResponse.json(body, { headers: { 'Cache-Control': 'private, no-store' } });
}
