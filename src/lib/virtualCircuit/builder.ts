import { z } from 'zod';
import { poseAt } from './centerline.ts';
import type { CircuitBuild } from './generate.ts';
import { rulesPitRoad, suggestedPitRoad } from './pitRoad.ts';
import type { VirtualCircuitConfig } from './types.ts';

export const BUILDER_MODEL = 'qwen3-coder:30b';
const choices = z.strictObject({
  featureCorners: z.array(z.number().int().positive()).min(1).max(6),
  angle: z.enum(['low', 'elevated']),
  asset: z.enum(['billboard', 'floodlight', 'none']),
  // Lap percentages (0-100): where pit road leaves the track, the pit lane's start and end, where pit road rejoins it
  pit: z.strictObject({
    side: z.enum(['left', 'right']),
    roadEntry: z.number(), laneStart: z.number(), laneEnd: z.number(), roadExit: z.number(),
  }).optional().catch(undefined), // an unusable suggestion falls back to the rules, never fails the proposal
});

// What the local model is told: the corners and, when it's to draw pit road, where the start/finish line is
export function builderPrompt(config: VirtualCircuitConfig, build: CircuitBuild, withPit: boolean) {
  return JSON.stringify({
    corners: builderSites(build),
    ...(withPit ? { startFinishPct: Number((config.startFinish.pct * 100).toFixed(2)), lapMeters: Math.round(build.line.length),
      loopDirection: build.line.clockwise ? 'clockwise' : 'counterclockwise' } : {}),
  });
}

export const BUILDER_SYSTEM = 'Plan motorsport TV shots from numbered corners in meters. Select up to six varied corners for braking, elevation and overtaking coverage. Return only JSON with featureCorners (array of corner numbers), angle (low or elevated), asset (billboard, floodlight or none). No coordinates or extra keys.';
export const BUILDER_PIT_SYSTEM = ' Also draw the pit road: add pit with side (left or right of the direction of travel, normally the inside of the loop), roadEntry (lap % where pit road leaves the track, after the last corner before the start/finish line), laneStart (lap % of the pit lane speed limit line), laneEnd (lap % where the pit lane ends) and roadExit (lap % where pit road rejoins the track, before the next corner). Pit road must span the start/finish line, be 3% to 20% of the lap, and contain the pit lane: roadEntry, laneStart, startFinishPct, laneEnd, roadExit in order round the lap.';

export function builderSites(build: CircuitBuild) {
  return build.corners.slice(0, 28).map((corner, index) => {
    const pct = (corner.from + ((corner.to - corner.from + 1) % 1) / 2) % 1;
    const pose = poseAt(build.line, pct);
    return { number: index + 1, pct, radius: Math.round(corner.minRadius), length: Math.round(corner.lengthMeters),
      elevation: build.line.hasAltitudes ? Math.round(pose.position[2]) : null,
      side: corner.sign === 1 ? 'right' as const : 'left' as const };
  });
}

export function proposeLayout(config: VirtualCircuitConfig, build: CircuitBuild, answer: string | null, withPit = false) {
  const sites = builderSites(build);
  if (!sites.length) throw new Error('No corners detected');
  const plan = choices.parse(answer === null ? {
    featureCorners: [...sites].sort((first, second) => first.radius - second.radius).slice(0, 3).map(site => site.number),
    angle: 'elevated', asset: 'billboard',
  } : JSON.parse(answer.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')));
  if (plan.featureCorners.some(number => number > sites.length)) throw new Error('Unknown corner');
  const cameras = config.cameras.filter(camera => !camera.id.startsWith('builder-'));
  const objects = config.objects.filter(object => !object.id.startsWith('builder-'));
  for (const site of sites) {
    const featured = plan.featureCorners.includes(site.number);
    const at = { pct: site.pct, side: site.side, offset: site.radius < 90 ? 38 : 26 };
    if (!cameras.some(camera => Math.abs(camera.at.pct - at.pct) < 0.005)) {
      cameras.push({ id: `builder-tv-${site.number}`, kind: 'trackside', at, height: featured ? (plan.angle === 'low' ? 4 : 14) : 8,
        fov: featured ? 34 : 44, provenance: 'provisional' });
    }
    if (featured && plan.asset !== 'none') {
      objects.push({ id: `builder-asset-${site.number}`, asset: plan.asset, at: { ...at, offset: at.offset + 14 }, provenance: 'provisional' });
    }
  }
  // Pit road: the AI's when it's usable, else by geometry rules
  let pitRoad = config.pitRoad;
  let pitSource: 'local' | 'rules' | null = null;
  if (withPit) {
    const suggested = suggestedPitRoad(build.line, plan.pit, config.startFinish.pct);
    pitRoad = suggested ?? rulesPitRoad(build.line, build.corners, config.startFinish.pct, config.pitRoad?.side ?? 'inside');
    if (suggested) pitRoad = { ...pitRoad, offset: config.pitRoad?.offset ?? pitRoad.offset, width: config.pitRoad?.width ?? pitRoad.width };
    pitSource = suggested ? 'local' : 'rules';
  }
  return {
    config: { ...config, cameras, objects, ...(pitRoad ? { pitRoad } : {}), status: 'draft' as const, builderSource: answer === null ? 'rules' as const : 'local' as const },
    plan: { ...plan, pitSource },
  };
}
