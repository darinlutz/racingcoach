// Enqueue two Road Atlanta Circuit Factory drafts (Phase 6). Uses DATABASE_URL from .env.local. Does not publish.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import pg from 'pg';
import { duplicateKey } from '../src/lib/agentPlatform/rules.ts';

for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split(/\r?\n/)) {
  const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (!match || line.trimStart().startsWith('#')) continue;
  if (process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
}

const url = process.env.DATABASE_URL ?? '';
if (!url.includes('racingcoach_dev') && !url.includes('127.0.0.1') && !url.includes('localhost')) {
  throw new Error('Refusing to enqueue: DATABASE_URL is not the local development database');
}

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  const owner = await client.query(
    `SELECT id FROM racingcoach."Users" WHERE lower(email_address) = lower($1) LIMIT 1`,
    ['darinlutz@yahoo.com']
  );
  const userId = owner.rows[0]?.id;
  if (!userId) throw new Error('Owner account not found in the development database');

  await client.query(`UPDATE racingcoach."AgentDefinitions" SET enabled = true, updated_at = now() WHERE id = 'circuit-supervisor'`);

  const settingsRow = await client.query(`SELECT value FROM racingcoach."SiteSettings" WHERE key = 'agent_platform'`);
  const settings = settingsRow.rows[0]?.value ? JSON.parse(settingsRow.rows[0].value) : {};
  settings.emergencyStop = false;
  settings.pauseBackground = false;
  settings.overnightProcessing = true;
  await client.query(
    `INSERT INTO racingcoach."SiteSettings" (key, value, updated_by) VALUES ('agent_platform', $1, $2)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [JSON.stringify(settings), userId]
  );

  const queued = await client.query(
    `SELECT id, agent_id, status, objective, circuit FROM racingcoach."AgentJobs" WHERE status IN ('queued','claimed','running') ORDER BY created_at`
  );

  const agent = await client.query(`SELECT id, kind, config FROM racingcoach."AgentDefinitions" WHERE id = 'circuit-supervisor'`);
  if (!agent.rows[0]) throw new Error('circuit-supervisor is not seeded');
  const config = agent.rows[0].config;
  const jobs = [];
  for (const [objective, label] of [
    ['buildInitial', 'Build Initial Environment'],
    ['visual', 'Improve Visual Realism'],
  ]) {
    const key = duplicateKey('circuit-supervisor', label, 'road-atlanta-full');
    const existing = await client.query(
      `SELECT id, status FROM racingcoach."AgentJobs" WHERE idempotency_key = $1 AND status IN ('queued','claimed','running','paused','awaiting_approval')`,
      [key]
    );
    if (existing.rows[0]) {
      jobs.push({ id: existing.rows[0].id, objective: label, status: existing.rows[0].status, reused: true });
      continue;
    }
    const id = randomUUID();
    const payload = { pipeline: 'circuit', objective };
    await client.query(
      `INSERT INTO racingcoach."AgentJobs"
         (id, agent_id, kind, status, priority, objective, circuit, idempotency_key, config, payload, created_by, approval_required)
       VALUES ($1,$2,$3,'queued',5,$4,$5,$6,$7::jsonb,$8::jsonb,$9,true)`,
      [id, 'circuit-supervisor', agent.rows[0].kind, label, 'road-atlanta-full', key, JSON.stringify(config), JSON.stringify(payload), userId]
    );
    await client.query(`INSERT INTO racingcoach."AgentJobEvents" (job_id, type, detail) VALUES ($1, 'enqueued', $2::jsonb)`, [
      id,
      JSON.stringify({ objective: label, circuit: 'road-atlanta-full' }),
    ]);
    jobs.push({ id, objective: label, status: 'queued', reused: false });
  }
  console.log(JSON.stringify({ queuedBefore: queued.rows, jobs }, null, 2));
} finally {
  await client.end();
}
