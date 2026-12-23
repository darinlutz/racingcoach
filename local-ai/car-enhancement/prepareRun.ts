// Runs blender/prepare_generated.py on one GLB: shared by prepare.ts (from the command line) and the worker's
// automatic preparation of generated models (worker.ts' prepareModel). Rejects with the script's own error.
import { spawn } from 'node:child_process';
import { join } from 'node:path';

const HERE = import.meta.dirname;

export function runPrepare(args: string[], signal?: AbortSignal): Promise<void> {
  const binary = process.env.CAR_BLENDER_PATH || '/Applications/Blender.app/Contents/MacOS/Blender';
  return new Promise((done, reject) => {
    const child = spawn(binary, ['-b', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1',
      '-P', join(HERE, 'blender', 'prepare_generated.py'), '--', ...args], { stdio: ['ignore', 'pipe', 'pipe'], signal });
    let tail = '';
    const keep = (chunk: Buffer) => { tail = (tail + chunk.toString()).slice(-6000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    child.on('error', reject);
    child.on('close', (code) => {
      const line = tail.split('\n').find((l) => l.startsWith('RC_PREPARE '));
      if (code === 0 && line) return done();
      reject(new Error(line ? line.slice(11) : `Blender exited ${code}\n${tail}`));
    });
  });
}

// The scale arguments for one known dimension in meters: the wheelbase, else the length, else a GT3 tyre
export function scaleArgs(scale: { wheelbase?: number | null; length?: number | null; tireDiameter?: number | null }): string[] {
  if (scale.wheelbase) return ['--wheelbase', scale.wheelbase.toFixed(4)];
  if (scale.length) return ['--length', scale.length.toFixed(4)];
  if (scale.tireDiameter) return ['--tire-diameter', String(scale.tireDiameter)];
  return [];
}

// The glTF axis Meshy faces its cars (the Temerario GT3 and Veloster N TCR both): front and rear when the lights don't say
export const MESHY_FORWARD = '-x';
