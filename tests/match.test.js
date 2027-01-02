import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseSummary, parseEvents } from '../app/match.js';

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

// ---- parseEvents: the timeline ----
// Real summaries cut down to header teams, keyEvents, the shootout list, and from the commentary only the
// VAR and shootout plays in full (every other commentary play that is also a keyEvent keeps just its id,
// which is what places the VAR calls).
const FIELDS = ['id', 'minute', 'kind', 'side', 'player', 'playerId', 'other', 'otherId', 'note', 'score'];
const line = (e) => [e.minute, e.kind, e.side, e.player, e.other, e.note, e.score];
const kinds = (events, ...wanted) => events.filter((e) => wanted.includes(e.kind));

test('timeline: goals carry the assister and the score, in feed order', () => {
  const events = parseEvents(load('events-league'), '360', '366'); // Manchester United 2-0 Sunderland
  assert.ok(events.every((e) => Object.keys(e).join() === FIELDS.join()));
  assert.ok(events.every((e) => FIELDS.every((f) => f === 'side' ? [null, 'home', 'away'].includes(e[f]) : typeof e[f] === 'string')));
  assert.equal(events.length, 20); // 30 in the feed, less the 10 delay markers
  assert.deepEqual(kinds(events, 'goal').map(line), [
    ["2'", 'goal', 'home', 'Marcus Rashford', 'Bryan Mbeumo', '', '1-0'],
    ["67'", 'goal', 'home', 'Bruno Fernandes', 'Marcus Rashford', '', '2-0']]);
  const first = kinds(events, 'goal')[0];
  assert.deepEqual([first.id, first.playerId, first.otherId], ['56763154', '230945', '271170']);
  assert.deepEqual(kinds(events, 'yellow').map((e) => [e.minute, e.side, e.player]).slice(0, 3),
    [["26'", 'home', 'Bryan Mbeumo'], ["32'", 'away', 'Jocelin Ta Bi'], ["34'", 'home', 'Luke Shaw']]);
  assert.equal(kinds(events, 'yellow').length, 7);
});

test('timeline: a saved penalty names the keeper, a substitution is on then off', () => {
  const events = parseEvents(load('events-league'), '360', '366');
  assert.deepEqual(kinds(events, 'penalty-missed').map(line),
    [["25'", 'penalty-missed', 'home', 'Bruno Fernandes', 'Robin Roefs', 'penalty saved', '']]);
  const subs = kinds(events, 'sub');
  assert.equal(subs.length, 6);
  assert.deepEqual(line(subs[0]), ["66'", 'sub', 'home', 'Amad Diallo', 'Bryan Mbeumo', '', '']);
  assert.deepEqual([subs[0].playerId, subs[0].otherId], ['291630', '271170']);
  assert.deepEqual(line(subs[1]), ["71'", 'sub', 'away', 'Enzo Le Fée', 'Wilson Isidor', '', '']);
});

test('timeline: period markers read as words and have no side', () => {
  const periods = kinds(parseEvents(load('events-league'), '360', '366'), 'period');
  assert.deepEqual(periods.map((e) => [e.minute, e.note, e.score, e.side, e.player]), [
    ['', 'Kick-off', '', null, ''], ["45'+4'", 'Half-time', '', null, ''],
    ["45'", 'Second half', '1-0', null, ''], ["90'+4'", 'Full time', '2-0', null, '']]);
});

test('timeline: stoppage markers are dropped, everything else is kept in order', () => {
  const json = load('events-league');
  const events = parseEvents(json, '360', '366');
  const kept = json.keyEvents.filter((e) => !/Delay/.test(e.type.text)).map((e) => e.id);
  assert.deepEqual(events.map((e) => e.id), kept);
  assert.equal(json.keyEvents.length - kept.length, 10);
});

test('timeline: penalty goal, second yellow, and the VAR call from the commentary', () => {
  const events = parseEvents(load('events-penalty-second-yellow'), '388', '337'); // Coventry 1-3 Brentford
  const at = events.findIndex((e) => e.kind === 'var');
  assert.deepEqual(events.slice(at - 1, at + 2).map(line), [
    ["27'", 'goal', 'home', 'Jack Rudoni', 'Milan van Ewijk', '', '1-1'],
    ["43'", 'var', 'away', 'Kevin Schade', '', 'VAR: penalty', ''],
    ["45'", 'penalty-goal', 'away', 'Igor Thiago', '', 'penalty', '1-2']]);
  assert.deepEqual(kinds(events, 'second-yellow', 'red').map(line),
    [["66'", 'second-yellow', 'home', 'Frank Onyeka', '', 'second yellow', '']]);
  // His first booking is an ordinary yellow.
  assert.deepEqual(kinds(events, 'yellow').filter((e) => e.player === 'Frank Onyeka').map((e) => e.minute), ["10'"]);
  // The participants are trusted over the sentence, which spells the name differently ('Sangaré').
  assert.ok(kinds(events, 'sub').some((e) => e.player === 'Mamadou Sangare' && e.other === 'Yehor Yarmoliuk'));
  // A goal with nobody to thank has no assister.
  assert.deepEqual(line(kinds(events, 'goal').at(-1)), ["87'", 'goal', 'away', 'Fábio Carvalho', '', '', '1-3']);
});

