import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSummary } from '../app/match.js';

const load = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const finished = () => load('summary-finished'); // Coventry City (388) 1-3 Chelsea (363)
const prematch = () => load('summary-prematch'); // Manchester United (360) v Nottingham Forest (393)
const NOTHING = { lineups: { home: null, away: null }, stats: [] };

const shorts = (rows) => rows.map((r) => r.map((p) => p.short));
const everyone = (side) => [...side.rows.flat(), ...side.bench];
const find = (side, short) => everyone(side).find((p) => p.short === short);
const rosterOf = (json, teamId) => json.rosters.find((r) => r.team.id === teamId);

test('finished match: formations and rows, keeper first, left to right', () => {
  const { home, away } = parseSummary(finished(), '388', '363').lineups;
  assert.equal(home.formation, '3-4-2-1');
  assert.equal(away.formation, '4-2-3-1');
  assert.equal(home.confirmed, true);
  assert.equal(away.confirmed, true);
  assert.deepEqual(home.rows.map((r) => r.length), [1, 3, 4, 2, 1]);
  assert.deepEqual(away.rows.map((r) => r.length), [1, 4, 2, 3, 1]);
  assert.equal(away.rows[0][0].pos, 'G');
  assert.deepEqual(shorts(away.rows), [['Martínez'],
    ['Chavarría', 'Lacroix', 'Acheampong', 'Gusto'], // LB, CD-L, CD-R, RB
    ['Caicedo', 'Henderson'], ['Neto', 'Rogers', 'Palmer'], ['João Pedro']]);
  assert.deepEqual(away.rows[1].map((p) => p.pos), ['LB', 'CD-L', 'CD-R', 'RB']);
  assert.deepEqual(shorts(home.rows), [['Rushworth'],
    ['Pinnock', 'Thomas', 'Amenda'], ['Mfuni', 'Hamer', 'Torp', 'van Ewijk'], ['Gboho', 'Sakamoto'], ['Cherif']]);
  assert.ok(home.rows.flat().every((p) => p.starter));
  assert.ok(home.bench.every((p) => !p.starter && p.pos === ''));
});

test('finished match: goals, assists, cards and substitution minutes', () => {
  const { home, away } = parseSummary(finished(), '388', '363').lineups;
  const jp = find(away, 'João Pedro');
  assert.deepEqual([jp.name, jp.number, jp.goals, jp.assists, jp.on, jp.off], ['João Pedro', '9', 3, 0, null, "66'"]);
  const mc = find(home, 'Mason-Clark');
  assert.deepEqual([mc.starter, mc.on, mc.off, mc.goals], [false, "75'", null, 1]);
  assert.equal(find(home, 'Thomas-Asante').assists, 1);
  assert.equal(find(away, 'Palmer').off, "90'+3'");
  assert.deepEqual([find(away, 'Gusto').assists, find(away, 'Gusto').yellow, find(away, 'Gusto').off], [1, true, "75'"]);
  const booked = (side) => everyone(side).filter((p) => p.yellow).map((p) => p.short).sort();
  assert.deepEqual(booked(home), ['Hamer', 'Yirenkyi']);
  assert.deepEqual(booked(away), ['Gusto', 'Lacroix', 'Lavia']);
  assert.ok([...everyone(home), ...everyone(away)].every((p) => !p.red && p.ownGoals === 0));
  const goals = (side) => everyone(side).reduce((n, p) => n + p.goals, 0);
  assert.deepEqual([goals(home), goals(away)], [1, 3]);
});

test('finished match: bench lists those who came on, earliest first, then the unused', () => {
  const { home, away } = parseSummary(finished(), '388', '363').lineups;
  assert.deepEqual(home.bench.map((p) => [p.short, p.on]), [
    ['Thomas-Asante', "57'"], ['Da Silva', "74'"], ['Yirenkyi', "74'"], ['Mason-Clark', "75'"],
    ['Rudoni', null], ['Latibeaudiere', null], ['Onyeka', null], ['Grimes', null], ['Bentley', null]]);
  assert.deepEqual(away.bench.map((p) => p.short), ['Welbeck', 'Lavia', 'Fofana', 'Quenda', 'Barco',
    'Estêvão', 'Gittens', 'Watson', 'Penders']);
});

