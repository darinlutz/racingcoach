import { query } from './db';
import { deleteVideoObject, listObjectKeys, videoStorageConfigured } from './objectStorage';

// The Broadcast Video Library and the Broadcast Director that played its clips on TVs were removed (the Broadcast
// Intelligence Engine covers the broadcast now). Once per database, at the live server's start (src/instrumentation.ts):
// deletes every uploaded clip from the object store (the rows' keys and anything else under broadcast-videos/), then
// drops the library's tables and the Director's settings. Nothing is dropped until every file is gone, so a failure is
// tried again at the next start. Engine Sounds, car models and exports in the same bucket are under other prefixes.

const VIDEO_PREFIX = 'broadcast-videos/';
const TABLES = ['BroadcastDirectorEvents', 'BroadcastVideoHistory', 'BroadcastVideos'];

export async function purgeBroadcastVideos(): Promise<void> {
  const [found] = await query<{ present: boolean }>(`SELECT to_regclass('racingcoach."BroadcastVideos"') IS NOT NULL AS present`);
  if (!found?.present) return;
  if (!videoStorageConfigured()) {
    console.warn('Broadcast video purge waits: object storage (BROADCAST_VIDEO_S3_*) is not configured');
    return;
  }
  const rows = await query<{ storage_key: string }>(`SELECT storage_key FROM racingcoach."BroadcastVideos"`);
  const keys = new Set([...rows.map((row) => row.storage_key), ...(await listObjectKeys(VIDEO_PREFIX))]);
  for (const key of keys) await deleteVideoObject(key);
  const left = await listObjectKeys(VIDEO_PREFIX);
  if (left.length > 0) throw new Error(`${left.length} broadcast video files are still in object storage`);
  for (const table of TABLES) await query(`DROP TABLE IF EXISTS racingcoach."${table}"`);
  await query(`DELETE FROM racingcoach."SiteSettings" WHERE key = 'broadcast_director'`);
  console.log(`Broadcast videos removed: ${keys.size} files deleted from object storage, their tables dropped`);
}
