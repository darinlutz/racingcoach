import type { CameraKind } from './cameras.ts';

export type RaceContext = {
  brake?: number | null;
  steering?: number | null;
  number?: string | null;
  session?: string;
  position?: number | null;
  lap?: number | null;
  gear?: number | null;
  commentary?: boolean;
  unavailable?: boolean;
  measuredSpeed?: boolean;
};

export type Entry = RaceContext & { id: string; pct: number; speed: number };
export type Programme = { subject: Entry; shot: CameraKind; order: Entry[]; since: number; sequence: number; leaderId?: string; rivalId?: string };

function separation(first: Entry, second: Entry, length: number) {
  if (first.lap != null && second.lap != null) return Math.abs(first.lap - second.lap + first.pct - second.pct) * length;
  const delta = Math.abs(first.pct - second.pct);
  return Math.min(delta, 1 - delta) * length;
}
const rotation = ['helicopter', 'trackside', 'chase', 'broadcast', 'cinematic'] as const;

export function directVision(entries: Entry[], previous: Programme | null, pinned: string | null, seconds: number, length: number): Programme | null {
  const available = entries.filter(entry => !entry.unavailable);
  if (!available.length) return null;
  const specific = available.find(entry => entry.id === pinned);
  const cue = available.find(entry => entry.commentary);
  const last = available.find(entry => entry.id === previous?.subject.id);
  const session = (specific ?? cue ?? last ?? available[0]).session;
  const order = entries.filter(entry => entry.session === session).sort((first, second) => (first.position || Infinity) - (second.position || Infinity));
  const leader = order.find(entry => !entry.unavailable) ?? order[0];
  const elapsed = previous ? seconds - previous.since : Infinity;
  const forced = specific ?? cue;
  const leaderId = leader.position === 1 ? leader.id : undefined;
  const changedLead = previous?.leaderId && leaderId && leaderId !== previous.leaderId;
  if (previous && last && last.session === session && elapsed >= 0 && elapsed < 8 && (!forced || forced === last) &&
      (elapsed < 3 || !changedLead || forced)) {
    const rival = order.find(entry => entry.id === previous.rivalId && !entry.unavailable);
    const lostBattle = previous.shot === 'battle' && (!rival || separation(last, rival, length) >= 55);
    return { ...previous, subject: last, order, shot: lostBattle ? 'chase' : previous.shot };
  }
  const sequence = (previous?.sequence ?? -1) + 1;
  let subject = forced ?? leader;
  let rivalId: string | undefined;
  let shot: CameraKind = rotation[sequence % rotation.length];
  if (changedLead && !forced) shot = 'chase';
  else if (sequence % 2 === 1 && session) {
    let shortest = 55;
    for (const car of order) {
      if (car.unavailable || (forced && car !== forced)) continue;
      for (const other of order) {
        if (other === car || other.unavailable) continue;
        const distance = separation(car, other, length);
        if (distance < shortest) {
          shortest = distance;
          subject = car;
          rivalId = other.id;
          shot = 'battle';
        }
      }
    }
  }
  return { subject, shot, order, since: seconds, sequence, leaderId, rivalId };
}
