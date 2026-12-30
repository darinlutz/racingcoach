// The coaches' memory lookup (src/lib/memory/coachMemory.ts): it never throws and never holds a coach up. The
// Memory Service is stood in for, so no database or model is needed.
//   node --experimental-transform-types --no-warnings --test scripts/coach-memory.test.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';

const source = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('coach memory', () => {
  test('the lookup is bounded and falls back to no memory', () => {
    const s = source('src/lib/memory/coachMemory.ts');
    assert.match(s, /Promise\.race\(\[retrieveForUser\(userId/, 'races the retrieval against the time limit');
    // Late or failed, the driver's own newest memories stand in, themselves bounded and never throwing
    assert.equal(s.match(/return await ownMemories\(userId\);/g)?.length, 2);
    assert.match(s, /Promise\.race\(\[\s*ownMemoriesForRadio\(userId,[\s\S]*FALLBACK_MS/);
    assert.match(s, /catch \{\s*return '';/, 'a failed fallback answers no memory');
    assert.doesNotMatch(s, /console\.error/, 'a missing memory is a warning, not an error for the error monitor');
  });

  test('both coaches get the user from the session or upload key, never the request body', () => {
    const debrief = source('src/app/api/debrief-coach/route.ts');
    assert.match(debrief, /getCurrentUser[\s\S]*readDebriefKnowledge\(user, /);
    const knowledge = source('src/lib/debriefKnowledge.ts');
    assert.match(knowledge, /readDriverFile\(user, \{/);
    assert.match(knowledge, /COACH_MEMORY_TIMEOUTS\.debrief/);
    // The radio's engineering answer is shared by Driver Radio and Live Radio's consult tool (src/lib/engineeringTeam.ts);
    // both callers hand it the user from the upload key or the session
    const radio = source('src/lib/engineeringTeam.ts');
    assert.match(radio, /readDriverFile\(user, \{/);
    // The driver file (src/lib/driverFile.ts) reads the memories for all of them
    const file = source('src/lib/driverFile.ts');
    assert.match(file, /coachMemory\(user\.id,/);
    assert.match(source('src/app/api/collector/radio/route.ts'), /authenticateCollector[\s\S]*engineerAnswer\(request, user,/);
    assert.match(source('src/app/api/voice/tools/route.ts'), /getCurrentUser[\s\S]*engineerAnswer\(request, user,/);
    assert.match(radio, /COACH_MEMORY_TIMEOUTS\.live/, 'the radio gets the short limit');
    for (const s of [debrief, knowledge, radio, file]) assert.doesNotMatch(s, /coachMemory\([^)]*body\./);
  });

  test('memories go in the driver’s message, with the rule that explains them', () => {
    const debrief = source('src/lib/debriefCoach.ts');
    assert.match(debrief, /memoryRule\(memory\)/);
    assert.match(debrief, /content: `\$\{memory\.trim\(\)/, 'the debrief request starts with the memories');
    const engineer = source('src/lib/raceEngineer.ts');
    assert.match(engineer, /memoryRule\(input\.memory/);
    assert.match(engineer, /const content = \[\s*\.\.\.\(input\.memory\?\.trim\(\)/, 'the radio message starts with the memories');
  });
});
