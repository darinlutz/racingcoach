// Reads the AI providers' published deprecation tables for the daily Collector Status email's AI MODEL DEPRECATIONS
// section (src/lib/modelDeprecations.ts fetches them). Pure, no imports, so Node's tests use it directly.
//
// OpenAI: https://developers.openai.com/api/docs/deprecations.md, tables whose rows start with the shutdown date in
// bold (**Jan 14, 2027**), then the affected model IDs in backticks, then (in Upcoming) a status, the recommended
// replacement and the notice date. Anthropic: https://platform.claude.com/docs/en/about-claude/model-deprecations.md,
// a status table (API model name | Current state | Deprecated | Tentative retirement date) and per-announcement
// tables (Retirement date | `model` | `replacement`). Models are matched by exact ID only, never a similar one.

export type ModelNotice = {
  model: string;
  provider: 'OpenAI' | 'Anthropic' | 'DeepSeek';
  // deprecated: still works until shutdownDate; retired: shut down already; unavailable: missing from the
  // provider's model list (retired, renamed, or the key can't use it)
  state: 'deprecated' | 'retired' | 'unavailable';
  shutdownDate: string | null; // YYYY-MM-DD
  replacement: string | null;
};

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// "Jan 14, 2027" or "January 22, 2027" as 2027-01-14; null for anything else ("To be announced", "N/A")
export function parseDocDate(text: string): string | null {
  const match = /([A-Za-z]{3,9})\.?\s+(\d{1,2}),\s*(\d{4})/.exec(text.replace(/\*/g, ''));
  if (!match) return null;
  const month = MONTHS.indexOf(match[1].slice(0, 3).toLowerCase());
  if (month < 0) return null;
  return `${match[3]}-${String(month + 1).padStart(2, '0')}-${match[2].padStart(2, '0')}`;
}

const cellsOf = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
const idsIn = (cell: string) => [...cell.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]);
const stateOn = (date: string, today: string): ModelNotice['state'] => (date <= today ? 'retired' : 'deprecated');

export function parseOpenAIDeprecations(markdown: string, today: string): ModelNotice[] {
  const notices: ModelNotice[] = [];
  for (const line of markdown.split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = cellsOf(line);
    if (cells.length < 3 || !cells[0].includes('**')) continue;
    const date = parseDocDate(cells[0]);
    if (!date) continue;
    // The replacement is the first model ID after the affected ones (the notice date has none)
    const replacement = cells.slice(2).flatMap(idsIn)[0] ?? null;
    for (const model of idsIn(cells[1])) {
      notices.push({ model, provider: 'OpenAI', state: stateOn(date, today), shutdownDate: date, replacement });
    }
  }
  return notices;
}

export function parseAnthropicDeprecations(markdown: string, today: string): ModelNotice[] {
  const replacements = new Map<string, string>();
  const byModel = new Map<string, ModelNotice>();
  for (const line of markdown.split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = cellsOf(line);
    // Announcement rows: Retirement date | `model` | `replacement`
    const ids = cells.flatMap(idsIn).filter((id) => id.startsWith('claude-'));
    if (cells.length === 3 && ids.length === 2) {
      replacements.set(ids[0], ids[1]);
      const date = parseDocDate(cells[0]);
      if (date && !byModel.has(ids[0])) byModel.set(ids[0], { model: ids[0], provider: 'Anthropic', state: stateOn(date, today), shutdownDate: date, replacement: null });
      continue;
    }
    // Status rows: name | Active / Deprecated / Retired | deprecated on | retirement date
    if (cells.length >= 4 && /^claude-[\w.-]+$/.test(cells[0])) {
      const state = cells[1].toLowerCase();
      if (state !== 'deprecated' && state !== 'retired') continue;
      const date = parseDocDate(cells[3]);
      byModel.set(cells[0], {
        model: cells[0],
        provider: 'Anthropic',
        state: state === 'retired' || (date !== null && date <= today) ? 'retired' : 'deprecated',
        shutdownDate: date,
        replacement: null,
      });
    }
  }
  return [...byModel.values()].map((notice) => ({ ...notice, replacement: replacements.get(notice.model) ?? null }));
}

// The notices about the given models, one per model, soonest shutdown first
export function noticesFor(models: readonly string[], notices: readonly ModelNotice[]): ModelNotice[] {
  const wanted = new Set(models);
  const picked = new Map<string, ModelNotice>();
  for (const notice of notices) {
    if (!wanted.has(notice.model)) continue;
    const seen = picked.get(notice.model);
    // A published shutdown beats "unavailable", which only says the model list lacks it
    if (!seen || (seen.state === 'unavailable' && notice.state !== 'unavailable')) picked.set(notice.model, notice);
  }
  return [...picked.values()].sort((a, b) => (a.shutdownDate ?? '0').localeCompare(b.shutdownDate ?? '0') || a.model.localeCompare(b.model));
}
