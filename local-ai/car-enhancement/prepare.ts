// Prepares a generated car's 3D model (e.g. Meshy's) for the 3D Car Models and the Car Enhancement agents, from the
// Mac: downloads a version's GLB, runs blender/prepare_generated.py (scale, orientation, separate wheels, materials,
// decal fixes) and, with --upload, stores the result as the car's next version, Uploaded, with the normalization and
// verified wheel anchors the cleanup measured, for an Admin to review and activate on the Admin page.
// docs/car-models.md, Preparing a generated model.
//
//   node --env-file=.env.local local-ai/car-enhancement/prepare.ts --model 50 [--production] [--upload]
//        [--wheelbase 2.658 | --length 4.7 | --tire-diameter 0.69] [--up +y --forward -x] [--glass]
//        [--mirror-box x0,x1,y0,y1,z0,z1] [--rotate-box x0,x1,y0,y1,z0,z1] [--out folder]
//   node local-ai/car-enhancement/prepare.ts --in car.glb [...]      (a file on the Mac: no database or upload)
//
// The database is DATABASE_URL, or PRODUCTION_DATABASE_URL with --production. The GLB store is the Broadcast Video
// Library's bucket (BROADCAST_VIDEO_S3_*), read from the environment, else from the racingcoach Render service's
// environment through the Render CLI's key (~/.render/cli.yaml) when RENDER_SERVICE_ID is set. Scale comes from
// --wheelbase, --length or --tire-diameter (meters), else Car Data's wheelbase, else its length, else a GT3 tyre.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { checkGlb } from '../../src/lib/carModels/glb.ts';

const HERE = import.meta.dirname;
const AXES = ['+x', '-x', '+y', '-y', '+z', '-z'];
const INCH = 0.0254;

