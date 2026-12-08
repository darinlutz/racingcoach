// Reads the Vocabulary Library's CSV imports: a header row, then one entry per row; quoted fields may hold commas,
// quotes ("") and line breaks; list columns (eventTypes, evidence, disciplines, phases) are separated by | or ;.
// Pure, no imports.

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f !== '')) rows.push(row);
  const [header, ...body] = rows;
  if (!header) return [];
  const keys = header.map((h) => h.trim().replace(/^﻿/, ''));
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? '').replace(/^'(?=[=+\-@])/, '')])));
}

export const VOCAB_CSV_COLUMNS = [
  'id', 'language', 'locale', 'category', 'subcategory', 'phrase', 'definition', 'example', 'intent', 'eventTypes', 'evidence',
  'disciplines', 'role', 'minIntensity', 'maxIntensity', 'phases', 'certainty', 'cooldownSeconds', 'weight', 'enabled', 'source',
  'usageCount', 'lastUsedAt',
];
