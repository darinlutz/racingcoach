import assert from 'node:assert/strict';
import test from 'node:test';
import { curbColorsFor, DEFAULT_CURB_COLORS, parseCurbColorAnswer, CURB_PAINT } from '../src/lib/virtualCircuit/curbColors.ts';
import { trackCategoriesOf, TRACK_CATEGORIES } from '../src/lib/trackCategories.ts';

test('curbs are red and white unless the layout or the track says otherwise', () => {
  assert.deepEqual(curbColorsFor({ trackKeys: ['limerock full'] }), DEFAULT_CURB_COLORS);
  assert.deepEqual(curbColorsFor({ trackKeys: ['roadatlanta full'] }), [CURB_PAINT.blue, CURB_PAINT.yellow]);
  assert.deepEqual(curbColorsFor({ trackKeys: ['indianapolis 2022 oval'] }), [CURB_PAINT.blue, CURB_PAINT.white]);
  assert.deepEqual(curbColorsFor({ trackKeys: ['roadatlanta full'], curbColors: ['#FF0000', '#00ff00'] }), ['#ff0000', '#00ff00']);
  assert.deepEqual(curbColorsFor({ trackKeys: ['limerock full'], curbColors: ['red', 'nope'] }), DEFAULT_CURB_COLORS);
});

test("Qwen3-VL's answer is read leniently but never invents a color", () => {
  assert.deepEqual(parseCurbColorAnswer('Sure: {"colors":["Blue","yellow"],"confidence":"high","notes":"striped"}'),
    { colors: [CURB_PAINT.blue, CURB_PAINT.yellow], confidence: 'high', notes: 'striped' });
  assert.equal(parseCurbColorAnswer('{"colors":["red","red"]}'), null);
  assert.equal(parseCurbColorAnswer('{"colors":["purple","white"]}'), null);
  assert.equal(parseCurbColorAnswer('no json'), null);
  assert.equal(parseCurbColorAnswer('{"colors":["red","white"],"confidence":"sure"}').confidence, 'low');
});

test('Rallycross is a Track Type, after Dirt', () => {
  assert.deepEqual(TRACK_CATEGORIES, ['Road Course', 'Oval', 'Dirt', 'Rallycross']);
  assert.deepEqual(trackCategoriesOf([{ category: 'Rallycross' }, { category: 'Oval' }]), ['Road Course', 'Oval', 'Rallycross']);
});