test('timeline: straight red after a VAR upgrade, a goal confirmed by VAR, injury substitutions', () => {
  const events = parseEvents(load('events-red-var'), '362', '364'); // Aston Villa 2-5 Liverpool
  const at = events.findIndex((e) => e.kind === 'var');
  assert.deepEqual(events.slice(at, at + 2).map(line), [
    ["38'", 'var', 'home', 'Tyrone Mings', '', 'VAR: card upgraded', ''],
    ["40'", 'red', 'home', 'Tyrone Mings', '', '', '']]);
  assert.equal(events[at].playerId, '181312'); // the commentary has no ids; found through the red card
  assert.deepEqual(events.filter((e) => /VAR confirmed/.test(e.note)).map(line),
    [["62'", 'goal', 'away', 'Alexis Mac Allister', 'Dominik Szoboszlai', 'VAR confirmed', '2-2']]);
  assert.deepEqual(kinds(events, 'sub').filter((e) => e.note === 'injury').map((e) => [e.player, e.other]),
    [['Federico Chiesa', 'Bradley Barcola'], ['Giovanni Leoni', 'Ronald Araujo']]);
  assert.equal(kinds(events, 'var').length, 1);
});

test('timeline: an own goal belongs to the side whose score went up', () => {
  // Gruev of Leeds (away) puts through his own net: Aston Villa (home) go 2-0 up.
  const villa = kinds(parseEvents(load('events-own-goal-home'), '362', '357'), 'own-goal');
  assert.deepEqual(villa.map(line), [["28'", 'own-goal', 'home', 'Ilia Gruev', '', 'own goal', '2-0']]);
  // Rodgers of Grimsby (home) does the same: Oldham (away) lead 0-1.
  const oldham = kinds(parseEvents(load('events-own-goal-away'), '386', '332'), 'own-goal');
  assert.deepEqual(oldham.map(line), [["30'", 'own-goal', 'away', 'Harvey Rodgers', '', 'own goal', '0-1']]);
});

test('timeline: the own goal side follows the score even if the feed filed it under the other team', () => {
  const json = load('events-own-goal-home');
  json.keyEvents.find((e) => e.type.text === 'Own Goal').team = { id: '357', displayName: 'Leeds United' };
  assert.equal(kinds(parseEvents(json, '362', '357'), 'own-goal')[0].side, 'home');
  // With no sentence to read the score from, the feed's team is all there is.
  const bare = load('events-own-goal-home');
  delete bare.keyEvents.find((e) => e.type.text === 'Own Goal').text;
  const [og] = kinds(parseEvents(bare, '362', '357'), 'own-goal');
  assert.deepEqual([og.side, og.score, og.player], ['home', '', 'Ilia Gruev']);
});

test('timeline: a small cup tie has no period markers, and an assist named only in the sentence', () => {
  const events = parseEvents(load('events-own-goal-away'), '386', '332'); // Grimsby 3-2 Oldham
  assert.equal(kinds(events, 'period').length, 0);
  assert.equal(events.length, 15);
  const goal = events.find((e) => e.player === 'Calum Kavanagh');
  assert.deepEqual([...line(goal), goal.otherId], ["67'", 'goal', 'away', 'Calum Kavanagh', 'Ryan Woods', '', '1-2', '']);
  assert.deepEqual(events.at(-1).score, '3-2');
});

test('timeline: header and volley are noted', () => {
  const goals = kinds(parseEvents(load('events-ucl'), '359', '86'), 'goal'); // Arsenal 2-4 Real Madrid
  assert.deepEqual(goals.map((e) => [e.player, e.other, e.note, e.score]), [
    ['Kylian Mbappé', 'Yan Diomande', '', '0-1'], ['Yan Diomande', 'Eduardo Camavinga', '', '0-2'],
    ['Martin Ødegaard', 'Myles Lewis-Skelly', '', '1-2'], ['Kylian Mbappé', 'Federico Valverde', '', '1-3'],
    ['Viktor Gyökeres', 'Declan Rice', 'header', '2-3'], ['Jude Bellingham', 'Dean Huijsen', 'volley', '2-4']]);
});

