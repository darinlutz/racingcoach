// TV Broadcast Mode's pure parts (docs/tv-broadcast.md): pairing codes, the remote's D-pad navigation and the
// commentary queue, and each driver's color on the leaderboard and map. npm run test:tv

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  formatPairingCode,
  normalizePairingCode,
  pairingCodeFrom,
  PAIRING_ALPHABET,
  PAIRING_CODE_LENGTH,
} from '../src/lib/tvPairingCode.ts';
import { isBackKey, isPlayPauseKey, keyDirection, nextFocus } from '../src/lib/tvRemote.ts';
import { CommentaryQueue, MAX_LINE_WAIT_MS, toneWav } from '../src/lib/tvAudio.ts';
import { ME_COLOR, paletteColor, sessionCarColors, textOn, watchedDriverColors } from '../src/lib/driverColors.ts';
import { damageBand, damageStatus, fittedTire, fuelStatus, isWetSession, paceLapTime, radarShowing, RADAR_EVERY_MS, RADAR_SHOW_MS } from '../src/lib/liveCarStatus.ts';

const random = () => {
  const bytes = randomBytes(64);
  let i = 0;
  return () => bytes[i++ % bytes.length];
};

describe('pairing codes', () => {
  test('codes are 8 characters of the alphabet, without look-alikes', () => {
    for (let n = 0; n < 500; n++) {
      const code = pairingCodeFrom(random());
      assert.equal(code.length, PAIRING_CODE_LENGTH);
      for (const c of code) assert.ok(PAIRING_ALPHABET.includes(c), c);
    }
    for (const lookAlike of '0O1IL2Z5SQ') assert.ok(!PAIRING_ALPHABET.includes(lookAlike), lookAlike);
  });

  test('bytes past the last whole alphabet are skipped, so each character is equally likely', () => {
    const limit = 256 - (256 % PAIRING_ALPHABET.length);
    const bytes = [255, limit, 0, 1, 2, 3, 4, 5, 6, 7];
    let i = 0;
    assert.equal(pairingCodeFrom(() => bytes[i++]), PAIRING_ALPHABET.slice(0, 8));
  });

  test('shown in two groups and typed in any form', () => {
    assert.equal(formatPairingCode('K7PR4MXT'), 'K7PR-4MXT');
    assert.equal(normalizePairingCode('k7pr-4mxt'), 'K7PR4MXT');
    assert.equal(normalizePairingCode(' K7PR 4MXT '), 'K7PR4MXT');
    assert.equal(normalizePairingCode('K7PR4MX'), null);
    assert.equal(normalizePairingCode('K7PR4MX0'), null);
    assert.equal(normalizePairingCode(''), null);
  });
});

describe('remote control', () => {
  test('D-pad keys, by name or Android key code', () => {
    assert.equal(keyDirection({ key: 'ArrowUp' }), 'up');
    assert.equal(keyDirection({ key: 'Right' }), 'right');
    assert.equal(keyDirection({ keyCode: 40 }), 'down');
    assert.equal(keyDirection({ keyCode: 21 }), 'left');
    assert.equal(keyDirection({ key: 'Enter', keyCode: 13 }), null);
    assert.ok(isBackKey({ key: 'Escape' }));
    assert.ok(isBackKey({ key: 'GoBack' }));
    assert.ok(isBackKey({ keyCode: 4 }));
    assert.ok(!isBackKey({ key: 'Backspace', keyCode: 8 }));
    assert.ok(isPlayPauseKey({ key: 'MediaPlayPause' }));
  });

  // A row of controls along the bottom and a panel's buttons above
  const box = (left, top, width = 100, height = 60) => ({ left, top, width, height });
  const row = [box(0, 1000), box(120, 1000), box(240, 1000), box(800, 1000)];

  test('moves to the nearest control that way', () => {
    assert.equal(nextFocus(row[0], row.slice(1), 'right'), 0);
    assert.equal(nextFocus(row[2], [row[0], row[1], row[3]], 'left'), 1);
    assert.equal(nextFocus(row[3], row.slice(0, 3), 'right'), -1);
  });

  test('prefers a control in line over a closer one off to the side', () => {
    const from = box(0, 500);
    const inLine = box(300, 500);
    const offAxis = box(150, 700);
    assert.equal(nextFocus(from, [offAxis, inLine], 'right'), 1);
  });

  test('up and down go between rows', () => {
    const above = [box(0, 200, 300), box(400, 200, 300)];
    assert.equal(nextFocus(box(450, 1000), above, 'up'), 1);
    assert.equal(nextFocus(box(450, 1000), above, 'down'), -1);
  });
});

