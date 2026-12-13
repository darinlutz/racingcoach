import { z } from 'zod';
import { poseAt } from './centerline.ts';
import type { CircuitBuild } from './generate.ts';
import type { VirtualCircuitConfig } from './types.ts';

export const BUILDER_MODEL = 'qwen3-coder:30b';
const choices = z.strictObject({
  featureCorners: z.array(z.number().int().positive()).min(1).max(6),
  angle: z.enum(['low', 'elevated']),
  asset: z.enum(['billboard', 'floodlight', 'none']),
});

export function builderSites(build: CircuitBuild) {
  return build.corners.slice(0, 28).map((corner, index) => {
    const pct = (corner.from + ((corner.to - corner.from + 1) % 1) / 2) % 1;
    const pose = poseAt(build.line, pct);
    return { number: index + 1, pct, radius: Math.round(corner.minRadius), length: Math.round(corner.lengthMeters),
      elevation: build.line.hasAltitudes ? Math.round(pose.position[2]) : null,
      side: corner.sign === 1 ? 'right' as const : 'left' as const };
  });
}

export function proposeLayout(config: VirtualCircuitConfig, build: CircuitBuild, answer: string | null) {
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
  return { config: { ...config, cameras, objects, status: 'draft' as const, builderSource: answer === null ? 'rules' as const : 'local' as const }, plan };
}