test('timeline: extra time and a shootout', () => {
  const events = parseEvents(load('events-extra-time-shootout'), '642', '319'); // Barrow 3-3 Kidderminster, 5-3 on penalties
  assert.deepEqual(kinds(events, 'period').map((e) => [e.minute, e.note, e.score]), [
    ['', 'Kick-off', ''], ["45'+2'", 'Half-time', '1-0'], ["45'", 'Second half', ''],
    ["90'+8'", 'End of 90 minutes', '2-2'], ["90'", 'Extra time', ''],
    ["105'+3'", 'Extra time half-time', '2-3'], ["105'", 'Extra time second half', ''],
    ["120'+1'", 'End of extra time', '3-3'], ["120'", 'Penalty shootout', '3-3'], ["120'", 'End of match', '']]);
  assert.deepEqual(kinds(events, 'penalty-goal').map(line),
    [["94'", 'penalty-goal', 'away', 'Callum Stewart', '', 'penalty', '2-3']]);
  const kicks = kinds(events, 'shootout-goal', 'shootout-missed');
  assert.deepEqual(kicks.map((e) => [e.kind, e.side, e.player, e.note, e.score]), [
    ['shootout-goal', 'home', 'Keaton Ward', '', '1-0'], ['shootout-missed', 'away', 'Callum Stewart', 'saved', '1-0'],
    ['shootout-goal', 'home', 'Kelsey Mooney', '', '2-0'], ['shootout-goal', 'away', 'Cian Harries', '', '2-1'],
    ['shootout-goal', 'home', 'Rekeem Harper', '', '3-1'], ['shootout-goal', 'away', 'Sam Austin', '', '3-2'],
    ['shootout-goal', 'home', 'Thierry Latty-Fairweather', '', '4-2'], ['shootout-goal', 'away', 'Layton Love', '', '4-3'],
    ['shootout-goal', 'home', 'Innes Cameron', '', '5-3']]);
  assert.deepEqual([kicks[1].other, kicks[1].playerId, kicks[0].minute, kicks[0].id], ['Ben Winterbottom', '122082', '', '56125569']);
  // The kicks sit between the shootout marker and the end of the match.
  const notes = events.map((e) => e.note || e.kind);
  assert.deepEqual([notes.indexOf('Penalty shootout') + 1, notes.indexOf('End of match') - 1],
    [events.indexOf(kicks[0]), events.indexOf(kicks.at(-1))]);
  // The shootout never moves the match score: the last goal of the match is still 3-3.
  assert.equal(kinds(events, 'goal', 'penalty-goal', 'own-goal').at(-1).score, '3-3');
});

test('timeline: a shootout straight after 90 minutes, with misses; order survives without commentary', () => {
  const json = load('events-shootout-miss'); // Manchester United 1-1 Leeds United, 5-4 on penalties
  const events = parseEvents(json, '360', '357');
  assert.ok(events.some((e) => e.note === 'End of 90 minutes') && !events.some((e) => e.note === 'Full time'));
  const kicks = kinds(events, 'shootout-goal', 'shootout-missed');
  assert.equal(kicks.length, 12);
  assert.deepEqual(kicks.map((e) => e.side), Array.from({ length: 12 }, (_, i) => (i % 2 ? 'home' : 'away')));
  assert.deepEqual(kinds(events, 'shootout-missed').map((e) => [e.side, e.player, e.other, e.note, e.score]), [
    ['away', 'Harry Wilson', 'Dermot Mee', 'saved', '1-1'], ['home', 'Bruno Fernandes', '', 'missed', '3-3'],
    ['away', 'James Justin', '', 'missed', '4-4']]);
  assert.equal(kicks.at(-1).score, '5-4');
  assert.equal(events.at(-1).note, 'End of match');
  delete json.commentary;
  const bare = kinds(parseEvents(json, '360', '357'), 'shootout-goal', 'shootout-missed');
  assert.deepEqual(bare.map((e) => [e.player, e.score]), kicks.map((e) => [e.player, e.score]));
  assert.deepEqual(kinds(bare, 'shootout-missed').map((e) => e.note), ['', '', '']);
});

test('timeline: sides fall back to the header when the ids are missing or wrong', () => {
  const json = load('events-league');
  const want = parseEvents(json, '360', '366');
  assert.deepEqual(parseEvents(json), want);
  assert.deepEqual(parseEvents(json, 'x', 'y'), want);
  assert.deepEqual(parseEvents(json, 360, 366), want);
  delete json.header;
  assert.deepEqual(parseEvents(json, '360', '366'), want);
  assert.ok(parseEvents(json).every((e) => e.side === null));
});

