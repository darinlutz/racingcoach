import { readFileSync } from 'node:fs';
import pg from 'pg';

for (const line of readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split(/\r?\n/)) {
  const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
  if (!match || line.trimStart().startsWith('#')) continue;
  if (process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
}

const ids = process.argv.slice(2);
if (!ids.length) throw new Error('job ids required');
const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
await client.connect();
const jobs = await client.query(
  `SELECT id, agent_id, status, objective, circuit, error, iteration, model_calls, tool_calls, payload, result, claimed_by, finished_at
     FROM racingcoach."AgentJobs" WHERE id = ANY($1::uuid[])`,
  [ids]
);
const events = await client.query(
  `SELECT job_id, at, type, left(coalesce(detail::text,''), 400) AS detail FROM racingcoach."AgentJobEvents" WHERE job_id = ANY($1::uuid[]) ORDER BY at`,
  [ids]
);
const arts = await client.query(
  `SELECT job_id, kind, path, bytes FROM racingcoach."AgentArtifacts" WHERE job_id = ANY($1::uuid[])`,
  [ids]
);
function slim(r) {
  const result = r.result ? (typeof r.result === 'string' ? JSON.parse(r.result) : r.result) : null;
  const findings = result?.findings ?? {};
  return {
    id: r.id,
    status: r.status,
    objective: r.objective,
    error: r.error,
    iteration: r.iteration,
    model_calls: r.model_calls,
    tool_calls: r.tool_calls,
    claimed_by: r.claimed_by,
    payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload,
    note: result?.note,
    draft: result?.draft,
    blenderOk: findings.blenderRun?.ok,
    blenderError: findings.blenderRun?.error,
    blenderJob: findings.blenderRun?.job,
    images: findings.blenderRun?.images,
    qa: findings.blenderRun?.qa,
    geometry: findings.geometry,
    skip: findings.scenePlan?.skipBlender,
    ops: findings.scenePlan?.ops?.map((o) => o.op),
  };
}
console.log(JSON.stringify({ jobs: jobs.rows.map(slim), events: events.rows, artifacts: arts.rows }, null, 2));
await client.end();
