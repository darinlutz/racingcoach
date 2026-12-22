// The Visual Coaching lesson templates (docs/visual-coaching.md) and how one is recommended for a corner: each
// template assesses the corner's evidence by its own fixed thresholds, and the strongest finding wins, ties going to
// the earlier template here. The time-loss breakdown is the fallback when no other finding stands out. Pure.

import type { Evidence } from './evidence.ts';
import type { LessonTemplate } from './lessonSchema.ts';
import type { TemplateModule } from './lessonWriter.ts';
import { brakeThrottleTemplate } from './brakeThrottleLesson.ts';
import { steeringTemplate } from './pocLesson.ts';
import { racingLineTemplate } from './racingLineLesson.ts';
import { timeLossTemplate } from './timeLossLesson.ts';
import { trailBrakingTemplate } from './trailBrakingLesson.ts';

// In order of preference when two findings are as strong
export const TEMPLATES: TemplateModule[] = [brakeThrottleTemplate, steeringTemplate, trailBrakingTemplate, racingLineTemplate, timeLossTemplate];
export const templateById = (id: LessonTemplate) => TEMPLATES.find((t) => t.id === id)!;

export type TemplateAssessment = { template: LessonTemplate; finding: string; strength: number };

// Every template the corner's laps can make a lesson of, the recommended one first
export function assessTemplates(evidence: Evidence[]): TemplateAssessment[] {
  const out: TemplateAssessment[] = [];
  for (const t of TEMPLATES) {
    const a = t.assess(evidence);
    if (a) out.push({ template: t.id, ...a });
  }
  // A stable sort keeps the preference order between equal strengths
  return out.sort((a, b) => b.strength - a.strength);
}
