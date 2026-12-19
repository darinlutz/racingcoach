// Pure helpers for autonomous Blender jobs (docs/agent-platform/). The worker builds argv here so tests can prove
// --prompt and --revise never appear, and the script is an allowlisted file in local-ai/blender/.

import { basename, dirname, resolve } from 'node:path';
import { APPROVED_BLENDER_SCRIPTS, isApprovedBlenderScript, type ApprovedBlenderScript } from './rules.ts';

export const TEST_RENDER_QA =
  'This is a 2 m test cube, not a race track. Check that a cube is visible in each view, materials are assigned, and nothing is a black or empty frame. Do not invent scenery, kerbs or terrain.';

export function resolveApprovedBlenderScript(blenderDir: string, script: string): { ok: true; path: string; script: ApprovedBlenderScript } | { ok: false; error: string } {
  const name = basename(script);
  if (name !== script || script.includes('..') || script.includes('/') || script.includes('\\')) {
    return { ok: false, error: 'Script must be a file name in local-ai/blender, not a path' };
  }
  if (!isApprovedBlenderScript(name)) return { ok: false, error: `Script ${name} is not on the approved list` };
  const dir = resolve(blenderDir);
  const path = resolve(dir, name);
  if (dirname(path) !== dir || basename(path) !== name) return { ok: false, error: 'Script escaped the Blender directory' };
  return { ok: true, path, script: name };
}

export function autonomousBlenderArgs(opts: { runPy: string; scriptPath: string; timeoutSec?: number; qa?: string | false; scenePath?: string }): string[] {
  const timeout = String(Math.min(180, Math.max(10, opts.timeoutSec ?? 90)));
  const args = [opts.runPy, '--autonomous', '--script', opts.scriptPath, '--timeout', timeout];
  if (opts.scenePath) args.push('--scene', opts.scenePath);
  if (opts.qa) args.push('--qa', opts.qa);
  return args;
}

export function blenderArgsAreAutonomous(args: string[]): boolean {
  if (args.includes('--prompt') || args.includes('--revise') || args.includes('--model')) return false;
  if (!args.includes('--autonomous')) return false;
  const script = args[args.indexOf('--script') + 1];
  return typeof script === 'string' && isApprovedBlenderScript(basename(script));
}

export const APPROVED_SCRIPT_LIST = APPROVED_BLENDER_SCRIPTS;
