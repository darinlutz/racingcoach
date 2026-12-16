import type { AiModel } from '../aiModelList';
import type { Decision } from '../broadcastDirector';
import { synthesizeSpeech, type SpanishAccent } from '../coachVoice';
import type { Language } from '../i18n/languages';
import { getRaceAnnouncerSettings, linePlans, raceAnnouncerLines, ANNOUNCER_ROLES, type AnnouncerLine } from '../raceAnnouncer';
import { siteAiCall } from '../rateLimits';
import type { ReportEvent } from './desk';
import { describeReport } from './desk';
import { REPORTER_SCENARIOS, type ReporterScenario } from './scenarios';
import type { ReporterSettings } from './settings';
import { loadReporterVocabulary } from './store';
import { pickPhrases } from './vocabulary';

// The Trackside Reporter Testing Lab (Admin > Broadcast Intelligence > Trackside Reporter): one of REPORTER_SCENARIOS
// written by the RaceAnnouncer agent with the reporter, through the same plans, prompt and checks as a live broadcast,
// and, when asked, voiced in the Admin's own announcer voices. A site AI call (reporterLab); nothing is stored.

export type ReporterLabResult = {
  scenario: string;
  format: ReporterScenario['format'];
  headline: string;
  lines: (AnnouncerLine & { audio?: string })[];
  dropped: { speaker: string; reason: string }[];
  phrases: string[];
  model: string | null;
  ms: number;
};

export async function runReporterLab(input: {
  scenario: ReporterScenario;
  settings: ReporterSettings;
  language: Language;
  spanishAccent: SpanishAccent;
  userId: number;
  model?: AiModel;
  audio: boolean;
}): Promise<ReporterLabResult> {
  const { scenario, settings } = input;
  const event: ReportEvent = { type: 'report', ...scenario.report };
  const decision = {
    selected: { event, priority: event.priority, kind: 'report', cars: event.cars },
    related: [],
    intensity: event.priority <= 1 ? 4 : 3,
    colorIntensity: 3,
    format: scenario.format,
    maxSeconds: { lead: 6, color: 10, reporter: settings.maxReportSeconds },
    storylines: [],
  } as unknown as Decision;
  const plans = linePlans(decision);
  const vocabulary = await loadReporterVocabulary();
  const phrases = pickPhrases(vocabulary, {
    category: event.category,
    handover: scenario.format.startsWith('lead'),
    reply: scenario.format.endsWith('Color'),
    recent: new Map(),
    now: Date.now(),
    cooldownMs: 0,
    count: settings.vocabularyPerReport,
    seed: `${scenario.id}:${Date.now()}`,
  }).map((p) => p.phrase);
  const request: Record<string, unknown> = {
    session: { ...scenario.session, phase: 'racing' },
    event: {
      priority: `P${event.priority}`,
      confidence: event.confidence,
      what: describeReport(event, (n) => n),
      report: { trigger: event.trigger, category: event.category, confidence: event.confidence, drivers: event.drivers, facts: event.facts, story: event.story },
    },
    runningOrder: scenario.runningOrder,
    recentCommentary: [],
    avoidOpenings: [],
  };
  const allowedNumbers: number[] = [];
  const allowedDecimals: string[] = [];
  const collect = (value: unknown) => {
    if (typeof value === 'number') {
      allowedNumbers.push(value, Math.floor(value), Math.round(value));
      allowedDecimals.push(value.toFixed(1), value.toFixed(2), value.toFixed(3), String(value));
    } else if (typeof value === 'string') {
      for (const m of value.matchAll(/\d+(?:[.:]\d+)*/g)) {
        allowedDecimals.push(m[0]);
        if (!/[.:]/.test(m[0])) allowedNumbers.push(Number(m[0]));
      }
    } else if (value && typeof value === 'object') {
      for (const v of Object.values(value)) collect(v);
    }
  };
  collect(request);
  const names = scenario.runningOrder.map((o) => o.driver);
  const started = Date.now();
  const written = await siteAiCall('reporterLab', () =>
    raceAnnouncerLines({
      request,
      plans,
      facts: { allowedNames: names, fieldNames: names, allowedNumbers, allowedDecimals },
      instructions: '',
      language: input.language,
      model: input.model,
      reporter: { settings, vocabulary: phrases, name: settings.displayName },
    })
  );
  const ms = Date.now() - started;
  let lines: ReporterLabResult['lines'] = written.lines;
  if (input.audio) {
    const voices = await getRaceAnnouncerSettings(input.userId);
    const voiceOf = { lead: voices.leadVoice, color: voices.colorVoice, reporter: voices.reporterVoice };
    lines = await Promise.all(
      written.lines.map(async (l) => {
        try {
          const audio = await synthesizeSpeech(l.spoken, voiceOf[l.speaker], input.language, input.spanishAccent, ANNOUNCER_ROLES[l.speaker], 'mp3', l.intensity);
          return { ...l, audio: audio.toString('base64') };
        } catch (error) {
          console.error('Trackside Reporter lab speech failed:', error);
          return l;
        }
      })
    );
  }
  return {
    scenario: scenario.id,
    format: scenario.format,
    headline: describeReport(event, (n) => n),
    lines,
    dropped: written.dropped.map((d) => ({ speaker: d.speaker, reason: d.reason })),
    phrases,
    model: written.model ?? null,
    ms,
  };
}

export { REPORTER_SCENARIOS };