test('finished match: the stats list, with pass accuracy from the raw counts', () => {
  const { stats } = parseSummary(finished(), '388', '363');
  assert.deepEqual(stats.map((s) => s.key), ['possession', 'shots', 'shotsOnTarget', 'passes', 'passAccuracy',
    'corners', 'fouls', 'offsides', 'yellowCards', 'redCards', 'saves', 'tackles', 'interceptions', 'clearances']);
  const by = Object.fromEntries(stats.map((s) => [s.key, s]));
  assert.deepEqual(by.possession, { key: 'possession', label: 'Possession', home: 28.1, away: 71.9,
    homeText: '28.1%', awayText: '71.9%', percent: true });
  // The feed's own passPct is "0.7" and "0.9"; 195/270 and 638/714 are the real figures.
  assert.deepEqual(by.passAccuracy, { key: 'passAccuracy', label: 'Pass accuracy', home: 72.2, away: 89.4,
    homeText: '72.2%', awayText: '89.4%', percent: true });
  assert.deepEqual(by.shotsOnTarget, { key: 'shotsOnTarget', label: 'Shots on target', home: 4, away: 4,
    homeText: '4', awayText: '4', percent: false });
  assert.deepEqual(stats.filter((s) => !s.percent).map((s) => [s.home, s.away]),
    [[11, 13], [4, 4], [270, 714], [5, 1], [15, 11], [2, 0], [2, 3], [0, 0], [1, 4], [15, 11], [15, 6], [13, 21]]);
});

test('teams are matched by id, then by homeAway', () => {
  const swapped = parseSummary(finished(), '363', '388');
  assert.equal(swapped.lineups.home.rows[0][0].short, 'Martínez');
  assert.equal(swapped.stats[0].home, 71.9);
  const json = finished();
  json.rosters.reverse();
  json.boxscore.teams.reverse();
  for (const ids of [['388', '363'], ['no', 'match'], [undefined, undefined]]) {
    const out = parseSummary(json, ...ids);
    assert.equal(out.lineups.home.rows[0][0].short, 'Rushworth');
    assert.equal(out.lineups.away.rows[0][0].short, 'Martínez');
    assert.equal(out.stats[0].home, 28.1);
  }
});

test('before kick-off: lineups are there and confirmed, stats are empty', () => {
  const out = parseSummary(prematch(), '360', '393');
  assert.deepEqual(out.stats, []); // the feed holds season totals here, which must not leak through
  const { home, away } = out.lineups;
  assert.deepEqual([home.formation, home.confirmed, away.formation, away.confirmed], ['4-2-3-1', true, '3-4-2-1', true]);
  assert.deepEqual(shorts(home.rows), [['Lammens'], ['Dorgu', 'Shaw', 'Maguire', 'Mazraoui'],
    ['Tielemans', 'Mainoo'], ['Mount', 'Fernandes', 'Mbeumo'], ['Rashford']]);
  assert.deepEqual(shorts(away.rows), [['Sels'], ['Diomande', 'Murillo', 'Cunha'],
    ['Netz', 'Schlager', 'Sangaré', 'Muñoz'], ['Gibbs-White', 'Ndoye'], ['Delap']]);
  // subbedIn / subbedOut are { didSub: false } objects here, not booleans
  for (const p of [...everyone(home), ...everyone(away)]) assert.deepEqual([p.on, p.off, p.goals, p.yellow], [null, null, 0, false]);
  assert.deepEqual(away.bench.slice(0, 3).map((p) => p.short), ['Milenkovic', 'McAtee', 'John Victor']);
});