describe('commentary queue', () => {
  const line = (text, speaker = 'lead') => ({ speaker, text, audio: 'AAAA' });

  test('plays lines one at a time, in order', () => {
    const queue = new CommentaryQueue();
    queue.push([line('One'), line('Two', 'color')], 0);
    queue.push([line('Three')], 10);
    assert.deepEqual([queue.next(20)?.text, queue.next(30)?.text, queue.next(40)?.text, queue.next(50)], ['One', 'Two', 'Three', null]);
  });

  test('drops lines that waited too long', () => {
    const queue = new CommentaryQueue();
    queue.push([line('Old')], 0);
    queue.push([line('New')], MAX_LINE_WAIT_MS);
    assert.equal(queue.next(MAX_LINE_WAIT_MS + 1)?.text, 'New');
  });

  test('never plays the same words twice in a row, as after a reconnect', () => {
    const queue = new CommentaryQueue();
    queue.push([line('Into the lead!'), line('Into the lead!')], 0);
    assert.equal(queue.size, 1);
    assert.equal(queue.next(1)?.text, 'Into the lead!');
    queue.push([line('Into the lead!'), line('Fastest lap.')], 2);
    assert.equal(queue.next(3)?.text, 'Fastest lap.');
    assert.equal(queue.next(4), null);
  });

  test('clear empties it', () => {
    const queue = new CommentaryQueue();
    queue.push([line('A'), line('B')], 0);
    queue.clear();
    assert.equal(queue.next(1), null);
  });

  test('the test tone is a valid 16-bit mono WAV, silent at volume 0', () => {
    const wav = toneWav(440, 100, 0.3, 8000);
    const view = new DataView(wav.buffer);
    assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
    assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
    assert.equal(view.getUint16(22, true), 1);
    assert.equal(view.getUint32(40, true), 800 * 2);
    assert.equal(wav.length, 44 + 1600);
    const silent = toneWav(440, 100, 0, 8000);
    assert.ok(silent.slice(44).every((b) => b === 0));
  });
});

describe('tires, fuel and the weather radar', () => {
  const compounds = [
    { index: 0, type: 'Soft' },
    { index: 1, type: 'Medium' },
    { index: 2, type: 'Hard' },
    { index: 3, type: 'Intermediate' },
    { index: 4, type: 'Wet' },
  ];
  test('the fitted compound is named from the car’s list', () => {
    assert.equal(fittedTire({ compound: 0, available: compounds }).kind, 'soft');
    assert.equal(fittedTire({ compound: 1, available: compounds }).kind, 'medium');
    assert.equal(fittedTire({ compound: 2, available: compounds }).kind, 'hard');
    assert.equal(fittedTire({ compound: 3, available: compounds }).kind, 'intermediate');
    assert.equal(fittedTire({ compound: 4, available: compounds }).kind, 'wet');
    assert.equal(fittedTire({ compound: 0, available: [{ index: 0, type: 'Dry' }, { index: 1, type: 'Wet' }] }).kind, 'dry');
    assert.equal(fittedTire({ compoundName: 'wet_compound' }).kind, 'wet');
    assert.equal(fittedTire({ compoundName: 'wet_compound' }).name, 'wet');
    assert.equal(fittedTire(null), null);
    assert.equal(fittedTire({}), null);
  });

  test('fuel lasts its laps at the driver’s pace', () => {
    const fuel = fuelStatus({ fuelLevel: 30, fuelLevelPct: 0.5, fuelPerLap: 2.5, lastLapTime: 100, bestLapTime: 98 });
    assert.deepEqual(fuel, { liters: 30, pct: 0.5, lapsLeft: 12, secondsLeft: 1200 });
    // a slow (pit or yellow) last lap isn't the pace
    assert.equal(paceLapTime(140, 98), 98);
    assert.equal(fuelStatus({ fuelLevel: 30, fuelPerLap: null }).lapsLeft, null);
    assert.equal(fuelStatus({ fuelLevel: 30 }).pct, null);
    assert.equal(fuelStatus({ fuelLevel: null }), null);
  });

  test('damage is what the simulator reports, never guessed', () => {
    // iRacing: repair times only, so no areas
    assert.deepEqual(damageStatus({ repairSeconds: 23.44, optionalRepairSeconds: 8, areas: null }), {
      damaged: true,
      areas: null,
      repairSeconds: 23.4,
      optionalRepairSeconds: 8,
      zones: null,
      severity: null,
      confirmed: false,
    });
    assert.equal(damageStatus({ repairSeconds: 0, optionalRepairSeconds: 0 }).damaged, false);
    assert.equal(damageStatus({ repairSeconds: 0, optionalRepairSeconds: 5 }).damaged, true);
    // ACC: the areas hit
    const acc = damageStatus({ areas: { front: false, rear: true, left: false, right: true, centre: false } });
    assert.deepEqual(acc.areas, ['rear', 'right']);
    assert.equal(acc.damaged, true);
    assert.equal(damageStatus({ areas: { front: false, rear: false, left: false, right: false, centre: false } }).damaged, false);
    // iRacing's damage variables (collector 1.116.0): the front hit, with its repair time
    const iracing = damageStatus({ repairSeconds: 30, optionalRepairSeconds: 0, areas: { front: true, rear: false, left: false, right: false, centre: false } });
    assert.deepEqual(iracing.areas, ['front']);
    assert.equal(iracing.repairSeconds, 30);
    assert.equal(damageStatus({ repairSeconds: 12, areas: { front: false, rear: false, left: false, right: false, centre: false } }).damaged, true);
    // nothing reported
    assert.equal(damageStatus(null), null);
    assert.equal(damageStatus({}), null);
  });

  test('impact damage from the accelerations: zones worst first, by severity band', () => {
    const hit = damageStatus({
      repairSeconds: 0,
      impacts: { severity: 8, zones: { left: 2, frontRight: 8, rear: 5 }, lastHit: { zone: 'frontRight', severity: 8, peakG: 22.1 } },
    });
    assert.equal(hit.damaged, true);
    assert.equal(hit.severity, 8);
    assert.deepEqual(hit.zones, [
      { zone: 'frontRight', severity: 8 },
      { zone: 'rear', severity: 5 },
      { zone: 'left', severity: 2 },
    ]);
    // measured, nothing hit: no damage rather than not reported
    const clean = damageStatus({ impacts: { severity: 0, zones: {}, lastHit: null } });
    assert.deepEqual(clean, { damaged: false, areas: null, repairSeconds: null, optionalRepairSeconds: null, zones: [], severity: 0, confirmed: false });
    // iRacing (collector 1.153.0) says no damage, or damage without saying where
    assert.equal(damageStatus({ reported: false, impacts: { severity: 0, zones: {} } }).damaged, false);
    const said = damageStatus({ reported: true, repairSeconds: 0, impacts: { severity: 0, zones: {} } });
    assert.deepEqual([said.damaged, said.confirmed], [true, true]);
    assert.equal(damageBand(1), 'minor');
    assert.equal(damageBand(3), 'minor');
    assert.equal(damageBand(4), 'moderate');
    assert.equal(damageBand(6), 'moderate');
    assert.equal(damageBand(7), 'severe');
    assert.equal(damageBand(10), 'severe');
  });

  test('rain or wet tires make it wet', () => {
    assert.ok(isWetSession({ precipitation: 0.3 }, null));
    assert.ok(isWetSession({ precipitation: 0 }, { kind: 'wet', name: 'Wet' }));
    assert.ok(isWetSession(null, { kind: 'intermediate', name: 'Intermediate' }));
    assert.ok(!isWetSession({ precipitation: 0.01 }, { kind: 'soft', name: 'Soft' }));
  });

  test('the radar shows for 10 seconds of every minute, on the clock', () => {
    const base = Date.UTC(2026, 10, 10, 12, 0, 0);
    assert.ok(radarShowing(base));
    assert.ok(radarShowing(base + RADAR_SHOW_MS - 1));
    assert.ok(!radarShowing(base + RADAR_SHOW_MS));
    assert.ok(!radarShowing(base + RADAR_EVERY_MS - 1));
    assert.ok(radarShowing(base + RADAR_EVERY_MS));
  });
});