const { values: opt } = parseArgs({
  options: {
    model: { type: 'string' }, in: { type: 'string' }, out: { type: 'string' },
    production: { type: 'boolean' }, upload: { type: 'boolean' },
    wheelbase: { type: 'string' }, length: { type: 'string' }, 'tire-diameter': { type: 'string' },
    up: { type: 'string' }, forward: { type: 'string' }, glass: { type: 'boolean' },
    'mirror-box': { type: 'string', multiple: true }, 'rotate-box': { type: 'string', multiple: true },
    user: { type: 'string' },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const meters = (name: 'wheelbase' | 'length' | 'tire-diameter') => {
  const raw = opt[name];
  if (raw === undefined) return null;
  const v = Number(raw);
  if (!(v > 0.1 && v < 20)) fail(`--${name} is in meters`);
  return v;
};
const box = (v: string) => {
  const parts = v.split(',').map(Number);
  if (parts.length !== 6 || parts.some((n) => !Number.isFinite(n))) fail(`A box is x0,x1,y0,y1,z0,z1 in meters: ${v}`);
  return parts.join(',');
};
for (const axis of [opt.up, opt.forward]) if (axis && !AXES.includes(axis)) fail(`Axes are ${AXES.join(' ')}`);
if (!opt.model === !opt.in) fail('Give --model <version id> or --in <file.glb>');
if (opt.upload && !opt.model) fail('--upload needs --model: the new version belongs to that version\'s car');

function database() {
  const url = opt.production ? process.env.PRODUCTION_DATABASE_URL : process.env.DATABASE_URL;
  if (!url) fail(opt.production ? 'PRODUCTION_DATABASE_URL is not set' : 'DATABASE_URL is not set');
  // pg takes sslmode from the URL; Render's certificate is checked in full
  const parsed = new URL(url);
  const local = ['localhost', '127.0.0.1', '::1'].includes(parsed.hostname);
  parsed.search = local ? '' : '?sslmode=verify-full';
  return new pg.Client({ connectionString: parsed.toString(), options: '-c search_path=racingcoach' });
}

async function storage() {
  let env: Record<string, string | undefined> = process.env;
  if (!env.BROADCAST_VIDEO_S3_BUCKET && process.env.RENDER_SERVICE_ID) {
    const cli = join(homedir(), '.render', 'cli.yaml');
    const key = existsSync(cli) ? readFileSync(cli, 'utf8').match(/^ *key: *(\S+)/m)?.[1] : undefined;
    if (!key) fail('No Render CLI key in ~/.render/cli.yaml');
    const res = await fetch(`https://api.render.com/v1/services/${encodeURIComponent(process.env.RENDER_SERVICE_ID)}/env-vars?limit=100`,
      { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) fail(`Render answered ${res.status} for the service's environment`);
    const vars = (await res.json()) as { envVar: { key: string; value: string } }[];
    env = Object.fromEntries(vars.map((e) => [e.envVar.key, e.envVar.value]));
  }
  const bucket = env.BROADCAST_VIDEO_S3_BUCKET;
  if (!bucket || !env.BROADCAST_VIDEO_S3_ENDPOINT || !env.BROADCAST_VIDEO_S3_ACCESS_KEY_ID || !env.BROADCAST_VIDEO_S3_SECRET_ACCESS_KEY) {
    fail('The model store needs BROADCAST_VIDEO_S3_* (or RENDER_SERVICE_ID to read them from Render)');
  }
  const client = new S3Client({
    region: env.BROADCAST_VIDEO_S3_REGION || 'auto',
    endpoint: env.BROADCAST_VIDEO_S3_ENDPOINT,
    credentials: { accessKeyId: env.BROADCAST_VIDEO_S3_ACCESS_KEY_ID!, secretAccessKey: env.BROADCAST_VIDEO_S3_SECRET_ACCESS_KEY! },
  });
  return {
    async get(key: string) {
      const o = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      return Buffer.from(await o.Body!.transformToByteArray());
    },
    async put(key: string, bytes: Buffer) {
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentType: 'model/gltf-binary' }));
    },
  };
}

function blender(args: string[]): Promise<void> {
  const binary = process.env.CAR_BLENDER_PATH || '/Applications/Blender.app/Contents/MacOS/Blender';
  return new Promise((done, reject) => {
    const child = spawn(binary, ['-b', '--factory-startup', '--disable-autoexec', '--python-exit-code', '1',
      '-P', join(HERE, 'blender', 'prepare_generated.py'), '--', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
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

type Report = {
  ok: boolean; error?: string; warnings: string[]; scale: Record<string, unknown>; dimensions: Record<string, number>;
  anchors: Record<string, { x: number; y: number; z: number; verified: boolean }>;
  normalization: { up: string; forward: string; scale: number; yaw: number; offset: number[] };
  materials: Record<string, number>;
};

async function main() {
  const work = resolve(opt.out ?? mkdtempSync(join(tmpdir(), 'car-prepare-')));
  mkdirSync(work, { recursive: true });
  const db = opt.model ? database() : null;
  const store = opt.model ? await storage() : null;
  let version: {
    id: number; version: number; car_id: number; storage_key: string; sha256: string; file_name: string; created_by: number | null;
    shared_car_ids: number[] | null; car_keys: string[] | null; source: string | null; attribution: string | null; notes: string | null;
  } | null = null;
  let car: { name: string; wheelbase_in: number | null; length_in: number | null } | null = null;
  const input = opt.in ? resolve(opt.in) : join(work, 'source.glb');
  if (db && store) {
    await db.connect();
    [version] = (await db.query('SELECT * FROM "CarModelAssets" WHERE id = $1', [Number(opt.model)])).rows;
    if (!version) fail(`No model version ${opt.model}`);
    [car] = (await db.query('SELECT car_name AS name, wheelbase_in, length_in FROM "Cars" WHERE id = $1', [version.car_id])).rows;
    const bytes = await store.get(version.storage_key);
    if (createHash('sha256').update(bytes).digest('hex') !== version.sha256) fail('The stored file doesn\'t match its checksum');
    writeFileSync(input, bytes);
    console.log(`${car?.name ?? 'Car ' + version.car_id}, version ${version.version} (${(bytes.length / 1e6).toFixed(1)} MB)`);
  }

  // One known dimension sets the scale: what was given, else Car Data's
  const scaleArgs: string[] = [];
  const wheelbase = meters('wheelbase') ?? (opt.length || opt['tire-diameter'] ? null : car?.wheelbase_in ? car.wheelbase_in * INCH : null);
  const length = meters('length') ?? (wheelbase || opt['tire-diameter'] ? null : car?.length_in ? car.length_in * INCH : null);
  const tire = meters('tire-diameter');
  if (wheelbase) scaleArgs.push('--wheelbase', wheelbase.toFixed(4));
  else if (length) scaleArgs.push('--length', length.toFixed(4));
  else if (tire) scaleArgs.push('--tire-diameter', String(tire));

  const output = join(work, 'prepared.glb');
  const reportPath = join(work, 'report.json');
  await blender([
    '--in', input, '--out', output, '--report', reportPath, ...scaleArgs,
    ...(opt.up ? ['--up', opt.up] : []), ...(opt.forward ? ['--forward', opt.forward] : []), ...(opt.glass ? ['--glass'] : []),
    ...(opt['mirror-box'] ?? []).flatMap((b) => ['--mirror-box', box(b)]),
    ...(opt['rotate-box'] ?? []).flatMap((b) => ['--rotate-box', box(b)]),
  ]).catch((e) => {
    const report = existsSync(reportPath) ? (JSON.parse(readFileSync(reportPath, 'utf8')) as Report) : null;
    fail(`Preparation failed: ${report?.error ?? e.message}`);
  });
  const report = JSON.parse(readFileSync(reportPath, 'utf8')) as Report;
  const d = report.dimensions;
  console.log(`Scale ${JSON.stringify(report.scale)}`);
  const m = (v: number) => `${v.toFixed(3)} m`;
  console.log(`Length ${m(d.length)}, width ${m(d.width)}, height ${m(d.height)}, wheelbase ${m(d.wheelbase)}, tyre ${m(d.tireDiameter)}, tracks ${m(d.frontTrack)} / ${m(d.rearTrack)}`);
  console.log(`Materials ${JSON.stringify(report.materials)}`);
  for (const w of report.warnings) console.log(`Warning: ${w}`);
  console.log(`Prepared: ${output}\nReport: ${reportPath}`);

  const bytes = readFileSync(output);
  const check = checkGlb(bytes);
  if (!check.ok) fail(`The prepared GLB wouldn't be accepted: ${JSON.stringify(check.problems)}`);
  if (!opt.upload || !db || !store || !version) {
    await db?.end();
    return;
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const key = `car-models/${version.car_id}/${sha256}.glb`;
  const userId = Number(opt.user ?? version.created_by);
  if (!Number.isInteger(userId)) fail('--user <Admin id> is needed: the source version has no uploader');
  const [taken] = (await db.query('SELECT version FROM "CarModelAssets" WHERE storage_key = $1', [key])).rows;
  if (taken) fail(`This exact file is already version ${taken.version}`);
  await store.put(key, bytes);
  const fileName = `${basename(version.file_name, '.glb')}-prepared.glb`.slice(-200);
  const note = `Prepared from version ${version.version} by local-ai/car-enhancement/prepare.ts: ${JSON.stringify(report.scale)}.`
    + (report.warnings.length ? ` Warnings: ${report.warnings.join('; ')}` : '');
  await db.query('BEGIN');
  try {
    await db.query('SELECT id FROM "Cars" WHERE id = $1 FOR UPDATE', [version.car_id]);
    const { rows: [row] } = await db.query(
      `INSERT INTO "CarModelAssets"
         (car_id, version, shared_car_ids, car_keys, storage_key, file_name, bytes, sha256, raw_bounds, stats, warnings,
          normalization, wheel_anchors, source, license, attribution, notes, created_by)
       VALUES ($1, (SELECT COALESCE(max(version), 0) + 1 FROM "CarModelAssets" WHERE car_id = $1), $2, $3, $4, $5, $6, $7,
          $8, $9, $10, $11, $12, $13, '', $14, $15, $16)
       RETURNING id, version`,
      [version.car_id, version.shared_car_ids ?? [], version.car_keys ?? [], key, fileName, bytes.length, sha256,
        JSON.stringify(check.info.bounds), JSON.stringify(check.info.stats), JSON.stringify(check.info.warnings),
        JSON.stringify(report.normalization), JSON.stringify(report.anchors), version.source ?? '', version.attribution ?? '',
        `${note}${version.notes ? `\n\n${version.notes}` : ''}`.slice(0, 4000), userId]);
    await db.query(`INSERT INTO "CarModelAssetEvents" (asset_id, action, to_status, user_id) VALUES ($1, 'upload', 'uploaded', $2)`,
      [row.id, userId]);
    await db.query('COMMIT');
    console.log(`Uploaded as version ${row.version} (id ${row.id}), status Uploaded: review and activate it on the Admin page's 3D Car Models.`);
  } catch (error) {
    await db.query('ROLLBACK');
    throw error;
  } finally {
    await db.end();
  }
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
