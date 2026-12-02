// The Racecar Analysis answer's cleaning and parsing (src/lib/answerMarkup.ts): run with npm run test:answer-markup
import assert from 'node:assert/strict';
import test from 'node:test';
import { cleanAnswer, parseAnswer, parseInline } from '../src/lib/answerMarkup.ts';

test('takes <br> out: "; " in a table row, a new line elsewhere', () => {
  assert.equal(cleanAnswer('| Car | Notes |\n|---|---|\n| GT3 | fast<br>light<br/>agile |'), '| Car | Notes |\n|---|---|\n| GT3 | fast; light; agile |');
  assert.equal(cleanAnswer('First line<br>Second line<BR />Third'), 'First line\nSecond line\nThird');
  assert.ok(!cleanAnswer('a <br> b <strong>c</strong> &amp; d').includes('<'));
});

test('leaves comparisons with < and > alone', () => {
  assert.equal(cleanAnswer('Gap < 2 s and power>weight'), 'Gap < 2 s and power>weight');
});

test('bold and italic runs', () => {
  assert.deepEqual(parseInline('The **Mercedes** is *lighter*'), [
    { text: 'The ' },
    { text: 'Mercedes', bold: true },
    { text: ' is ' },
    { text: 'lighter', italic: true },
  ]);
  assert.deepEqual(parseInline('2 * 3 = 6'), [{ text: '2 * 3 = 6' }]);
});

test('sections, paragraphs, lists and tables', () => {
  const sections = parseAnswer(
    [
      'Short intro.',
      '',
      '## Car data',
      '- **Ferrari 296**: 600 bhp',
      '- Porsche 911<br>lighter',
      '',
      '**Conclusion:**',
      '1. First',
      '2. Second',
      '',
      '| A | B |',
      '|---|---|',
      '| 1 | 2 |',
    ].join('\n')
  );
  assert.equal(sections.length, 3);
  assert.equal(sections[0].heading, null);
  assert.equal(sections[0].blocks[0].kind, 'paragraph');
  assert.deepEqual(sections[1].heading, [{ text: 'Car data' }]);
  const list = sections[1].blocks[0];
  assert.equal(list.kind, 'list');
  assert.equal(list.ordered, false);
  // the <br> in a list item stays in that item
  assert.equal(list.items.length, 2);
  assert.deepEqual(list.items[1], [{ text: 'Porsche 911 lighter' }]);
  assert.deepEqual(sections[2].heading, [{ text: 'Conclusion' }]);
  assert.equal(sections[2].blocks[0].kind, 'list');
  assert.equal(sections[2].blocks[0].ordered, true);
  const table = sections[2].blocks[1];
  assert.equal(table.kind, 'table');
  assert.deepEqual(table.header, [[{ text: 'A' }], [{ text: 'B' }]]);
  assert.deepEqual(table.rows, [[[{ text: '1' }], [{ text: '2' }]]]);
  // no text anywhere still holds a tag
  assert.ok(!JSON.stringify(sections).includes('<br'));
});
