// Each driver's color on Live Racing and TV Broadcast Mode, the same on the leaderboard and the track map, so the
// cars can be told apart. The RacingCoach.app drivers the account watches keep their own colors (the account's own
// red, the others in turn by account); every other car in the session gets a color of its own, by its place among
// the session's cars, from DRIVER_PALETTE, never one a watched driver has. Past the palette, colors are made by the golden angle round the
// hue wheel, so even a full field gets distinct ones. No imports, so the server and the browser both use it.

export const ME_COLOR = '#DE3341';
export const WATCHED_COLORS = ['#3B8BFF', '#2EB872', '#E3A82B', '#A855F7', '#14B8A6', '#F97316', '#EC4899', '#84CC16'];

// Well apart from each other and from the watched drivers' colors first, then nearer shades
export const DRIVER_PALETTE = [
  '#00C2FF', '#FFD400', '#7CFF4F', '#FF6FD8', '#9B8CFF', '#FF8A5B', '#2DE2C4', '#C6A15B',
  '#5B7CFF', '#E0E0E0', '#FF4F7B', '#B8F15A', '#38BDF8', '#FDBA74', '#C084FC', '#4ADE80',
  '#F472B6', '#FACC15', '#22D3EE', '#A3E635', '#FB7185', '#818CF8', '#FCA5A5', '#5EEAD4',
  '#D8B4FE', '#FDE68A', '#93C5FD', '#86EFAC', '#F9A8D4', '#FFB020', '#6EE7B7', '#A5B4FC',
];

const GOLDEN_ANGLE = 137.508;

function hslHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`.toUpperCase();
}

// The n-th color of the palette, then made ones
export function paletteColor(n: number): string {
  if (n < DRIVER_PALETTE.length) return DRIVER_PALETTE[n];
  const i = n - DRIVER_PALETTE.length;
  return hslHex((i * GOLDEN_ANGLE + 20) % 360, 0.75, i % 2 === 0 ? 0.62 : 0.5);
}

// The watched drivers' colors, by account: the account's own red, the others in turn by account ID
export function watchedDriverColors(drivers: { userId: number; isMe: boolean }[]): Map<number, string> {
  const colors = new Map<number, string>();
  let next = 0;
  for (const d of [...drivers].sort((a, b) => a.userId - b.userId)) {
    colors.set(d.userId, d.isMe ? ME_COLOR : WATCHED_COLORS[next++ % WATCHED_COLORS.length]);
  }
  return colors;
}

// Every car's color in one session: the watched drivers' cars (by car index) keep theirs, and each other car gets the
// palette's color at its place among all the session's cars by car index, so every viewer, and the collector's own
// Live Racing tab (DriverColors.cs, which must match), gives a car the same color whoever is watched. A color already
// taken (never, with today's palette) gives way to one past the field's
export function sessionCarColors(carIdxs: number[], watched: Map<number, string>): Map<number, string> {
  const colors = new Map<number, string>(watched);
  const taken = new Set([...watched.values()].map((c) => c.toUpperCase()));
  const sorted = [...new Set(carIdxs)].sort((a, b) => a - b);
  let extra = sorted.length;
  sorted.forEach((idx, rank) => {
    if (colors.has(idx)) return;
    let color = paletteColor(rank);
    while (taken.has(color.toUpperCase())) color = paletteColor(extra++);
    taken.add(color.toUpperCase());
    colors.set(idx, color);
  });
  return colors;
}

// Black or white, whichever reads better on the color (a car number on its dot)
export function textOn(color: string): string {
  const hex = color.replace('#', '');
  if (!/^[0-9a-fA-F]{6}$/.test(hex)) return 'black';
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const luminance = 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  return luminance > 0.18 ? 'black' : 'white';
}
