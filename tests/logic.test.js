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

test('featured match: live first, a followed team before others, else followed next, else followed latest', () => {
  const at = (id, o) => parse({ id, ...o });
  const liveA = at('liveA', { state: 'in', date: '2026-12-27T14:00Z' });
  const liveFav = at('liveFav', { state: 'in', date: '2026-12-27T16:00Z', homeId: '99' });
  const soonFav = at('soonFav', { date: '2026-12-27T20:00Z', homeId: '99' });
  const laterFav = at('laterFav', { date: '2026-12-27T22:00Z', homeId: '99' });
  const doneFav = at('doneFav', { state: 'post', date: '2026-12-27T12:00Z', homeId: '99' });
  const done = at('done', { state: 'post' });
  const favs = new Set(['99']);
  assert.equal(L.pickHero([done, liveA, liveFav, soonFav], favs).id, 'liveFav');
  // A followed team's match stays on top even while another match is live.
  assert.equal(L.pickHero([done, liveA, soonFav], favs).id, 'soonFav');
  assert.equal(L.pickHero([done, liveA, doneFav], favs).id, 'doneFav');
  assert.equal(L.pickHero([done, liveA], favs).id, 'liveA');
  assert.equal(L.pickHero([done, laterFav, soonFav, doneFav], favs).id, 'soonFav');
  assert.equal(L.pickHero([done, doneFav], favs).id, 'doneFav');
  assert.equal(L.pickHero([done, soonFav], new Set()), null);
  assert.equal(L.pickHero([], favs), null);
  // A followed team's postponed match is still theirs to feature when there is nothing else.
  const offFav = at('offFav', { state: 'pre', name: 'STATUS_POSTPONED', homeId: '99' });
  assert.equal(L.pickHero([done, offFav], favs).id, 'offFav');
});

test('featured match: equal kick-offs are settled by league order, then home name', () => {
  const live = (id, league, name) => { const m = L.parseMatch(raw({ id, state: 'in', date: '2026-07-20T15:00Z' }), league); m.home.name = name; return m; };
  const a = live('a', 'fra.1', 'Lyon'), b = live('b', 'eng.1', 'Wolves'), c = live('c', 'eng.1', 'Arsenal');
  for (const list of [[a, b, c], [c, b, a], [b, a, c]]) assert.equal(L.pickHero(list, new Set()).id, 'c');
  assert.equal(L.pickHero([a, b], new Set()).id, 'b');
});

test('scoreboard pill: Kick-off before the start, and the stale warning is never dropped', () => {
  const soon = parse(), live = parse({ state: 'in', name: 'STATUS_SECOND_HALF', clock: "67'" });
  assert.equal(L.pillLabel(soon), 'Kick-off');
  assert.equal(L.pillLabel(soon, 'last updated 19:58'), 'Kick-off · last updated 19:58');
  assert.equal(L.pillLabel(live), "67'");
  assert.equal(L.pillLabel(live, 'not up to date'), "67' · not up to date");
  assert.equal(L.pillLabel(parse({ state: 'post' })), 'FT');
});

test('match progress from the clock text', () => {
  const live = (o) => L.progress(parse({ state: 'in', name: 'STATUS_SECOND_HALF', ...o }));
  assert.equal(live({ clock: "45'" }), 0.5);
  assert.ok(Math.abs(live({ clock: "67'" }) - 67 / 90) < 1e-9);
  // Stoppage time is still being played: not a full bar.
  assert.equal(live({ clock: "90'+4'" }), 0.97);
  assert.equal(live({ clock: "120'+2'", name: 'STATUS_OVERTIME' }), 0.97);
  assert.equal(live({ name: 'STATUS_SHOOTOUT', clock: "120'" }), 1);
  // Extra time is measured against 120 minutes from its first minute, and so is the wait before it.
  assert.equal(live({ name: 'STATUS_OVERTIME', clock: "90'" }), 0.75);
  assert.equal(live({ name: 'STATUS_END_OF_REGULATION', clock: "90'" }), 0.75);
  assert.ok(live({ clock: "91'", name: 'STATUS_OVERTIME' }) > 0.75);
  assert.equal(live({ clock: "45'+3'", name: 'STATUS_FIRST_HALF' }), 0.5);
  assert.equal(live({ name: 'STATUS_HALFTIME', clock: "45'" }), 0.5);
  assert.ok(Math.abs(live({ clock: "105'" }) - 105 / 120) < 1e-9);
  assert.equal(live({ clock: '' }), null);
  assert.equal(L.progress(parse({ state: 'post' })), null);
  assert.equal(L.progress(parse()), null);
});

