// Track Studio circuit ids are a slug of iRacing's track key (WeekendInfo.TrackName). Pure.

export type UnbuiltStudioTrack = {
  id: string;
  name: string;
  key: string;
  category: string;
};

export function circuitIdFromKey(key: string): string {
  const id = key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return id.length >= 3 ? id : `track-${id || 'layout'}`;
}
