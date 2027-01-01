// The videos drivers' collectors make (docs/ai-race-director.md, Administration): each one's progress as the collector
// reports it, and the limit an Admin may set on how many a driver makes. The videos themselves stay on their PCs.

import { transaction } from '../db';
import { ensureUserSchema } from '../users';
import { readRaceDirectorSettings } from './access';
import type { RenderReport } from './schemas';
import { RaceRefusedError } from './store';

export const LIMIT_DAYS = 30;

// Records a video as it stands. A new one is refused past the limit, before any of it is filmed; one already known goes on,
// filmed or made again. One counts once a scene of it is filmed, or while it's being filmed. A race or storyboard that
// isn't the driver's is left out
export async function recordRender(userId: number, r: RenderReport): Promise<void> {
  await ensureUserSchema();
  const { videosPerMonth } = await readRaceDirectorSettings();
  await transaction(async (client) => {
    // One at a time per driver, so two can't both be the last one allowed
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('race_director_renders'), $1)`, [userId]);
    if (r.state === 'filming' && videosPerMonth !== null) {
      const { rows: [row] } = await client.query<{ known: boolean; made: number }>(
        `SELECT bool_or(job_id = $2) IS TRUE AS known, count(*) FILTER (WHERE (filmed > 0 OR state = 'filming') AND created_at > now() - make_interval(days => $3))::int AS made
         FROM racingcoach."RaceDirectorRenders" WHERE user_id = $1`,
        [userId, r.jobId, LIMIT_DAYS]
      );
      if (!row.known && row.made >= videosPerMonth) throw new RaceRefusedError('productionLimit', `${videosPerMonth} videos can be made in ${LIMIT_DAYS} days`);
    }
    await client.query(
      `INSERT INTO racingcoach."RaceDirectorRenders" AS old
         (user_id, job_id, race_id, production_id, state, problem, scenes, filmed, seconds, width, height, bytes, film_ms, edit_ms, graphics, spoken, branded, target, collector_version)
       VALUES ($1, $2, (SELECT id FROM racingcoach."RaceDirectorRaces" WHERE id = $3 AND user_id = $1),
               (SELECT id FROM racingcoach."RaceDirectorProductions" WHERE id = $4 AND user_id = $1), $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
       ON CONFLICT (user_id, job_id) DO UPDATE SET state = EXCLUDED.state, problem = EXCLUDED.problem, scenes = EXCLUDED.scenes, filmed = GREATEST(old.filmed, EXCLUDED.filmed),
         seconds = COALESCE(EXCLUDED.seconds, old.seconds), width = COALESCE(EXCLUDED.width, old.width), height = COALESCE(EXCLUDED.height, old.height), bytes = COALESCE(EXCLUDED.bytes, old.bytes),
         film_ms = COALESCE(EXCLUDED.film_ms, old.film_ms), edit_ms = COALESCE(EXCLUDED.edit_ms, old.edit_ms), graphics = EXCLUDED.graphics, spoken = EXCLUDED.spoken, branded = EXCLUDED.branded,
         target = EXCLUDED.target, collector_version = EXCLUDED.collector_version, updated_at = now()`,
      [userId, r.jobId, r.raceId, r.storyboardId, r.state, r.problem, r.scenes, r.filmed, r.seconds, r.width, r.height, r.bytes, r.filmMs, r.editMs, r.graphics, r.spoken, r.branded, r.target, r.version]
    );
  });
}
