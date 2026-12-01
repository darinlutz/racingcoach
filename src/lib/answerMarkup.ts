// A written AI answer in Markdown (Racecar Analysis), cleaned on the server and split into blocks the page draws
// like Debrief Coach's cards: a section per heading, its paragraphs, bullet and numbered lists and tables. Pure, no
// imports, so Node's test runner runs it directly (scripts/answer-markup.test.mjs). Nothing here is ever inserted as
// HTML: the page renders the blocks' text as React text.

// HTML the models put in Markdown, mostly <br> inside a table cell, as Markdown tables have no line breaks. Only these
// tag names are taken out, so a comparison like "< 2 s" or "weight<power" is left alone.
const HTML_TAG = /<\/?(?:p|div|span|b|strong|i|em|u|ul|ol|li|h[1-6]|small|sup|sub|font|center)\b[^>]*>/gi;
const BREAK = /<br\s*\/?>/gi;
const ENTITIES: Record<string, string> = { '&nbsp;': ' ', '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'" };

// The answer without HTML: a <br> in a table row becomes "; " (the row must stay on one line), in a list item a
// space (it stays one item), elsewhere a new line
export function cleanAnswer(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => {
      const inTable = line.trim().startsWith('|');
      const inList = /^\s*(?:[-*+•]|\d+[.)])\s/.test(line);
      return line
        .replace(BREAK, inTable ? '; ' : inList ? ' ' : '\n')
        .replace(HTML_TAG, '')
        .replace(/&(?:nbsp|amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity);
    })
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Bold and italic runs within a line of text
export type Inline = { text: string; bold?: boolean; italic?: boolean };

export type AnswerBlock =
  | { kind: 'paragraph'; text: Inline[] }
  | { kind: 'list'; ordered: boolean; items: Inline[][] }
  | { kind: 'table'; header: Inline[][]; rows: Inline[][][] };

// A heading and what follows it, up to the next heading; the first has no heading when the answer starts with text
export type AnswerSection = { heading: Inline[] | null; blocks: AnswerBlock[] };

// **bold**, __bold__, *italic* and _italic_; `code` is shown as plain text
export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  const pattern = /\*\*(.+?)\*\*|__(.+?)__|(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?!\w)|(?<![\w_])_(?!\s)(.+?)(?<!\s)_(?!\w)|`([^`]+)`/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0;
    if (at > last) out.push({ text: text.slice(last, at) });
    if (match[1] ?? match[2]) out.push({ text: (match[1] ?? match[2])!, bold: true });
    else if (match[3] ?? match[4]) out.push({ text: (match[3] ?? match[4])!, italic: true });
    else out.push({ text: match[5]! });
    last = at + match[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  // Merge neighbours with the same style, e.g. after a code span
  return out.filter((run) => run.text !== '').reduce<Inline[]>((runs, run) => {
    const prev = runs[runs.length - 1];
    if (prev && !prev.bold === !run.bold && !prev.italic === !run.italic) prev.text += run.text;
    else runs.push({ ...run });
    return runs;
  }, []);
}

const HEADING = /^#{1,6}\s+(.+?)\s*#*$/;
const BULLET = /^\s*[-*+•]\s+(.*)$/;
const NUMBERED = /^\s*\d+[.)]\s+(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
// A line that's all bold, e.g. "**Conclusion**" or "**Conclusion:**", is a heading too, as models often write them so
const BOLD_LINE = /^\s*\*\*([^*]+?)\*\*:?\s*$/;

const cells = (line: string) =>
  line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => parseInline(cell.trim()));

// The cleaned answer as sections of blocks. Lines in a list item that aren't a new item are added to it; a blank
// line ends a paragraph or list.
export function parseAnswer(text: string): AnswerSection[] {
  const sections: AnswerSection[] = [{ heading: null, blocks: [] }];
  const current = () => sections[sections.length - 1];
  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[] } | null = null;
  let table: string[] = [];

  const flush = () => {
    if (paragraph.length > 0) current().blocks.push({ kind: 'paragraph', text: parseInline(paragraph.join(' ')) });
    if (list) current().blocks.push({ kind: 'list', ordered: list.ordered, items: list.items.map(parseInline) });
    if (table.length > 0) {
      const rows = table.filter((line) => !TABLE_RULE.test(line)).map(cells);
      const hasHeader = table.length > 1 && TABLE_RULE.test(table[1]);
      if (rows.length > 0) {
        current().blocks.push(
          hasHeader ? { kind: 'table', header: rows[0], rows: rows.slice(1) } : { kind: 'table', header: [], rows }
        );
      }
    }
    paragraph = [];
    list = null;
    table = [];
  };

  for (const raw of cleanAnswer(text).split('\n')) {
    const line = raw.trimEnd();
    const heading = HEADING.exec(line) ?? BOLD_LINE.exec(line);
    if (heading) {
      flush();
      sections.push({ heading: parseInline(heading[1].replace(/:$/, '')), blocks: [] });
      continue;
    }
    if (line.trim() === '' || RULE.test(line)) {
      flush();
      continue;
    }
    if (TABLE_ROW.test(line) || (table.length > 0 && TABLE_RULE.test(line))) {
      if (table.length === 0) flush();
      table.push(line);
      continue;
    }
    if (table.length > 0) flush();
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      const ordered = Boolean(numbered);
      if (paragraph.length > 0 || (list && list.ordered !== ordered)) flush();
      list ??= { ordered, items: [] };
      list.items.push((bullet ?? numbered)![1].trim());
      continue;
    }
    if (list && /^\s+/.test(raw)) {
      list.items[list.items.length - 1] += ` ${line.trim()}`;
      continue;
    }
    if (list) flush();
    paragraph.push(line.trim());
  }
  flush();
  return sections.filter((section) => section.heading !== null || section.blocks.length > 0);
}
