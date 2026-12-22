import type { PoolClient } from 'pg';

// Sharing one version of a car's engineering drawings or 3D model between several Car Data cars (assetRules.ts'
// sharedCarIds), the same for both tables: carViewStore.ts and carModels/carModelStore.ts call these inside their
// transactions. Drivers' pages find a version only by car path, so a car path still leads to one active version:
// making a version active (or changing an active one's cars) first takes its cars out of any other active version that
// also serves other cars (e.g. a touring car template shared by nine cars: one car's own model leaves the other eight
// theirs), then replaces the active versions of its own car and of every car it's shared with, and is refused while
// another car's active version, one it doesn't replace, still claims one of its car paths.

export type SharingTable = 'CarEngineeringAssets' | 'CarModelAssets';

// Whether every shared car is a Car Data car
export async function sharedCarsExist(client: PoolClient, ids: number[]): Promise<boolean> {
  if (!ids.length) return true;
  const { rows } = await client.query<{ count: number }>('SELECT count(*)::int AS count FROM racingcoach."Cars" WHERE id = ANY($1::int[])', [ids]);
  return rows[0].count === ids.length;
}

// Makes the version active (or keeps it so, after its cars changed): the name of the car whose active version claims
// one of its car paths when that refuses it, else null once done
export async function activateSharedVersion(
  client: PoolClient,
  table: SharingTable,
  version: { id: number; carId: number; sharedCarIds: number[]; carKeys: string[] },
  userId: number,
  alreadyActive = false
): Promise<string | null> {
  const cars = [version.carId, ...version.sharedCarIds];
  await detachFromSharedVersions(client, table, version, cars, userId);
  const taken = await client.query<{ car_name: string }>(
    `SELECT c.car_name FROM racingcoach."${table}" a JOIN racingcoach."Cars" c ON c.id = a.car_id
     WHERE a.active AND a.id <> $1 AND NOT (a.car_id = ANY($2::int[])) AND a.car_keys && $3::text[]
     ORDER BY lower(c.car_name) LIMIT 1`,
    [version.id, cars, version.carKeys]
  );
  if (taken.rowCount) return taken.rows[0].car_name;
  await client.query(`UPDATE racingcoach."${table}" SET active = false WHERE active AND id <> $1 AND car_id = ANY($2::int[])`, [version.id, cars]);
  if (!alreadyActive) await client.query(`UPDATE racingcoach."${table}" SET active = true, activated_at = now(), activated_by = $2 WHERE id = $1`, [version.id, userId]);
  return null;
}

// Another active version serving these cars and others keeps the others: these cars and this version's car paths
// leave it, and when it belonged to one of these cars, the first remaining car holds it. One serving only these cars
// is left for activateSharedVersion to replace
async function detachFromSharedVersions(client: PoolClient, table: SharingTable, version: { id: number; carKeys: string[] },
  cars: number[], userId: number) {
  const { rows } = await client.query<{ id: number; car_id: number; shared_car_ids: number[]; car_keys: string[]; status: string }>(
    `SELECT id, car_id, shared_car_ids, car_keys, status FROM racingcoach."${table}"
     WHERE active AND id <> $1 AND cardinality(shared_car_ids) > 0
       AND (car_id = ANY($2::int[]) OR shared_car_ids && $2::int[]) FOR UPDATE`,
    [version.id, cars]
  );
  for (const other of rows) {
    const remaining = [other.car_id, ...other.shared_car_ids].filter((car) => !cars.includes(car));
    if (!remaining.length) continue;
    const holder = cars.includes(other.car_id) ? remaining[0] : other.car_id;
    await client.query(`UPDATE racingcoach."${table}" SET car_id = $2, shared_car_ids = $3, car_keys = $4${table === 'CarModelAssets' ? ', updated_at = now()' : ''} WHERE id = $1`, [
      other.id,
      holder,
      remaining.filter((car) => car !== holder),
      other.car_keys.filter((key) => !version.carKeys.includes(key)),
    ]);
    await client.query(
      `INSERT INTO racingcoach."${table.replace('Assets', 'AssetEvents')}" (asset_id, action, from_status, to_status, user_id) VALUES ($1, 'share', $2, $2, $3)`,
      [other.id, other.status, userId]
    );
  }
}

// Each version's shared cars by name, for the Admin pages (a deleted car is left out)
export const SHARED_CARS_SQL = `COALESCE((SELECT json_agg(json_build_object('id', sc.id, 'name', sc.car_name) ORDER BY lower(sc.car_name))
  FROM racingcoach."Cars" sc WHERE sc.id = ANY(a.shared_car_ids)), '[]'::json) AS shared_cars`;

export type SharedCar = { id: number; name: string };
