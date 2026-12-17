// The daily email's AI model deprecation check (src/lib/modelDeprecationRules.ts) and the retired models'
// replacements (src/lib/aiModelList.ts; their prices are checked by tsc, AI_MODEL_PRICES being a Record of AiModel).
// Pure: no network or database.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { noticesFor, parseAnthropicDeprecations, parseDocDate, parseOpenAIDeprecations } from '../src/lib/modelDeprecationRules.ts';
import { AI_MODELS, currentAiModel, isOpenAIReasoningModel, RETIRED_AI_MODELS } from '../src/lib/aiModelList.ts';

const OPENAI = `
## Upcoming deprecations
| Shutdown date    | Affected model | Status | Recommended replacement | Notice date  |
| ---------------- | -------------- | ------ | ----------------------- | ------------ |
| **Jan 14, 2027** | <a id="x"></a>\`gpt-4o\`, \`gpt-4o-2024-08-06\` | Deprecated | \`gpt-6-luna\` | Oct 14, 2026 |
| **Jan 11, 2027** | GPT-5.2 with EU data residency and \`service_tier: fast\` | Deprecated | The same models | Nov 18, 2026 |
## Past deprecations
| Shutdown date | Affected model | Recommended replacement | Notice date |
| --- | --- | --- | --- |
| **Dec 11, 2026** | \`gpt-5-nano\`, \`gpt-5-nano-2025-08-07\` | \`gpt-6-luna\` | Jun 11, 2026 |
`;

const ANTHROPIC = `
| API model name | Current state | Deprecated | Tentative retirement date |
| :---- | :---- | :---- | :---- |
| claude-opus-5-5 | Active | N/A | Not sooner than September 22, 2027 |
| claude-opus-4-5-20251101 | Deprecated | November 23, 2026 | January 22, 2027 |
| claude-sonnet-4-5-20250929 | Retired | September 30, 2026 | November 30, 2026 |

| Retirement date | Deprecated model | Recommended replacement |
| ----- | ----- | ----- |
| January 22, 2027 | \`claude-opus-4-5-20251101\` | \`claude-opus-5-5\` |
`;

test('dates', () => {
  assert.equal(parseDocDate('**Jan 14, 2027**'), '2027-01-14');
  assert.equal(parseDocDate('January 22, 2027'), '2027-01-22');
  assert.equal(parseDocDate('To be announced'), null);
});

test('OpenAI: deprecated and retired models with their replacements', () => {
  const notices = parseOpenAIDeprecations(OPENAI, '2026-12-16');
  const by = Object.fromEntries(notices.map((n) => [n.model, n]));
  assert.deepEqual(by['gpt-4o'], { model: 'gpt-4o', provider: 'OpenAI', state: 'deprecated', shutdownDate: '2027-01-14', replacement: 'gpt-6-luna' });
  assert.equal(by['gpt-5-nano'].state, 'retired');
  assert.equal(by['gpt-5-nano'].replacement, 'gpt-6-luna');
  assert.equal(by['gpt-6-luna'], undefined, 'a replacement is not itself deprecated');
});

test('Anthropic: status table and replacements; active models left out', () => {
  const notices = parseAnthropicDeprecations(ANTHROPIC, '2026-12-16');
  const by = Object.fromEntries(notices.map((n) => [n.model, n]));
  assert.equal(by['claude-opus-5-5'], undefined);
  assert.deepEqual(by['claude-opus-4-5-20251101'], {
    model: 'claude-opus-4-5-20251101', provider: 'Anthropic', state: 'deprecated', shutdownDate: '2027-01-22', replacement: 'claude-opus-5-5',
  });
  assert.equal(by['claude-sonnet-4-5-20250929'].state, 'retired');
});

test('only the watched models, exact IDs, a published date over "unavailable"', () => {
  const notices = [
    ...parseOpenAIDeprecations(OPENAI, '2026-12-16'),
    { model: 'gpt-4o', provider: 'OpenAI', state: 'unavailable', shutdownDate: null, replacement: null },
  ];
  const picked = noticesFor(['gpt-4o', 'gpt-4o-mini', 'gpt-5.4'], notices);
  assert.deepEqual(picked.map((n) => [n.model, n.state]), [['gpt-4o', 'deprecated']]);
});

test('retired models are replaced and no longer offered', () => {
  assert.equal(currentAiModel('gpt-5-nano'), 'deepseek-flash');
  assert.equal(currentAiModel('gpt-5-mini'), 'gpt-6.1-terra');
  assert.equal(currentAiModel('gpt-5'), 'gpt-6.2-sol');
  assert.equal(currentAiModel('gpt-5.4'), 'gpt-5.4');
  for (const [retired, replacement] of Object.entries(RETIRED_AI_MODELS)) {
    assert.ok(!AI_MODELS.includes(retired), retired);
    assert.ok(AI_MODELS.includes(replacement), replacement);
  }
  for (const model of ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol']) {
    assert.ok(AI_MODELS.includes(model));
    assert.ok(isOpenAIReasoningModel(model), model);
  }
  assert.ok(isOpenAIReasoningModel('gpt-5.4'));
  assert.ok(!isOpenAIReasoningModel('gpt-4o-mini'));
  assert.ok(!isOpenAIReasoningModel('gpt-4.1'));
});