test('season totals never show as match stats, even once the match is under way', () => {
  const json = prematch();
  json.header.competitions[0].status.type.state = 'in';
  assert.deepEqual(parseSummary(json, '360', '393').stats, []);
  delete json.header;
  assert.deepEqual(parseSummary(json, '360', '393').stats, []);
  const pre = finished();
  pre.header.competitions[0].status.type.state = 'pre';
  assert.deepEqual(parseSummary(pre, '388', '363').stats, []);
});

test('a stats block of nothing but zeros is treated as no stats', () => {
  const json = finished();
  for (const t of json.boxscore.teams) for (const s of t.statistics) s.displayValue = s.displayValue.includes('.') ? '0.0' : '0';
  assert.deepEqual(parseSummary(json, '388', '363').stats, []);
  json.boxscore.teams[1].statistics.find((s) => s.name === 'foulsCommitted').displayValue = '1';
  const stats = parseSummary(json, '388', '363').stats;
  assert.equal(stats.length, 14);
  assert.deepEqual(stats.filter((s) => s.percent).map((s) => [s.homeText, s.awayText]), [['0%', '0%'], ['0%', '0%']]);
});

test('a stat missing for either team is left out; percent signs are tolerated', () => {
  const json = finished();
  const [home, away] = json.boxscore.teams;
  home.statistics = home.statistics.filter((s) => s.name !== 'wonCorners' && s.name !== 'accuratePasses');
  away.statistics.find((s) => s.name === 'possessionPct').displayValue = '71.9%';
  away.statistics.find((s) => s.name === 'saves').displayValue = 'n/a';
  const keys = parseSummary(json, '388', '363').stats.map((s) => s.key);
  assert.deepEqual(keys, ['possession', 'shots', 'shotsOnTarget', 'passes', 'fouls', 'offsides',
    'yellowCards', 'redCards', 'tackles', 'interceptions', 'clearances']);
  assert.equal(parseSummary(json, '388', '363').stats[0].away, 71.9);
});

test('subbedIn / subbedOut objects that did sub are honoured', () => {
  const json = prematch();
  const sub = (minute) => ({ clock: { displayValue: minute }, substitution: true });
  const roster = rosterOf(json, '360').roster;
  const off = roster.find((p) => p.athlete.lastName === 'Rashford');
  const on = roster.find((p) => p.athlete.lastName === 'Zirkzee');
  const noMinute = roster.find((p) => p.athlete.lastName === 'Dalot');
  Object.assign(off, { subbedOut: { didSub: true }, plays: [sub("61'")] });
  Object.assign(on, { subbedIn: { didSub: true }, subbedOut: { didSub: true }, plays: [sub("61'"), sub("88'")] });
  Object.assign(noMinute, { subbedIn: { didSub: true } });
  const { home } = parseSummary(json, '360', '393').lineups;
  assert.deepEqual([find(home, 'Rashford').on, find(home, 'Rashford').off], [null, "61'"]);
  assert.deepEqual([find(home, 'Zirkzee').on, find(home, 'Zirkzee').off], ["61'", "88'"]);
  assert.deepEqual([find(home, 'Dalot').on, find(home, 'Dalot').off], ['', null]);
  assert.deepEqual(home.bench.slice(0, 3).map((p) => p.short), ['Zirkzee', 'Dalot', 'Heaven']);
});

