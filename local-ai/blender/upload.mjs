import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import { createS3Client } from '../../src/lib/s3Client.ts';

async function upload([dir, flag, digest]) {
  if (!dir || flag !== '--approve-sha256' || !/^[a-f0-9]{64}$/.test(digest))
    throw Error('Supply job directory and --approve-sha256 with the reviewed digest');
  const report = JSON.parse(await readFile(join(dir, 'result.json'), 'utf8'));
  const body = await readFile(join(dir, 'asset.glb'));
  if (!report.ok || !report.qa || !report.three || report.sha256 !== digest ||
      createHash('sha256').update(body).digest('hex') !== digest)
    throw Error('Requires a validated, vision-reviewed job matching the approval');
  const get = key => {
    const value = process.env['ASSET_S3_' + key]?.trim();
    if (!value) throw Error('Missing ASSET_S3_' + key);
    return value;
  };
  const endpoint = get('ENDPOINT');
  if (!/^https:\/\/[a-z0-9.-]+\.r2\.cloudflarestorage\.com\/?$/.test(endpoint))
    throw Error('Expected Cloudflare R2 HTTPS endpoint');
  const client = createS3Client({ endpoint, region: 'auto',
    accessKeyId: get('ACCESS_KEY_ID'), secretAccessKey: get('SECRET_ACCESS_KEY') },
  { connectionTimeoutMs: 5000, requestTimeoutMs: 30000, maxAttempts: 2 });
  const key = 'assets/3d/' + digest + '.glb';
  await client.send(new PutObjectCommand({ Bucket: get('BUCKET'), Key: key, Body: body,
    ContentType: 'model/gltf-binary', IfNoneMatch: '*' }));
  return { ok: true, key };
}
try {
  console.log(JSON.stringify(await upload(process.argv.slice(2))));
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: error.message }));
  process.exitCode = 1;
}