describe('driver colors', () => {
  test('every car in a full field gets its own color, the watched drivers keeping theirs', () => {
    const watched = watchedDriverColors([{ userId: 9, isMe: true }, { userId: 4, isMe: false }]);
    assert.equal(watched.get(9), ME_COLOR);
    const byCar = new Map([[3, watched.get(9)], [40, watched.get(4)]]);
    const idxs = Array.from({ length: 64 }, (_, i) => i);
    const colors = sessionCarColors(idxs, byCar);
    assert.equal(colors.size, 64);
    assert.equal(colors.get(3), ME_COLOR);
    assert.equal(colors.get(40), watched.get(4));
    assert.equal(new Set([...colors.values()].map((c) => c.toUpperCase())).size, 64);
    for (const c of colors.values()) assert.match(c, /^#[0-9A-F]{6}$/i);
  });
  test('the same field gives the same colors', () => {
    const a = sessionCarColors([5, 1, 9], new Map());
    const b = sessionCarColors([9, 5, 1], new Map());
    assert.deepEqual([...a.entries()].sort(), [...b.entries()].sort());
    assert.equal(a.get(1), paletteColor(0));
  });
  test('a car has the same color whoever is watched (the collector matches it)', () => {
    const idxs = [0, 2, 5, 7, 11];
    const none = sessionCarColors(idxs, new Map());
    const someone = sessionCarColors(idxs, new Map([[2, ME_COLOR]]));
    for (const idx of [0, 5, 7, 11]) assert.equal(someone.get(idx), none.get(idx));
    assert.equal(none.get(7), paletteColor(3));
    // The made colors past the palette, which DriverColors.cs in the collector must make too
    assert.equal(paletteColor(32), '#E78655');
    assert.equal(paletteColor(33), '#20DF97');
  });
  test('numbers read on their dot', () => {
    assert.equal(textOn('#FFD400'), 'black');
    assert.equal(textOn('#1E3A8A'), 'white');
  });
});


test('map labels always use the first three surname letters', async () => {
  const { driverMapLabel } = await import('../src/lib/driverMapLabel.ts');
  assert.equal(driverMapLabel('Darin Lutz'), 'LUT');
  assert.equal(driverMapLabel('  Alex Smith12  '), 'SMI');
  assert.equal(driverMapLabel('Jo O’Connor'), 'OCO');
  assert.equal(driverMapLabel('Bo Li'), 'LI');
  assert.equal(driverMapLabel(''), '?');
});