test('second yellow, straight red, own goal and a missed penalty', () => {
  // Shapes as the live feed sends them: a second yellow is one yellow play then one red play;
  // an own goal is a scoring play flagged ownGoal with didScore set.
  const play = (minute, flags) => ({ clock: { displayValue: minute }, scoringPlay: false, substitution: false,
    redCard: false, yellowCard: false, penaltyKick: false, ownGoal: false, ...flags });
  const json = prematch();
  const roster = rosterOf(json, '393').roster;
  const give = (lastName, plays) => { roster.find((p) => p.athlete.lastName === lastName).plays = plays; };
  give('Sangaré', [play("62'", { yellowCard: true }), play("84'", { redCard: true })]);
  give('Delap', [play("18'", { redCard: true })]);
  give('Cunha', [play("87'", { scoringPlay: true, ownGoal: true, didScore: true })]);
  give('Ndoye', [play("9'", { penaltyKick: true }), play("40'", { scoringPlay: true, penaltyKick: true, didScore: true })]);
  give('Netz', [play("40'", { scoringPlay: true, didAssist: true }), play("120'", { scoringPlay: true, didScore: true, shootout: true })]);
  const { away } = parseSummary(json, '360', '393').lineups;
  const card = (short) => [find(away, short).yellow, find(away, short).red];
  assert.deepEqual(card('Sangaré'), [true, true]);
  assert.deepEqual(card('Delap'), [false, true]);
  assert.deepEqual([find(away, 'Cunha').goals, find(away, 'Cunha').ownGoals], [0, 1]);
  assert.deepEqual([find(away, 'Ndoye').goals, find(away, 'Ndoye').ownGoals], [1, 0]);
  assert.deepEqual([find(away, 'Netz').goals, find(away, 'Netz').assists], [0, 1]);
  assert.ok(everyone(away).every((p) => p.off === null)); // a sending-off is not a substitution
});

test('short names: surname, known-as name, or the single name', () => {
  const json = prematch();
  const roster = rosterOf(json, '360').roster;
  roster[1].athlete = { id: '1', displayName: 'Joel Monteiro', shortName: 'Joel Monteiro', lastName: 'Almada Monteiro' };
  roster[2].athlete = { id: '2', displayName: 'Wei Xiangxin', shortName: 'X. Wei', lastName: 'Wei' };
  roster[3].athlete = { id: '3', displayName: 'Only Display' };
  roster[4].athlete = { id: '4', displayName: 'Ángel Di María', shortName: 'Á. Di María' };
  const { home } = parseSummary(json, '360', '393').lineups;
  const byId = (id) => everyone(home).find((p) => p.id === id).short;
  assert.deepEqual(['1', '2', '3', '4'].map(byId), ['Joel Monteiro', 'Wei', 'Only Display', 'Di María']);
  const fin = parseSummary(finished(), '388', '363').lineups;
  assert.ok(find(fin.home, 'van Ewijk') && find(fin.away, 'Estêvão') && find(fin.away, 'João Pedro'));
});

test('formation text is normalised; an unknown one still places all eleven', () => {
  const dashless = finished();
  rosterOf(dashless, '363').formation = '4231';
  const a = parseSummary(dashless, '388', '363').lineups.away;
  assert.equal(a.formation, '4-2-3-1');
  assert.deepEqual(a.rows.map((r) => r.length), [1, 4, 2, 3, 1]);

  // Not in the table, coarse positions only: rows by line, G / D / M / F.
  const coarse = prematch();
  rosterOf(coarse, '360').formation = '4-2-4';
  const b = parseSummary(coarse, '360', '393').lineups.home;
  assert.equal(b.formation, '4-2-4');
  assert.equal(b.confirmed, true);
  assert.equal(b.rows.flat().length, 11);
  assert.equal(new Set(b.rows.flat().map((p) => p.id)).size, 11);
  assert.deepEqual(b.rows.map((r) => r.map((p) => p.pos)), [['G'], ['D', 'D', 'D', 'D'], ['M', 'M', 'M', 'M', 'M'], ['F']]);
  assert.deepEqual(shorts(b.rows).slice(0, 2), [['Lammens'], ['Dorgu', 'Shaw', 'Maguire', 'Mazraoui']]);

  // No formation at all, detailed positions: still by line, ordered across the pitch by the labels.
  for (const text of ['', 'diamond', null, '9-9-9']) {
    const none = finished();
    rosterOf(none, '363').formation = text;
    const c = parseSummary(none, '388', '363').lineups.away;
    assert.equal(c.formation, '');
    assert.equal(c.rows.flat().length, 11);
    assert.deepEqual(shorts(c.rows).slice(0, 2), [['Martínez'], ['Chavarría', 'Lacroix', 'Acheampong', 'Gusto']]);
    assert.deepEqual(shorts(c.rows).at(-1), ['João Pedro']);
  }
});

