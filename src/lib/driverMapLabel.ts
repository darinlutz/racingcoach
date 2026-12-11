// Compact surname labels shared by Live Racing and TV maps.
export function driverMapLabel(name: string, ending = false): string {
  const surname = name.trim().split(/\s+/).at(-1)?.replace(/[^\p{L}\p{M}]/gu, '') ?? '';
  const letters = Array.from(surname.toUpperCase());
  return (ending ? letters.slice(-3) : letters.slice(0, 3)).join('') || '?';
}
