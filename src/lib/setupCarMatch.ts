import { IRACING_CARS } from './carPictures.ts';

// Which Car Data car a setup is for, for the Setups page's Car type and Car filter (SetupCarFilter.tsx): the car whose
// name is one of the names iRacing gives the setup's car path (IRACING_CARS), or the setup's own car name; accents,
// case and punctuation aside, never a similar name. Pure, no I/O.

export const carNameKey = (name: string) =>
  name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/^\[legacy\]\s*/, '')
    .replace(/[^a-z0-9]+/g, '');

const pathKey = (carPath: string) => carPath.trim().toLowerCase().split(/[\\/\s]+/).filter(Boolean).join(' ');
const NAMES_BY_PATH = new Map(IRACING_CARS.map(([carPath, , ...names]) => [pathKey(carPath), names.map(carNameKey)]));

// Every name a setup's car goes by, as keys
export function setupCarKeys(setup: { car: string | null; carKey: string | null }): Set<string> {
  const keys = new Set<string>(setup.carKey ? (NAMES_BY_PATH.get(pathKey(setup.carKey)) ?? []) : []);
  if (setup.car?.trim()) keys.add(carNameKey(setup.car));
  keys.delete('');
  return keys;
}

// Whether a setup is for the Car Data car named carName
export const setupIsForCar = (setup: { car: string | null; carKey: string | null }, carName: string) => setupCarKeys(setup).has(carNameKey(carName));

// Whether two setups are for the same car: the same car path when both have one, else a name either goes by in common
export function sameSetupCar(a: { car: string | null; carKey: string | null }, b: { car: string | null; carKey: string | null }): boolean {
  if (a.carKey && b.carKey) return pathKey(a.carKey) === pathKey(b.carKey);
  const keys = setupCarKeys(b);
  return [...setupCarKeys(a)].some((k) => keys.has(k));
}

// The setup pickers' order: by car name (setups with no car last), then by setup name
export function byCarThenName(a: { car: string | null; name: string }, b: { car: string | null; name: string }): number {
  const ca = a.car?.trim() ?? '';
  const cb = b.car?.trim() ?? '';
  if (!ca !== !cb) return ca ? -1 : 1;
  return ca.localeCompare(cb, undefined, { sensitivity: 'base' }) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
}
