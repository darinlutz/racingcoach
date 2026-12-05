// The Track Map Manager's work in progress, kept in this browser tab (sessionStorage `track3d.trackMapWork`, in the
// cookie inventory as strictly necessary; Admins only): the track it has open and each track's unsaved calibration,
// with the saved version it was made from, so leaving the page by accident (a trackpad's Back swipe, a reload) loses
// nothing. Gone when the tab closes. A draft is only restored onto the version it was made from.

export const TRACK_MAP_WORK_KEY = 'track3d.trackMapWork';

type Open = { simulator: string; trackId: number };
type Work = { open?: Open; drafts?: Record<string, { saved: string; draft: unknown }> };

const draftKey = (trackId: number, simulator: string) => `${simulator}:${trackId}`;

export function readWork(): Work {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(TRACK_MAP_WORK_KEY) ?? '{}');
    if (!value || typeof value !== 'object') return {};
    const open = value.open;
    const validOpen = open && typeof open.simulator === 'string' && Number.isInteger(open.trackId) ? (open as Open) : undefined;
    const drafts = value.drafts && typeof value.drafts === 'object' ? value.drafts : {};
    return { open: validOpen, drafts };
  } catch {
    return {};
  }
}

function writeWork(work: Work) {
  try {
    window.sessionStorage.setItem(TRACK_MAP_WORK_KEY, JSON.stringify(work));
  } catch {
    // Storage full or blocked: nothing kept, the page works as before
  }
}

export function writeOpen(open: Open) {
  writeWork({ ...readWork(), open });
}

export function writeDraft(trackId: number, simulator: string, saved: string, draft: unknown) {
  const work = readWork();
  writeWork({ ...work, drafts: { ...work.drafts, [draftKey(trackId, simulator)]: { saved, draft } } });
}

export function clearDraft(trackId: number, simulator: string) {
  const work = readWork();
  const key = draftKey(trackId, simulator);
  if (!work.drafts?.[key]) return;
  const drafts = { ...work.drafts };
  delete drafts[key];
  writeWork({ ...work, drafts });
}

// The unsaved draft of this track, if it was made from the version saved now
export function readDraft(trackId: number, simulator: string, saved: string): unknown | null {
  const kept = readWork().drafts?.[draftKey(trackId, simulator)];
  return kept && kept.saved === saved ? kept.draft : null;
}