test('a broken place number falls back to the position labels and gives the same rows', () => {
  const want = parseSummary(finished(), '388', '363').lineups;
  for (const [teamId, sideName] of [['388', 'home'], ['363', 'away']]) {
    for (const place of ['0', '2', undefined]) {
      const json = finished();
      rosterOf(json, teamId).roster.find((p) => p.formationPlace === '9').formationPlace = place;
      assert.deepEqual(parseSummary(json, '388', '363').lineups[sideName].rows, want[sideName].rows);
    }
  }
});

test('fewer than eleven starters is not confirmed; no starters is no lineup', () => {
  const json = prematch();
  const roster = rosterOf(json, '360').roster;
  roster.find((p) => p.athlete.lastName === 'Mount').starter = false;
  const { home, away } = parseSummary(json, '360', '393').lineups;
  assert.equal(home.confirmed, false);
  assert.equal(home.rows.flat().length, 10);
  assert.equal(home.rows[0][0].short, 'Lammens');
  assert.ok(home.rows.every((r) => r.length > 0));
  assert.ok(home.bench.some((p) => p.short === 'Mount'));
  assert.equal(away.confirmed, true);

  for (const p of roster) p.starter = false;
  assert.equal(parseSummary(json, '360', '393').lineups.home, null);
  delete rosterOf(json, '393').roster; // how the feed looks before the teams are announced
  assert.equal(parseSummary(json, '360', '393').lineups.away, null);
});

test('garbage in, empty result out, never a throw', () => {
  const junk = [null, undefined, 42, 'nope', true, [], {}, { rosters: 'x', boxscore: 7, header: [] },
    { rosters: [null, 5, { roster: 'x' }, { homeAway: 'home', roster: [null, 5, 'x', {}] }] },
    { boxscore: { teams: [null, { homeAway: 'home', statistics: [null, 3, {}] }, { homeAway: 'away', statistics: 'x' }] } },
    { header: { competitions: 'x' }, rosters: {}, boxscore: { teams: {} } }];
  for (const j of junk) for (const ids of [['388', '363'], [undefined, undefined], [null, {}]]) {
    assert.deepEqual(parseSummary(j, ...ids), NOTHING);
  }
  const odd = { rosters: [{ homeAway: 'home', formation: { a: 1 }, roster: [
    { starter: true, athlete: null, position: 7, plays: [null, 'x', {}], formationPlace: {}, jersey: 4 },
    { starter: true }, { starter: false, subbedIn: {}, plays: 'x' }] }] };
  const { home } = parseSummary(odd, 'a', 'b').lineups;
  assert.deepEqual([home.formation, home.confirmed, home.rows.flat().length, home.bench.length], ['', false, 2, 1]);
  assert.deepEqual(home.rows.flat()[0], { id: '', name: '', short: '', number: '4', pos: '', starter: true,
    on: null, off: null, goals: 0, ownGoals: 0, assists: 0, yellow: false, red: false });
});

test('a starter taken off and brought back: off is the first minute, on the second', () => {
  // Shape of event 401882849 (Rayo Vallecano v Athletic Club): the feed lists Balliu as a starter with two
  // substitution plays, and its own event list reads "Ratiu replaces Balliu" at 25' and "Balliu replaces
  // Ratiu" at 81'. He went off at 25', not at 81'.
  const sub = (minute) => ({ clock: { displayValue: minute }, substitution: true });
  const entry = (id, lastName, starter, subbedIn, subbedOut, plays) => ({ starter, subbedIn, subbedOut, plays,
    formationPlace: starter ? id : '0', athlete: { id, displayName: `A ${lastName}`, shortName: `A. ${lastName}`, lastName } });
  const json = { rosters: [{ homeAway: 'home', team: { id: '101' }, formation: '4-3-3', roster: [
    entry('2', 'Balliu', true, true, true, [sub("25'"), sub("81'")]),
    entry('6', 'Sadick', true, false, true, [sub("25'")]),
    entry('5', 'Lejeune', true, false, false, []),
    entry('30', 'Ratiu', false, true, true, [sub("25'"), sub("81'")]),
    entry('31', 'Samake', false, true, false, [sub("25'")]),
    entry('32', 'Nteka', false, false, false, []),
  ] }] };
  const { home } = parseSummary(json, '101', '102').lineups;
  const minutes = Object.fromEntries(everyone(home).map((p) => [p.short, [p.starter, p.off, p.on]]));
  assert.deepEqual(minutes, {
    Balliu: [true, "25'", "81'"], Sadick: [true, "25'", null], Lejeune: [true, null, null],
    Ratiu: [false, "81'", "25'"], Samake: [false, null, "25'"], Nteka: [false, null, null] });
  // every arrival has a departure at the same minute, as on the pitch
  const at = (key) => everyone(home).map((p) => p[key]).filter((m) => m !== null).sort();
  assert.deepEqual(at('on'), at('off'));
  assert.deepEqual(home.bench.map((p) => p.short), ['Ratiu', 'Samake', 'Nteka']); // the returning starter is not bench
  assert.equal(home.rows.flat().length, 3);
});