test('timeline: without anything shared with the commentary a VAR call is placed by the clock', () => {
  const json = load('events-penalty-second-yellow');
  json.commentary = json.commentary.filter((c) => c.text);
  const events = parseEvents(json, '388', '337');
  const at = events.findIndex((e) => e.kind === 'var');
  assert.deepEqual(events.slice(at - 1, at + 2).map((e) => e.minute), ["27'", "43'", "45'"]);
  // And one the feed puts in keyEvents itself is not doubled.
  const twice = load('events-penalty-second-yellow');
  const call = twice.commentary.find((c) => c.text).play;
  twice.keyEvents.splice(twice.keyEvents.findIndex((e) => e.type.text === 'Penalty - Scored'), 0, { ...call, team: { id: '337' } });
  assert.equal(kinds(parseEvents(twice, '388', '337'), 'var').length, 1);
});

test('timeline: wordings not in the fixtures', () => {
  const play = (type, text, extra = {}) => ({ id: '1', type: { text: type }, text, clock: { displayValue: "90'+3'" },
    team: { id: '1' }, participants: [{ athlete: { id: '7', displayName: 'Dan Burn' } }], ...extra });
  const one = (...a) => parseEvents({ keyEvents: [play(...a)] }, '1', '2')[0];
  // Newcastle v Nottingham Forest, 30 Dec 2026, as the feed worded it.
  assert.deepEqual(line(one('Red Card', 'Dan Burn (Newcastle United) is shown the red card for violent conduct.')),
    ["90'+3'", 'red', 'home', 'Dan Burn', '', 'violent conduct', '']);
  assert.equal(one('Penalty - Missed', 'Penalty missed. Dan Burn (Newcastle United) right footed shot is close, but misses to the right.').note, 'penalty missed');
  // Castellón v Albacete, 16 Dec 2026: a penalty against the bar has a type of its own and was being dropped.
  assert.deepEqual(line(one('Penalty - Hit Woodwork', 'Penalty missed! Still Castellón 3, Albacete 1. Dan Burn (Albacete) hits the bar with a right footed shot.')),
    ["90'+3'", 'penalty-missed', 'home', 'Dan Burn', '', 'penalty missed', '']);
  assert.equal(one('Goal - Free-kick', 'Goal! Newcastle United 1, Nottingham Forest 0. Dan Burn (Newcastle United) from a free kick.').note, 'free kick');
  assert.equal(one('VAR - Referee decision cancelled', 'VAR Decision: No Goal Newcastle United 1-1 Nottingham Forest.').note, 'VAR: goal disallowed');
  // Team names with digits in them do not confuse the score.
  assert.equal(one('Goal', 'Goal! 1. FC Köln 2, Schalke 04 1. Dan Burn (1. FC Köln) header.').score, '2-1');
  // An unknown type is dropped unless it scored.
  assert.equal(one('Drinks Break', ''), undefined);
  assert.equal(one('Something New', '', { scoringPlay: true }).kind, 'goal');
  // A goal with a sentence that names no assist does not take the second participant as one.
  const two = [{ athlete: { id: '7', displayName: 'Dan Burn' } }, { athlete: { id: '8', displayName: 'Nick Pope' } }];
  assert.equal(one('Goal', 'Goal! A 1, B 0. Dan Burn (A) header.', { participants: two }).other, '');
  assert.equal(one('Goal', undefined, { participants: two }).other, 'Nick Pope');
});

test('timeline: before kick-off, and garbage, give an empty list', () => {
  const pre = load('events-prematch'); // Manchester United v Newcastle United, not started: no keyEvents key
  assert.equal(pre.header.competitions[0].status.type.state, 'pre');
  assert.equal('keyEvents' in pre, false);
  assert.deepEqual(parseEvents(pre, '360', '361'), []);
  for (const bad of [null, undefined, 3, 'x', [], {}, { keyEvents: null }, { keyEvents: {} }, { keyEvents: [] },
    { keyEvents: [null, 3, 'x', []] }]) assert.deepEqual(parseEvents(bad, '1', '2'), []);
  const odd = { keyEvents: [{}, { type: null }, { type: { text: 'Goal' }, participants: 'x', clock: 5, team: 7, text: 9 },
    { type: { text: 'Substitution' }, participants: [null, {}] }], commentary: [null, { play: 3 }, { play: { type: { text: 'VAR' } } }],
    shootout: [null, { shots: [null, {}] }, { id: '1', shots: 'x' }], rosters: [null, { roster: [null, {}] }], header: { competitions: [{ competitors: [null, 3] }] } };
  const out = parseEvents(odd, '1', '2');
  assert.deepEqual(out.map((e) => e.kind), ['goal', 'sub', 'var', 'shootout-missed']);
  assert.ok(out.every((e) => FIELDS.every((f) => f === 'side' ? e[f] === null : typeof e[f] === 'string')));
});
