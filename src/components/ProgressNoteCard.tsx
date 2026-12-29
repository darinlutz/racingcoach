import { Radio } from 'lucide-react';
import LocalTime from '@/components/LocalTime';
import type { DriverRatingText } from '@/lib/i18n/dictionaries/driverRatingText';
import type { ProgressNoteView } from '@/lib/progressNotes/progressNote';

// My Dashboard's Since Your Last Session card, under the Driver Rating: the progress note the progress agent wrote
// after the driver's newest settled session (src/lib/progressNotes/), its two practice items, and whether the
// collector's pit briefing has said it yet. Server rendered.
// radio: whether the account has the In-Car AI Coach, whose pit briefing says it
export default function ProgressNoteCard({ note, t, radio }: { note: ProgressNoteView; t: DriverRatingText['progress']; radio: boolean }) {
  const [track, car] = [note.track, note.car];
  return (
    <div className="dash-card space-y-4 p-6 sm:p-8" data-testid="progress-note">
      <p className="dash-label text-muted-foreground">
        {track} · {car} · <LocalTime iso={note.endedAt} format="dateTime" />
      </p>
      {note.note && <p className="max-w-3xl text-lg leading-relaxed">{note.note}</p>}
      {note.practice.length > 0 && (
        <section className="border-t border-border pt-4">
          <h3 className="font-bold text-green-400">{note.practice.length === 2 ? t.practiceTitle : t.practiceTitleOne}</h3>
          <ol className="mt-3 list-decimal space-y-3 pl-5 text-base leading-relaxed text-foreground">
            {note.practice.map((item) => (
              <li key={item.area}>
                <span className="font-semibold">{item.area}: </span>
                {item.text}
              </li>
            ))}
          </ol>
        </section>
      )}
      {(radio || note.playedAt) && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Radio className="size-4" aria-hidden />
          {note.playedAt ? t.played : t.waiting}
        </p>
      )}
    </div>
  );
}
