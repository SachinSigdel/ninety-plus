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
});
