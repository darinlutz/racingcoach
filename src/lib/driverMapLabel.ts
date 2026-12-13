// Compact surname labels shared by Live Racing and TV maps.
export function driverMapLabel(name: string): string {
  const surname = name.trim().split(/\s+/).at(-1)?.replace(/[^\p{L}\p{M}]/gu, '') ?? '';
  return Array.from(surname.normalize('NFC').toUpperCase()).slice(0, 3).join('') || '?';
}
