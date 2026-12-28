import type { StudioCommand, StudioState } from '@/lib/carEnhancement/contracts';
import type { Dictionary } from '@/lib/i18n/dictionaries/en';

export type Model = StudioState['models'][number];
export type Command = (command: StudioCommand) => Promise<boolean>;
export type Labels = Dictionary['carEnhancement'];
export const panel = 'min-w-0 space-y-3 rounded-xl border border-border bg-card p-4';
export const button = 'rounded-md border border-border bg-secondary px-3 py-2 font-semibold hover:text-primary disabled:opacity-40';
export const primary = 'rounded-md bg-primary px-4 py-2 font-semibold text-white hover:bg-primary-strong disabled:opacity-40';
export const field = 'mt-1 block w-full min-w-0 rounded-md border border-border bg-background px-2 py-2 text-foreground';
export const heading = 'font-display text-lg font-bold';
export const code = 'max-h-80 overflow-auto whitespace-pre-wrap break-all rounded-md bg-background p-3 text-xs';
export const link = 'font-semibold text-primary hover:underline';
export const statusText = (t: Labels, state: string) => Object.hasOwn(t, state) ? t[state as keyof Labels] : state;
// The studio's routes answer 401 or 404 once the Admin's sign-in has ended (sessions last 7 days), which would
// otherwise show as a bare "Not found" and look like Meshy or the worker failing
export const signedOut = (status: number) => status === 401 || status === 404;