test("starters the feed still labels 'SUB' before kick-off are laid out, not piled into one row", () => {
  // Shape of event 401878904 (KAA Gent v Antwerp) 45 minutes before kick-off: every Gent starter, the
  // goalkeeper included, has position 'SUB'. Only the place number and the player's own position are known.
  const gent = [[1, 'G', 'Roef'], [3, 'D', 'Araújo'], [2, 'F', 'Goore'], [10, 'M', 'Omgba'], [4, 'D', 'van der Heyden'],
    [5, 'M', 'Samoise'], [11, 'F', 'Sonko'], [8, 'M', 'Delorge'], [6, 'D', 'Paskotši'], [7, 'M', 'Lopes'], [9, 'F', 'Vergara']];
  const summary = (formation) => ({ rosters: [{ homeAway: 'home', team: { id: '3611' }, formation,
    roster: gent.map(([place, own, lastName]) => ({ starter: true, formationPlace: String(place),
      position: { abbreviation: 'SUB' }, subbedIn: { didSub: false }, subbedOut: { didSub: false },
      athlete: { id: String(place), displayName: lastName, lastName, position: { abbreviation: own } } })) }] });

  // A listed formation needs no labels: the place numbers are enough.
  const listed = parseSummary(summary('3-4-2-1'), '3611', '17544').lineups.home;
  assert.equal(listed.confirmed, true);
  assert.deepEqual(shorts(listed.rows), [['Roef'], ['van der Heyden', 'Samoise', 'Paskotši'],
    ['Araújo', 'Delorge', 'Lopes', 'Goore'], ['Sonko', 'Omgba'], ['Vergara']]);
  assert.ok(listed.rows.flat().every((p) => p.pos === '')); // 'SUB' is not a position

  // An unlisted one falls back to each player's own position: keeper, defenders, midfielders, forwards.
  const unlisted = parseSummary(summary('3-3-3-1'), '3611', '17544').lineups.home;
  assert.equal(unlisted.formation, '3-3-3-1');
  assert.deepEqual(unlisted.rows.map((r) => r.length), [1, 3, 4, 3]);
  assert.deepEqual(shorts(unlisted.rows).slice(0, 2), [['Roef'], ['Araújo', 'van der Heyden', 'Paskotši']]);
  assert.deepEqual(shorts(unlisted.rows)[2].slice().sort(), ['Delorge', 'Lopes', 'Omgba', 'Samoise']);
  assert.deepEqual(shorts(unlisted.rows)[3].slice().sort(), ['Goore', 'Sonko', 'Vergara']);

  // With neither a label nor an own position there is nothing to go on: keeper by place, the rest together.
  const bare = summary('3-3-3-1');
  for (const p of bare.rosters[0].roster) delete p.athlete.position;
  const rows = parseSummary(bare, '3611', '17544').lineups.home.rows;
  assert.deepEqual([rows[0][0].short, rows.flat().length], ['Roef', 11]);
});
