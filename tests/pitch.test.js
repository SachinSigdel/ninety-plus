import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSummary } from '../app/match.js';
import { pitchDots, inkOn, statBars, playerNotes } from '../app/pitch.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/summary-finished.json', import.meta.url)));
const { lineups, stats } = parseSummary(fx, '388', '363');
const at = (dots, name) => dots.find((d) => d.player.short === name);

test('away side at the bottom: own left is the viewer\'s left, keeper nearest the bottom', () => {
  const d = pitchDots(lineups.away, 'bottom');
  assert.equal(d.length, 11);
  assert.ok(at(d, 'Chavarría').x < at(d, 'Gusto').x, 'left back left of right back');
  assert.ok(at(d, 'Martínez').y > at(d, 'Lacroix').y, 'keeper below defence');
  assert.ok(at(d, 'João Pedro').y < at(d, 'Rogers').y, 'striker nearest halfway');
  assert.ok(d.every((p) => p.y > 50 && p.y < 100 && p.x > 0 && p.x < 100));
});

test('home side at the top is mirrored: own left is the viewer\'s right', () => {
  const d = pitchDots(lineups.home, 'top');
  assert.equal(d.length, 11);
  assert.ok(at(d, 'Mfuni').x > at(d, 'van Ewijk').x, 'left midfielder on the viewer\'s right');
  assert.ok(at(d, 'Rushworth').y < at(d, 'Thomas').y, 'keeper above defence');
  assert.ok(d.every((p) => p.y > 0 && p.y < 50));
});

test('rows of one to five stay inside the pitch and do not overlap', () => {
  const P = (n) => Array.from({ length: n }, (_, i) => ({ short: `p${i}` }));
  for (const rows of [[P(1), P(5), P(4), P(1)], [P(1), P(3), P(1), P(4), P(2)], [P(1), P(4), P(1), P(2), P(1), P(2)], [P(2)], []]) {
    const d = pitchDots({ rows }, 'bottom');
    assert.equal(d.length, rows.flat().length);
    for (const a of d) {
      assert.ok(a.x - a.width / 2 >= -0.001 && a.x + a.width / 2 <= 100.001);
      for (const b of d) if (a !== b && a.y === b.y) assert.ok(Math.abs(a.x - b.x) >= Math.min(a.width, b.width) - 0.001);
    }
    const ys = [...new Set(d.map((p) => p.y))];
    for (let i = 1; i < ys.length; i++) assert.ok(Math.abs(ys[i] - ys[i - 1]) >= 7.5, 'rows far enough apart for a dot and a name');
  }
  assert.deepEqual(pitchDots(null, 'top'), []);
});

test('ink colour suits the kit', () => {
  assert.equal(inkOn('#000000'), '#ffffff');
  assert.equal(inkOn('#144992'), '#ffffff');
  assert.equal(inkOn('#ffffff'), '#000000');
  assert.equal(inkOn('#87cced'), '#000000');
  assert.equal(inkOn('nonsense'), '#ffffff');
  // Mid reds and greens sit closest to the switch; every kit colour must still give a readable shirt number.
  const lin = (h) => { const c = parseInt(h, 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  for (const kit of ['#e62333', '#ef0107', '#ee2523', '#e03a3e', '#2e8b57', '#da020e', '#6cabdd', '#f0b323', '#7a263a']) {
    const lum = 0.2126 * lin(kit.slice(1, 3)) + 0.7152 * lin(kit.slice(3, 5)) + 0.0722 * lin(kit.slice(5, 7));
    const ink = inkOn(kit) === '#ffffff' ? 1 : 0;
    assert.ok((Math.max(lum, ink) + 0.05) / (Math.min(lum, ink) + 0.05) >= 4.5, kit);
  }
});

test('stat bars: shares for counts, own value for percentages, never NaN', () => {
  const by = Object.fromEntries(stats.map((s) => [s.key, statBars(s)]));
  assert.deepEqual(by.possession, { home: 28.1, away: 71.9 });
  assert.deepEqual(by.passAccuracy, { home: 72.2, away: 89.4 });
  assert.ok(Math.abs(by.corners.home - 83.33) < 0.01 && Math.abs(by.corners.away - 16.67) < 0.01);
  assert.deepEqual(by.redCards, { home: 0, away: 0 });
  assert.deepEqual(statBars({ home: NaN, away: 3, percent: true }), { home: 0, away: 3 });
});

test('player notes', () => {
  const jp = lineups.away.rows.flat().find((p) => p.short === 'João Pedro');
  assert.deepEqual(playerNotes(jp), ["off 66'", '3 goals']);
  const mc = lineups.home.bench.find((p) => p.short === 'Mason-Clark');
  assert.deepEqual(playerNotes(mc), ["on 75'", 'goal']);
  assert.deepEqual(playerNotes({ on: null, off: null, goals: 0, ownGoals: 1, assists: 0, yellow: true, red: true }), ['own goal', 'second yellow, sent off']);
});
