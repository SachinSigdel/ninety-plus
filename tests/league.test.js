import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTable, parseLeaders, parseAthlete, matchDays } from '../app/league.js';

// Fixtures are real feed bodies fetched 27 Dec 2026, trimmed (link lists, stat descriptions and the
// bulk of each scoreboard event removed).
const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/league-${name}.json`, import.meta.url), 'utf8'));
const NOW = new Date('2026-12-27T22:00:00Z');
const GARBAGE = [undefined, null, 0, 7, '', 'x', true, [], [1], {}, { children: 5 }, { children: [null, 3, {}] },
  { categories: 'no' }, { categories: [null, { name: 'goals' }, { name: 'goals', leaders: [null, 4, {}] }] },
  { leagues: [null] }, { leagues: [{ calendar: [null, 5, {}, { entries: [null, {}] }, 'nonsense'] }] },
  { leagues: 'x', events: [null, { date: 9 }] }, { eventDate: { dates: 'x' }, sections: [3] }];

// ---- parseTable

test('table: a league is one group of rows sorted by rank', () => {
  const { season, groups } = parseTable(load('table-eng1'));
  assert.equal(season, 2026);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].name, '2026-27 English Premier League');
  const rows = groups[0].rows;
  assert.deepEqual(rows.map((r) => r.rank), Array.from({ length: 20 }, (_, i) => i + 1));
  assert.deepEqual(rows[0], {
    rank: 1,
    team: { id: '359', name: 'Arsenal', fullName: 'Arsenal', logo: 'https://a.espncdn.com/i/teamlogos/soccer/500/359.png' },
    played: 16, won: 11, drawn: 4, lost: 1, goalsFor: 28, goalsAgainst: 14, points: 37, goalDiff: '+14',
    note: { text: 'Champions League', color: '#81d6ac' },
  });
  assert.deepEqual(rows[1].team, { id: '382', name: 'Man City', fullName: 'Manchester City',
    logo: 'https://a.espncdn.com/i/teamlogos/soccer/500/382.png' });
  for (const r of rows) {
    assert.equal(r.played, r.won + r.drawn + r.lost);
    assert.equal(r.points, r.won * 3 + r.drawn);
    assert.equal(Number(r.goalDiff), r.goalsFor - r.goalsAgainst);
    assert.match(r.goalDiff, /^(0|[+-][1-9]\d*)$/);
    assert.match(r.team.logo, /^https:\/\//);
    assert.ok(r.team.id && r.team.name && r.team.fullName);
  }
});

test('table: notes, their colours, and places without one', () => {
  const rows = parseTable(load('table-eng1')).groups[0].rows;
  assert.deepEqual(rows.map((r) => r.note?.text ?? null), [
    'Champions League', 'Champions League', 'Champions League', 'Champions League', 'Europa League',
    ...Array(12).fill(null), 'Relegation', 'Relegation', 'Relegation']);
  // The feed has this one as '##B5E7CE'.
  assert.deepEqual(rows[4].note, { text: 'Europa League', color: '#b5e7ce' });
  assert.equal(rows[19].goalDiff, '-14');
  const all = [...rows, ...parseTable(load('table-esp1')).groups[0].rows, ...parseTable(load('table-ucl')).groups[0].rows];
  for (const r of all) if (r.note) assert.match(r.note.color, /^#[0-9a-f]{6}$/);
});

test('table: the Champions League is one league-phase group of 36', () => {
  const { season, groups } = parseTable(load('table-ucl'));
  assert.equal(season, 2026);
  assert.deepEqual(groups.map((g) => [g.name, g.rows.length]), [['League Phase', 36]]);
  const united = groups[0].rows.find((r) => r.team.id === '360');
  assert.deepEqual([united.rank, united.team.name, united.team.fullName, united.goalDiff, united.note.text],
    [20, 'Man Utd', 'Manchester United', '0', 'Knockout phase playoffs - unseeded']);
});

test('table: a cup has a season and no table', () => {
  assert.deepEqual(parseTable(load('table-facup')), { season: 2026, groups: [] });
});

test('table: several groups, rows out of order, missing pieces', () => {
  const entry = (id, rank, extra = {}) => ({ team: { id, displayName: `Team ${id}` }, stats: [{ name: 'rank', value: rank }], ...extra });
  const json = {
    season: { year: 2026 },
    children: [
      { name: 'Group A', standings: { entries: [entry(3, 3), entry(1, 1), null, { stats: [] }, entry(2, 2)] } },
      { name: 'Group B', standings: { entries: [
        { team: { id: 9, name: 'Nine', logos: [{ href: 'http://insecure/x.png' }] }, note: { description: 'Through', color: 'red' },
          stats: [{ name: 'pointsFor', value: 2 }, { name: 'pointsAgainst', displayValue: '5' }, { name: 'wins', value: 'x' }] },
        entry(8, 0),
      ] } },
      { name: 'Empty', standings: { entries: [] } },
    ],
  };
  const { groups } = parseTable(json);
  assert.deepEqual(groups.map((g) => g.name), ['Group A', 'Group B']);
  assert.deepEqual(groups[0].rows.map((r) => r.team.id), ['1', '2', '3']);
  const [nine, eight] = groups[1].rows;
  assert.deepEqual(nine, { rank: 1, team: { id: '9', name: 'Nine', fullName: 'Nine', logo: '' },
    played: 0, won: 0, drawn: 0, lost: 0, goalsFor: 2, goalsAgainst: 5, points: 0, goalDiff: '-3',
    note: { text: 'Through', color: '' } });
  assert.deepEqual([eight.rank, eight.goalDiff, eight.note], [2, '0', null]);
});

test('table: garbage gives the empty shape', () => {
  for (const g of GARBAGE) assert.deepEqual(parseTable(g), { season: null, groups: [] });
  assert.deepEqual(parseTable({ season: { year: 'soon' }, children: [{ standings: { entries: 'x' } }] }), { season: null, groups: [] });
});

// ---- parseLeaders

test('leaders: the six categories in order, ids read from the links', () => {
  const cats = parseLeaders(load('leaders-eng1'));
  assert.deepEqual(cats.map((c) => [c.key, c.label, c.rows.length]), [
    ['goals', 'Goals', 10], ['assists', 'Assists', 10], ['shotsOnTarget', 'Shots on target', 10],
    ['saves', 'Saves', 10], ['yellowCards', 'Yellow cards', 10], ['redCards', 'Red cards', 10]]);
  assert.deepEqual(cats[0].rows.slice(0, 3).map((r) => [r.athleteId, r.value]), [['253989', 16], ['308524', 10], ['197717', 9]]);
  assert.deepEqual(cats[0].rows[0], { athleteId: '253989', teamId: '382', value: 16, text: '16' });
  assert.deepEqual(cats[1].rows[0], { athleteId: '386992', teamId: '362', value: 8, text: '8' });
  assert.deepEqual(cats[3].rows[0], { athleteId: '284199', teamId: '306', value: 74, text: '74' });
  for (const c of cats) {
    for (const r of c.rows) {
      assert.match(r.athleteId, /^\d+$/);
      assert.match(r.teamId, /^\d+$/);
      assert.ok(r.value > 0);
      assert.equal(r.text, String(r.value));
    }
    // The feed's order is best first.
    assert.deepEqual(c.rows.map((r) => r.value), c.rows.map((r) => r.value).sort((a, b) => b - a));
  }
});

test('leaders: goals and goalsLeaders are the same list, only the wording differs', () => {
  const json = load('leaders-eng1');
  const by = Object.fromEntries(json.categories.map((c) => [c.name, c]));
  const ids = (c) => c.leaders.map((l) => `${l.athlete.$ref.match(/athletes\/(\d+)/)[1]}:${l.value}`);
  assert.deepEqual(ids(by.goals), ids(by.goalsLeaders));
  assert.deepEqual(ids(by.assists), ids(by.assistsLeaders));
  assert.equal(by.goals.leaders[0].displayValue, '16');
  assert.equal(by.goalsLeaders.leaders[0].displayValue, 'Matches: 17, Goals: 16');
  // Without the plain list the other one is used, and the text is still the plain number.
  const only = { categories: [by.goalsLeaders] };
  assert.deepEqual(parseLeaders(only), [{ key: 'goals', label: 'Goals', rows: parseLeaders(json)[0].rows }]);
});

test('leaders: rows on zero are dropped (FA Cup red cards), a category left empty is not listed', () => {
  const json = load('leaders-facup');
  const raw = json.categories.find((c) => c.name === 'redCards').leaders;
  assert.equal(raw.length, 10);
  assert.equal(raw.filter((l) => l.value > 0).length, 5);
  const cats = parseLeaders(json);
  assert.equal(cats.at(-1).key, 'redCards');
  assert.equal(cats.at(-1).rows.length, 5);
  for (const l of raw) l.value = 0;
  assert.deepEqual(parseLeaders(json).map((c) => c.key), ['goals', 'assists', 'shotsOnTarget', 'saves', 'yellowCards']);
});

test('leaders: a competition without them (League Cup answers 404) and garbage give []', () => {
  assert.deepEqual(parseLeaders(load('leaders-leaguecup')), []);
  for (const g of GARBAGE) assert.deepEqual(parseLeaders(g), []);
  const odd = { categories: [{ name: 'saves', leaders: [
    { value: 3 }, { value: 'x', athlete: { $ref: 'http://h/athletes/1' } }, { value: -1, athlete: { $ref: 'http://h/athletes/2' } },
    { value: 2.5, athlete: { $ref: 'http://h/v2/athletes/77' }, team: null },
    { value: '4', athlete: { $ref: 'https://h/seasons/2026/athletes/5?lang=en' }, team: { $ref: 'https://h/seasons/2026/teams/382?lang=en' } }] }] };
  assert.deepEqual(parseLeaders(odd), [{ key: 'saves', label: 'Saves', rows: [
    { athleteId: '77', teamId: '', value: 2.5, text: '2.5' }, { athleteId: '5', teamId: '382', value: 4, text: '4' }] }]);
});

// ---- parseAthlete

test('athlete: id, name and the short name', () => {
  assert.deepEqual(parseAthlete(load('athlete')), { id: '253989', name: 'Erling Haaland', short: 'Haaland' });
  assert.deepEqual(parseAthlete({ id: 7, displayName: 'Joel Monteiro', shortName: 'J. Monteiro', lastName: 'Almada Monteiro' }),
    { id: '7', name: 'Joel Monteiro', short: 'Monteiro' });
  assert.deepEqual(parseAthlete({ $ref: 'http://h/athletes/12?x=1', firstName: 'João', lastName: 'Pedro' }),
    { id: '12', name: 'João Pedro', short: 'Pedro' });
  assert.deepEqual(parseAthlete({ id: '3', fullName: 'Rodri' }), { id: '3', name: 'Rodri', short: 'Rodri' });
});

test('athlete: nothing usable gives null', () => {
  for (const g of [...GARBAGE, { id: '5' }, { displayName: 'No Id' }, { error: { code: 404 } }]) assert.equal(parseAthlete(g), null);
});

// ---- matchDays

test('days: a league lists its match days one by one', () => {
  const json = load('scoreboard-eng1');
  assert.equal(json.leagues[0].calendarType, 'day');
  assert.ok(json.leagues[0].calendar.includes('2026-12-29T08:00Z'));
  // Checked against the feed: scoreboard?dates=20261229 came back with 3 matches.
  assert.deepEqual(matchDays(json, NOW), { past: ['20261226', '20261221'], next: ['20261227', '20261229', '20261230', '20270101'] });
  assert.deepEqual(matchDays(json, NOW, { before: 0, after: 1 }), { past: [], next: ['20261227'] });
  assert.deepEqual(matchDays(json, NOW, { before: 4, after: 2 }),
    { past: ['20261226', '20261221', '20261220', '20261219'], next: ['20261227', '20261229'] });
  assert.deepEqual(matchDays(json, NOW, { before: -1, after: 'lots' }), matchDays(json, NOW));
});

test('days: today is the UTC date, and a match day counts as next until that day is over', () => {
  const json = load('scoreboard-eng1');
  assert.equal(matchDays(json, new Date('2026-12-27T00:00:00Z')).next[0], '20261227');
  assert.equal(matchDays(json, new Date('2026-12-27T23:59:59Z')).next[0], '20261227');
  const after = matchDays(json, new Date('2026-12-28T00:00:00Z'));
  assert.deepEqual([after.past[0], after.next[0]], ['20261227', '20261229']);
  // Before the season everything is ahead, after it everything is behind.
  assert.deepEqual(matchDays(json, new Date('2026-07-01T12:00:00Z')), { past: [], next: ['20260821', '20260822', '20260823', '20260824'] });
  assert.deepEqual(matchDays(json, new Date('2027-07-01T12:00:00Z')).next, []);
  assert.equal(matchDays(json, new Date('2027-07-01T12:00:00Z')).past.length, 2);
});

test('days: a cup scoreboard has only rounds, so the days of a round are spelled out', () => {
  const json = load('scoreboard-facup');
  assert.equal(json.leagues[0].calendarType, 'list');
  const third = json.leagues[0].calendar[0].entries.find((e) => e.label === 'Third Round');
  assert.deepEqual([third.detail, third.startDate, third.endDate], ['Jan 8-11', '2027-01-03T08:00Z', '2027-02-08T07:59Z']);
  // The round's window is five weeks; its detail narrows it to the four days that have matches
  // (the feed's own list of days agrees, and scoreboard?dates=20270109 came back with 19 matches).
  assert.deepEqual(matchDays(json, NOW), { past: ['20261207', '20261206'], next: ['20270108', '20270109', '20270110', '20270111'] });
  // Past the scheduled rounds the detail only repeats the window: 'Feb 8-Mar 1'.
  assert.deepEqual(matchDays(json, new Date('2027-02-01T10:00:00Z')).next, ['20270208', '20270209', '20270210', '20270211']);
  assert.deepEqual(matchDays(json, new Date('2027-03-01T10:00:00Z'), { after: 3 }).next, ['20270301', '20270302', '20270303']);
});

test('days: with rounds only, the day the scoreboard itself has matches for is never crowded out', () => {
  const json = load('scoreboard-ucl');
  assert.equal(json.leagues[0].calendar[0].entries[0].detail, 'Sep 8-Jan 27');
  assert.deepEqual([...new Set(json.events.map((e) => e.date.slice(0, 10)))], ['2026-12-09']);
  const days = matchDays(json, NOW);
  // 9 Dec is real; the rest are guesses inside a round that runs for months.
  assert.deepEqual(days, { past: ['20261226', '20261209'], next: ['20261227', '20261228', '20261229', '20261230'] });
  assert.deepEqual(matchDays(json, NOW, { before: 1 }).past, ['20261209']);
  const cup = matchDays(load('scoreboard-leaguecup'), NOW);
  assert.deepEqual(cup, { past: ['20261217', '20261216'], next: ['20270112', '20270113', '20270114', '20270115'] });
});

test('days: the feed\'s list of days gives a cup exact days', () => {
  // Checked against the feed: dates=20270119 (Champions League) came back with 9 matches,
  // dates=20270113 (League Cup) with 1.
  assert.deepEqual(matchDays(load('ondays-ucl'), NOW), { past: ['20261209', '20261208'], next: ['20270119', '20270120', '20270127'] });
  assert.deepEqual(matchDays(load('ondays-leaguecup'), NOW), { past: ['20261217', '20261216'], next: ['20270112', '20270113', '20270203', '20270204'] });
  // Rounds are not turned into guesses once exact days are there.
  assert.deepEqual(matchDays(load('ondays-ucl'), new Date('2027-01-28T09:00:00Z')).next, []);
});

test('days: every returned day is a plain YYYYMMDD, in order, without repeats', () => {
  for (const name of ['scoreboard-eng1', 'scoreboard-ucl', 'scoreboard-facup', 'scoreboard-leaguecup', 'scoreboard-europa', 'ondays-ucl', 'ondays-leaguecup']) {
    for (const now of [NOW, new Date('2026-08-01T00:00:00Z'), new Date('2027-02-28T23:00:00Z'), new Date('2027-06-30T12:00:00Z')]) {
      const { past, next } = matchDays(load(name), now, { before: 6, after: 6 });
      const today = now.toISOString().slice(0, 10).replaceAll('-', '');
      for (const d of [...past, ...next]) assert.match(d, /^20\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/);
      assert.ok(past.length <= 6 && next.length <= 6);
      assert.deepEqual(past, [...new Set(past)].sort().reverse());
      assert.deepEqual(next, [...new Set(next)].sort());
      assert.ok(past.every((d) => d < today) && next.every((d) => d >= today), name);
    }
  }
});

test('days: other shapes and garbage', () => {
  const none = { past: [], next: [] };
  for (const g of GARBAGE) assert.deepEqual(matchDays(g, NOW), none);
  assert.deepEqual(matchDays(load('scoreboard-eng1'), 'today'), none);
  assert.deepEqual(matchDays(load('scoreboard-eng1'), new Date('nope')), none);
  assert.deepEqual(matchDays(load('scoreboard-eng1'), NOW, null), matchDays(load('scoreboard-eng1'), NOW));
  // Plain dates, repeats, and impossible ones.
  const json = { leagues: [{ calendar: ['20261231', '2026-12-31T08:00Z', '2026-13-45T08:00Z', '2026-12-20', 'soon'] }] };
  assert.deepEqual(matchDays(json, NOW), { past: ['20261220'], next: ['20261231'] });
  // A round with no readable detail falls back to its window; the window ends the morning after its last day.
  const round = { leagues: [{ calendar: [{ entries: [{ label: 'Final', detail: 'TBD', startDate: '2026-12-29T08:00Z', endDate: '2026-12-31T07:59Z' }] }] }] };
  assert.deepEqual(matchDays(round, NOW), { past: [], next: ['20261229', '20261230'] });
  const single = { leagues: [{ calendar: [{ entries: [{ detail: 'Dec 30', startDate: '2026-12-01T08:00Z', endDate: '2027-01-15T07:59Z' }] }] }] };
  assert.deepEqual(matchDays(single, NOW), { past: [], next: ['20261230'] });
});

// ---- found by the independent check against the live feed (27 Dec 2026)

test('odd types where text belongs are dropped, never printed as [object Object]', () => {
  assert.equal(parseAthlete({ id: {}, displayName: {} }), null);
  assert.equal(parseAthlete({ id: [7], displayName: ['x'] }), null);
  assert.deepEqual(parseAthlete({ id: 5, displayName: 'Ann Lee', shortName: [], lastName: {} }), { id: '5', name: 'Ann Lee', short: 'Ann Lee' });
  const json = { children: [{ name: {}, standings: { entries: [
    { team: { id: {}, displayName: [], shortDisplayName: {} }, note: { description: {}, color: {} }, stats: [{ name: 'rank', value: 1 }] }] } }] };
  const { groups } = parseTable(json);
  assert.equal(groups[0].name, '');
  assert.deepEqual([groups[0].rows[0].team, groups[0].rows[0].note], [{ id: '', name: '', fullName: '', logo: '' }, null]);
  const text = JSON.stringify([groups, parseLeaders({ categories: [{ name: 'goals', leaders: [{ value: 2, athlete: { id: {} }, team: {} }] }] })]);
  assert.ok(!text.includes('[object'));
});

test('table: the feed pads a short name with a space (Europa League, "Jagiellonia "); it is trimmed', () => {
  const json = { children: [{ name: 'League Phase', standings: { entries: [
    { team: { id: '3696', displayName: 'Jagiellonia Bialystok', shortDisplayName: 'Jagiellonia ' }, stats: [{ name: 'rank', value: 29 }] }] } }] };
  assert.deepEqual(parseTable(json).groups[0].rows[0].team, { id: '3696', name: 'Jagiellonia', fullName: 'Jagiellonia Bialystok', logo: '' });
});

test('days: a date too far away to write as YYYYMMDD gives the empty shape, not every day as "next"', () => {
  for (const now of [new Date(8.64e15), new Date(-8.64e15)]) {
    for (const name of ['scoreboard-eng1', 'scoreboard-ucl', 'ondays-ucl']) assert.deepEqual(matchDays(load(name), now), { past: [], next: [] });
  }
});

test('days: a league calendar day is the match day itself, not the day before or after', () => {
  // Checked against the live feed: the Premier League calendar has 27 and 29 Dec but not 28 Dec, and
  // scoreboard?dates=20261228 came back with 0 matches; LALIGA has 2027-01-04T08:00Z and
  // scoreboard?dates=20270104 came back with the one match that kicks off 20:00Z that day.
  const days = matchDays(load('scoreboard-eng1'), NOW, { before: 0, after: 3 }).next;
  assert.deepEqual(days, ['20261227', '20261229', '20261230']);
});
