import test from 'node:test';
import assert from 'node:assert/strict';
import * as L from '../app/logic.js';

const raw = (o = {}) => ({
  id: o.id ?? '1', date: o.date ?? '2026-12-27T14:00Z',
  status: { displayClock: o.clock ?? "0'", type: { name: o.name ?? 'STATUS_SCHEDULED', state: o.state ?? 'pre', shortDetail: o.short ?? '' } },
  competitions: [{ details: o.details, competitors: [
    { homeAway: 'away', score: '3', shootoutScore: o.pens?.[1], team: { id: '20', shortDisplayName: 'Away', color: 'zzz' } },
    { homeAway: 'home', score: '1', shootoutScore: o.pens?.[0], team: { id: o.homeId ?? '10', shortDisplayName: 'Home', color: '87cced' } }] }],
});
const parse = (o, league = 'eng.1') => L.parseMatch(raw(o), league);

test('home and away come from homeAway, not list order', () => {
  const m = parse();
  assert.equal(m.home.name, 'Home'); assert.equal(m.home.score, 1); assert.equal(m.away.score, 3);
  assert.equal(m.home.color, '#87cced'); assert.equal(m.away.color, '#8a8fa3');
});

test('status labels', () => {
  const live = { state: 'in', name: 'STATUS_SECOND_HALF', clock: "63'" };
  assert.equal(L.statusLabel(parse(live)), "63'");
  assert.equal(L.statusLabel(parse({ state: 'in', name: 'STATUS_HALFTIME', clock: "45'" })), 'HT');
  assert.equal(L.statusLabel(parse({ state: 'post', name: 'STATUS_FULL_TIME', short: 'FT' })), 'FT');
  assert.equal(L.statusLabel(parse({ state: 'post', name: 'STATUS_FINAL_AET', short: 'AET' })), 'AET');
  assert.equal(L.statusLabel(parse({ state: 'post', name: 'STATUS_FINAL_PEN', short: 'FT-Pens', pens: [4, 3] })), 'Pens');
  assert.equal(L.statusLabel(parse({ state: 'post', name: 'STATUS_POSTPONED' })), 'Postponed');
});

test('events: own goals and penalties are labelled, shootout kicks dropped', () => {
  const d = (x) => ({ clock: { displayValue: "7'" }, team: { id: '10' }, athletesInvolved: [{ displayName: 'P' }], ...x });
  const m = parse({ details: [d({ scoringPlay: true, ownGoal: true }), d({ scoringPlay: true, penaltyKick: true }),
    d({ scoringPlay: true, penaltyKick: true, shootout: true }), d({ redCard: true }), d({ yellowCard: true })] });
  assert.deepEqual(m.events.map((e) => [e.kind, e.note]),
    [['goal', 'own goal'], ['goal', 'penalty'], ['red', ''], ['yellow', '']]);
});

test('a malformed match is skipped; a malformed feed throws', () => {
  assert.equal(L.parseFeed({ events: [{ id: 'x' }, raw()] }, 'eng.1').length, 1);
  assert.throws(() => L.parseFeed({ code: 400 }, 'eng.1'));
});

test('feed dates cover the whole local day', () => {
  const day = new Date(2026, 11, 27);
  const want = { UTC: ['20261227'], 'Asia/Kathmandu': ['20261226', '20261227'], 'America/New_York': ['20261227', '20261228'] };
  assert.deepEqual(L.feedDates(day), want[process.env.TZ] ?? L.feedDates(day));
});

test('matches are kept only on their local day', () => {
  const m = parse({ date: '2026-12-27T20:00Z' });
  const local = new Date(m.kickoff);
  assert.equal(L.onDay([m], local).length, 1);
  assert.equal(L.onDay([m], new Date(local.getTime() + 86400000)).length, 0);
});

test('favourites pinned once, live first, live leagues first', () => {
  const list = [parse({ id: 'done', state: 'post' }), parse({ id: 'live', state: 'in' }, 'fra.1'),
    parse({ id: 'fav', homeId: '99' }), parse({ id: 'live2', state: 'in' }), ];
  const s = L.buildSections(list, new Set(['99']));
  assert.deepEqual(s.map((x) => [x.id, x.matches.map((m) => m.id)]),
    [['mine', ['fav']], ['eng.1', ['live2', 'done']], ['fra.1', ['live']]]);
});

test('polls fast only while a match is live or due', () => {
  const k = Date.parse('2026-12-27T14:00Z');
  assert.equal(L.pollDelay([parse()], k + 60000), 15000);
  assert.equal(L.pollDelay([parse()], k - 3600000), 300000);
  assert.equal(L.pollDelay([parse({ state: 'in' })], k), 15000);
  assert.equal(L.pollDelay([parse({ state: 'post' })], k), 300000);
  assert.equal(L.pollDelay([], k), 300000);
});

