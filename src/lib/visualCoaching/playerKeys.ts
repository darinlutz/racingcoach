// The lesson player's keyboard shortcuts (docs/visual-coaching.md, Phase 7), pure so they're tested without a browser.
// They answer only keys pressed inside the player, and never one meant for something else: typing in a field, a key
// with Ctrl, Alt or Cmd, or Space and Enter on a button or the timeline, which already act on their own.

export type PlayerKeyAction = 'toggle' | 'restart' | 'previous' | 'next' | 'stepBack' | 'stepForward';

export const PLAYER_KEYS: Record<PlayerKeyAction, string> = {
  toggle: 'Space k',
  restart: 'Home',
  previous: 'j',
  next: 'l',
  stepBack: 'ArrowLeft',
  stepForward: 'ArrowRight',
};

export function playerKeyAction(
  event: { key: string; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean },
  target: { tagName: string; type?: string; isContentEditable?: boolean } | null
): PlayerKeyAction | null {
  if (event.ctrlKey || event.altKey || event.metaKey) return null;
  const tag = target?.tagName.toUpperCase() ?? '';
  if (target?.isContentEditable || tag === 'TEXTAREA' || tag === 'SELECT') return null;
  // A text field takes every key; the timeline (a range input) its own arrows and Home
  if (tag === 'INPUT') return null;
  const onButton = tag === 'BUTTON' || tag === 'SUMMARY' || tag === 'A';
  switch (event.key) {
    case ' ':
    case 'Spacebar':
      return onButton ? null : 'toggle';
    case 'k':
    case 'K':
      return 'toggle';
    case 'Home':
      return 'restart';
    case 'j':
    case 'J':
      return 'previous';
    case 'l':
    case 'L':
      return 'next';
    case 'ArrowLeft':
      return 'stepBack';
    case 'ArrowRight':
      return 'stepForward';
    default:
      return null;
  }
}