test('picture links: crest sizes, dark versions, league logos and kits', () => {
  const logo = 'https://a.espncdn.com/i/teamlogos/soccer/500/363.png';
  assert.equal(L.crestUrl(logo, 72), 'https://a.espncdn.com/combiner/i?img=/i/teamlogos/soccer/500/363.png&h=72&w=72');
  assert.equal(L.crestUrl(logo, 72, true), 'https://a.espncdn.com/combiner/i?img=/i/teamlogos/soccer/500-dark/363.png&h=72&w=72');
  for (const bad of ['', undefined, null, 42, 'https://example.com/i/teamlogos/soccer/500/363.png', 'https://a.espncdn.com/i/teamlogos/soccer/500/363.png?x=1&y=2', 'javascript:alert(1)'])
    assert.equal(L.crestUrl(bad, 72), '');
  assert.equal(L.leagueLogoUrl(L.LEAGUES[0], 60), 'https://a.espncdn.com/combiner/i?img=/i/leaguelogos/soccer/500/23.png&h=60&w=60');
  assert.match(L.leagueLogoUrl(L.LEAGUES[0], 60, true), /500-dark\/23\.png/);
  assert.equal(L.leagueLogoUrl({ id: 'mine' }, 60), '');
  const kits = { 363: 'https://r2.thesportsdb.com/images/media/team/equipment/abc.png', 1: 'https://example.com/x.png' };
  assert.equal(L.kitUrl(kits, '363'), 'https://r2.thesportsdb.com/images/media/team/equipment/abc.png/small');
  assert.equal(L.kitUrl(kits, '1'), '');
  assert.equal(L.kitUrl(kits, '999'), '');
  assert.equal(L.kitUrl(undefined, '363'), '');
  assert.equal(parse().home.logo, '');
});

test('a followed team’s competitions are read from its schedule and added after the six leagues', async () => {
  const { readFileSync } = await import('node:fs');
  const load = (f) => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url)));
  const found = L.teamLeagues(load('schedule-fixtures.json'), load('schedule-results.json'));
  assert.deepEqual(found.map((l) => l.id).sort(), ['club.friendly', 'eng.1', 'eng.fa', 'eng.league_cup', 'uefa.champions']);
  assert.equal(found.find((l) => l.id === 'eng.fa').name, 'FA Cup');
  assert.equal(found.find((l) => l.id === 'club.friendly').name, 'Friendlies');
  assert.deepEqual(L.teamLeagues(null, {}, { events: [{ league: { slug: '../x', abbreviation: 'Bad' } }, { league: { slug: 'eng.fa' } }, {}] }), []);

  L.setExtraLeagues(found, { 'eng.fa': 40 });
  assert.deepEqual(L.LEAGUES.map((l) => l.id), ['eng.1', 'uefa.champions', 'esp.1', 'ita.1', 'ger.1', 'fra.1', 'eng.fa', 'eng.league_cup', 'club.friendly']);
  assert.equal(L.LEAGUES.find((l) => l.id === 'eng.fa').logo, 40);
  assert.match(L.leagueLogoUrl(L.LEAGUES.find((l) => l.id === 'eng.fa'), 60), /500\/40\.png/);
  assert.equal(L.leagueLogoUrl(L.LEAGUES.find((l) => l.id === 'eng.league_cup'), 60), '');

  // friendlies list only a followed team's matches; a competition no longer on the list is dropped
  const cup = parse({ id: 'cup' }, 'eng.fa');
  const mine = parse({ id: 'mine', homeId: '360' }, 'club.friendly');
  const other = parse({ id: 'other' }, 'club.friendly');
  assert.deepEqual(L.visible([cup, mine, other], new Set(['360'])).map((m) => m.id), ['cup', 'mine']);
  assert.deepEqual(L.buildSections([cup], new Set()).map((s) => s.name), ['FA Cup']);
  L.setExtraLeagues([]);
  assert.equal(L.LEAGUES.length, 6);
  assert.deepEqual(L.visible([cup, mine], new Set(['360'])), []);

  assert.equal(L.logoId('https://a.espncdn.com/i/leaguelogos/soccer/500/40.png'), 40);
  assert.equal(L.logoId('https://example.com/i/leaguelogos/soccer/500/40.png'), null);
  assert.equal(L.logoId(undefined), null);
});

test('a followed competition is listed before the others, even one with a live match', () => {
  const live = L.parseMatch(raw({ id: 'l', state: 'in', date: '2026-07-20T15:00Z' }), 'esp.1');
  const soon = L.parseMatch(raw({ id: 's', state: 'pre', date: '2026-07-20T18:00Z' }), 'fra.1');
  assert.deepEqual(L.buildSections([live, soon], new Set()).map((s) => s.id), ['esp.1', 'fra.1']);
  assert.deepEqual(L.buildSections([live, soon], new Set(), new Set(['fra.1'])).map((s) => s.id), ['fra.1', 'esp.1']);
});