test('the slow poll never sleeps through a kick-off', () => {
  const k = Date.parse('2026-12-27T14:00Z');
  // 2 min 1 s before kick-off the match is not due yet: wake 1 s later, when it is, not 5 minutes later.
  assert.equal(L.pollDelay([parse()], k - 121000), 1000);
  assert.equal(L.pollDelay([parse()], k - 4 * 60000), 2 * 60000);
  assert.equal(L.pollDelay([parse({ state: 'post' }), parse({ date: '2026-12-27T16:00Z' }), parse()], k - 4 * 60000), 2 * 60000);
  assert.equal(L.pollDelay([parse()], k + 4 * 3600000), 300000, 'a match that never started is left alone');
  assert.equal(L.pollDelay([parse({ date: 'nonsense' })], k), 300000);
});

test('a delayed or suspended match is watched like one that is due; a postponed one is not', () => {
  const k = Date.parse('2026-12-27T14:00Z');
  for (const name of ['STATUS_DELAYED', 'STATUS_SUSPENDED']) {
    const m = parse({ name, state: 'in' });
    assert.equal(m.state, 'off');
    assert.equal(L.isActive(m, k + 30 * 60000), true);
    assert.equal(L.isActive(m, k + 4 * 3600000), false);
    assert.equal(L.pollDelay([m], k + 30 * 60000), 15000);
  }
  assert.equal(L.isActive(parse({ name: 'STATUS_POSTPONED' }), k + 60000), false);
  assert.equal(L.isActive(parse({ name: 'STATUS_ABANDONED', state: 'post' }), k + 60000), false);
});

test('an open match: lineups are fetched again before kick-off until known, details while it is on', () => {
  const k = Date.parse('2026-12-27T14:00Z');
  assert.equal(L.detailDelay(parse(), false, k - 3 * 3600000), null, 'too early for lineups');
  assert.equal(L.detailDelay(parse(), false, k - 60 * 60000), 60000);
  assert.equal(L.detailDelay(parse(), true, k - 60 * 60000), null, 'both lineups known');
  assert.equal(L.detailDelay(parse(), true, k - 60000), 30000, 'due to start');
  assert.equal(L.detailDelay(parse({ state: 'in' }), true, k + 60 * 60000), 30000);
  assert.equal(L.detailDelay(parse({ state: 'post' }), true, k + 2 * 3600000), null);
  assert.equal(L.detailDelay(parse({ name: 'STATUS_SUSPENDED', state: 'in' }), true, k + 60000), null);
});

test('a suspended or abandoned match keeps its score once something happened', () => {
  const goal = [{ scoringPlay: true, clock: { displayValue: "7'" }, team: { id: '20' } }];
  assert.equal(L.started(parse({ state: 'in' })), true);
  assert.equal(L.started(parse({ state: 'post' })), true);
  assert.equal(L.started(parse()), false);
  assert.equal(L.started(parse({ name: 'STATUS_SUSPENDED', state: 'in' })), true, 'fixture has a 1-3 score');
  const blank = parse({ name: 'STATUS_POSTPONED' });
  blank.home.score = blank.away.score = 0;
  assert.equal(L.started(blank), false);
  const early = parse({ name: 'STATUS_ABANDONED', state: 'post', details: [{ yellowCard: true, clock: { displayValue: "3'" }, team: { id: '10' } }] });
  early.home.score = early.away.score = 0;
  assert.equal(L.started(early), true);
  assert.equal(L.started(parse({ name: 'STATUS_ABANDONED', state: 'post', details: goal })), true);
});

test('a row read aloud names both teams with their scores', () => {
  const red = [{ redCard: true, clock: { displayValue: "50'" }, team: { id: '20' } }];
  assert.equal(L.spoken(parse({ state: 'post', short: 'FT' })), 'Home 1, Away 3, full time');
  assert.equal(L.spoken(parse({ state: 'in', name: 'STATUS_HALFTIME' })), 'Home 1, Away 3, half time');
  assert.equal(L.spoken(parse({ state: 'in', name: 'STATUS_SECOND_HALF', clock: "63'", details: red })), "Home 1, Away 3, 1 red card, 63'");
  assert.equal(L.spoken(parse({ state: 'post', name: 'STATUS_FINAL_PEN', short: 'FT-Pens', pens: [4, 3] })), 'Home 1 (4 on penalties), Away 3 (3 on penalties), penalties');
  const soon = parse();
  assert.equal(L.spoken(soon), `Home, Away, kick-off ${L.kickoffTime(soon)}`);
  const off = parse({ name: 'STATUS_POSTPONED' });
  off.home.score = off.away.score = 0;
  assert.equal(L.spoken(off), 'Home, Away, Postponed');
});

test('day differences are whole calendar days, across a clock change too', () => {
  assert.equal(L.dayDiff(new Date(2026, 11, 27), new Date(2026, 11, 27, 23, 59)), 0);
  assert.equal(L.dayDiff(new Date(2026, 11, 27), new Date(2026, 11, 28, 0, 5)), -1);
  assert.equal(L.dayDiff(new Date(2027, 0, 1), new Date(2026, 11, 31)), 1);
  assert.equal(L.dayDiff(new Date(2026, 2, 30), new Date(2026, 2, 28)), 2);
  assert.equal(L.dayDiff(L.dayFromOffset(-1, new Date(2026, 2, 1)), new Date(2026, 2, 1)), -1);
});
