// Lineups and match stats from the feed's match summary. Pure: no DOM, no network, no clock.
//
// API
// ---
// parseSummary(json, homeId, awayId) -> { lineups: { home: Side|null, away: Side|null }, stats: Stat[] }
//   json            the parsed body of .../soccer/{league}/summary?event={id}
//   homeId, awayId  team ids as strings (match.home.id / match.away.id from logic.js). Teams are matched
//                   by id first, then by the feed's own homeAway marker.
//   Never throws. Garbage in gives { lineups: { home: null, away: null }, stats: [] }.
//   A side is null until the feed lists its starters (usually about an hour before kick-off).
//
// Side = {
//   formation  '4-2-3-1' style, '' if unknown
//   confirmed  true when exactly 11 starters are known
//   rows       Player[][], the starters laid out for a pitch. rows[0] is [goalkeeper], then defence and so
//              on up to the attack. Inside a row players run from the team's own LEFT to its own RIGHT
//              (so the left back is first in the defence row). Every starter is in exactly one row and
//              no row is empty. If the feed names no goalkeeper, rows simply starts with the defence.
//   bench      Player[], the non-starters: those who came on (earliest first), then the unused ones
// }
// Player = {
//   id, name   full display name, e.g. 'Cole Palmer'
//   short      label for under a dot: 'Palmer', 'João Pedro', 'van Ewijk'
//   number     shirt number as a string, '' if none
//   pos        the feed's short position, '' if none. Coarse before kick-off (G D M F), detailed after
//              (LB, CD-L, CM-R, AM-L, F ...). It is the feed's own wording and sometimes odd (the
//              holding pair of a 4-2-3-1 is 'LM'/'RM'), so show it as a hint, not as the truth.
//              Always '' for the bench, and '' for every starter of a side, the goalkeeper included,
//              while the feed still labels them 'SUB' (seen 45 minutes before a kick-off). Take the
//              goalkeeper from rows[0], never from pos.
//   starter    boolean
//   on         minute they came on ("57'", "90'+3'"), null if they did not. '' if they did but the feed
//              gives no minute, so test `on !== null`.
//   off        minute they were substituted off, same rules. A sending-off is `red`, not `off`.
//              A starter normally has `on` null. Rarely the feed takes a starter off and later brings
//              him back; he then has both, with `on` later than `off` ("25'" off, "74'" on).
//   goals, ownGoals, assists   counts (own goals are never counted in goals)
//   yellow, red                booleans. A second yellow is yellow AND red; a straight red is red only.
// }
// Stat = { key, label, home, away, homeText, awayText, percent }
//   In this order, each only if the feed has it for both teams: possession, shots, shotsOnTarget, passes,
//   passAccuracy, corners, fouls, offsides, yellowCards, redCards, saves, tackles, interceptions, clearances.
//   home/away are numbers (percent stats are 0..100, one decimal); homeText/awayText are ready to show
//   ('71.9%', '13'). stats is [] before kick-off (the feed then holds season totals, which are not shown)
//   and when every number is zero (the feed has nothing for the match).

// Where each formationPlace stands, by formation. The feed numbers places 1-11 in the data provider's
// own scheme, which is neither row order nor the same from one formation to the next. Each entry lists
// the rows after the goalkeeper (place 1), every row from the team's LEFT to its RIGHT.
// Checked against 470 finished matches (940 line-ups, 21 Oct - 27 Dec 2026, the six leagues in
// logic.js): after kick-off the feed labels every starter LB / CD-L / CM-R ..., and those labels agree
// with this table in all but 4 of the 937 line-ups that used one of these formations. In those 4 the
// labels are shuffled (a right winger tagged as the central AM), so the table wins whenever it applies.
// Only formations seen at least 3 times are listed. Anything else goes to layoutByLabels below; seen
// but too rarely to list: 4-2-2-2 (twice: [3,6,5,2] [8,4] [11,7] [9,10]) and 4-1-2-1-2 (once:
// [3,6,5,2] [4] [11,7] [8] [9,10]).
const SHAPES = {
  '4-2-3-1': [[3, 6, 5, 2], [4, 8], [11, 10, 7], [9]],
  '3-4-2-1': [[4, 5, 6], [3, 8, 7, 2], [11, 10], [9]],
  '4-3-3': [[3, 6, 5, 2], [8, 4, 7], [11, 9, 10]],
  '3-5-2': [[4, 5, 6], [3, 8, 11, 7, 2], [9, 10]],
  '4-4-2': [[3, 6, 5, 2], [11, 8, 4, 7], [9, 10]],
  '4-1-4-1': [[3, 6, 5, 2], [4], [11, 10, 8, 7], [9]],
  '5-3-2': [[3, 4, 5, 6, 2], [11, 8, 7], [9, 10]],
  '3-1-4-2': [[6, 4, 5], [8], [3, 11, 7, 2], [10, 9]],
  '3-4-3': [[4, 5, 6], [3, 8, 7, 2], [11, 9, 10]],
  '4-5-1': [[3, 6, 5, 2], [11, 8, 10, 4, 7], [9]],
  '5-4-1': [[3, 4, 5, 6, 2], [11, 10, 8, 7], [9]],
  '4-3-2-1': [[3, 6, 5, 2], [7, 4, 8], [11, 10], [9]],
  '3-5-1-1': [[4, 5, 6], [3, 8, 11, 7, 2], [10], [9]],
  '3-4-1-2': [[4, 5, 6], [3, 8, 7, 2], [9], [11, 10]],
  '4-4-1-1': [[3, 6, 5, 2], [11, 8, 4, 7], [10], [9]],
  '4-1-3-2': [[3, 6, 5, 2], [4], [11, 8, 7], [10, 9]],
};

// What the feed's position labels mean: [line, depth, side]. Depth orders the lines from the back;
// side runs from -2 (wide left) to 2 (wide right). 'SW' is what the feed calls a lone holding
// midfielder (3-1-4-2, 4-1-3-2), and 'RCF' a second striker playing off the front man.
const LABELS = {
  D: ['D', 1, 0], LB: ['D', 1, -2], RB: ['D', 1, 2], CD: ['D', 1, 0], CB: ['D', 1, 0],
  LWB: ['D', 1, -2], RWB: ['D', 1, 2],
  SW: ['M', 1.5, 0], DM: ['M', 2, 0],
  M: ['M', 3, 0], LM: ['M', 3, -2], RM: ['M', 3, 2], CM: ['M', 3, 0],
  AM: ['M', 4, 0],
  LW: ['F', 5, -2], RW: ['F', 5, 2], LF: ['F', 5, -2], RF: ['F', 5, 2],
  CF: ['F', 5, 0], LCF: ['F', 5, -1], RCF: ['F', 5, 1],
  F: ['F', 6, 0], ST: ['F', 6, 0], S: ['F', 6, 0],
};
const COARSE = new Set(['', 'G', 'D', 'M', 'F']);

// Used only when the labels are coarse and the formation is not in SHAPES: the side a place usually
// takes within its line. Approximate by nature.
const PLACE_SIDE = {
  D: { 3: -2, 2: 2 },
  M: { 3: -2, 11: -1.5, 8: -1, 4: 0.5, 7: 1.5, 2: 2 },
  F: { 11: -1, 9: -0.25, 10: 0.25, 7: 1 },
};

const EMPTY = () => ({ lineups: { home: null, away: null }, stats: [] });
const str = (v) => (v == null ? '' : String(v));
const flag = (v) => v === true || (v != null && typeof v === 'object' && v.didSub === true);

// "57'" -> 5700, "90'+3'" -> 9003, unknown -> last.
function minuteKey(text) {
  const m = /(\d+)\D*(\d+)?/.exec(str(text));
  return m ? Number(m[1]) * 100 + Number(m[2] ?? 0) : Infinity;
}

// '4231', '4-2-3-1', 4231 -> { text: '4-2-3-1', sizes: [4, 2, 3, 1] }. sizes is null unless the rows
// add up to the ten outfield players; text is '' for anything that does not read as a formation.
function readFormation(raw) {
  const s = str(raw).trim();
  if (!/^\d[\d\s\-–.]*$/.test(s)) return { text: '', sizes: null };
  const parts = (/\D/.test(s) ? s.split(/\D+/).filter(Boolean) : [...s]).map(Number);
  const total = parts.reduce((a, b) => a + b, 0);
  if (parts.length < 2 || parts.length > 6 || parts.includes(0) || total < 7 || total > 10) return { text: '', sizes: null };
  return { text: parts.join('-'), sizes: total === 10 ? parts : null };
}

function shortName(a) {
  const display = str(a.displayName || a.fullName).trim();
  const given = str(a.shortName).trim();
  const last = str(a.lastName).trim();
  // The feed's lastName is the legal surname, which is not always what the player is known by
  // ('Joel Monteiro' has lastName 'Almada Monteiro'), so it is used only when the short name agrees.
  if (last && (!given || given === last || given.endsWith(` ${last}`))) return last;
  return given.replace(/^\p{Lu}\.\s+/u, '') || display;
}

function player(entry) {
  const a = entry.athlete && typeof entry.athlete === 'object' ? entry.athlete : {};
  const starter = entry.starter === true;
  let goals = 0, ownGoals = 0, assists = 0, yellows = 0, reds = 0;
  const subs = [];
  for (const p of Array.isArray(entry.plays) ? entry.plays : []) {
    if (!p || typeof p !== 'object' || p.shootout) continue;
    if (p.substitution) subs.push(str(p.clock?.displayValue));
    if (p.yellowCard) yellows++;
    if (p.redCard) reds++;
    // An own goal arrives as a scoring play with didScore set, so it has to be taken out first.
    if (p.ownGoal) { if (!p.didAssist) ownGoals++; }
    else if (p.scoringPlay && p.didScore) goals++;
    else if (p.scoringPlay && p.didAssist) assists++;
  }
  // A player's substitution plays alternate in time: a starter's first is going off, a substitute's
  // first is coming on. The feed sometimes brings a substituted starter back on (seen in 1 of 470
  // matches: off at 25', back on at 74', which the feed's own event list confirms), so a starter's
  // second substitution play is a return, not a later exit.
  const cameOn = !starter && (flag(entry.subbedIn) || subs.length > 0);
  const wentOff = flag(entry.subbedOut) || (starter ? subs.length > 0 : subs.length > 1);
  const cameBack = starter && subs.length > 1;
  const abbr = str(entry.position?.abbreviation).trim();
  const display = str(a.displayName || a.fullName).trim();
  return {
    id: str(a.id), name: display || shortName(a), short: shortName(a) || display,
    number: str(entry.jersey).trim(),
    pos: abbr.toUpperCase() === 'SUB' ? '' : abbr,
    starter,
    on: cameOn ? subs[0] ?? '' : cameBack ? subs[1] : null,
    off: wentOff ? (cameOn ? subs[1] : subs[0]) ?? '' : null,
    goals, ownGoals, assists,
    // A second yellow is one yellow play and one red play; two yellows without the red still mean off.
    yellow: yellows > 0, red: reds > 0 || yellows > 1,
  };
}

// [line, depth, side] for a starter, from the feed's label.
function readLabel(pos) {
  const m = /^(.*?)(?:-([LR]))?$/.exec(pos.toUpperCase());
  const known = LABELS[m[1]];
  if (!known) return ['', 3, 0];
  return [known[0], known[1], known[2] || (m[2] === 'L' ? -1 : m[2] === 'R' ? 1 : 0)];
}

// Rows when SHAPES cannot be used: an unlisted formation, a missing or repeated place, or fewer
// than 11 starters. Nobody is dropped.
function layoutByLabels(listed, sizes) {
  // For a while after the line-ups come out the feed can label every starter 'SUB' (seen 45 minutes
  // before a kick-off), which leaves no line-up position at all. Such a starter is placed by the
  // player's own position, which the feed always has as G / D / M / F.
  const starters = listed.map((s) => ({ ...s, label: (s.p.pos || s.own).toUpperCase() }));
  const isKeeper = (s) => /^(G|GK)$/.test(s.label);
  let keepers = starters.filter(isKeeper);
  if (!keepers.length) keepers = starters.filter((s) => s.place === 1 && COARSE.has(s.label)).slice(0, 1);
  const out = starters.filter((s) => !keepers.includes(s)).map((s) => {
    const [line, depth, side] = readLabel(s.label);
    return { ...s, line: line || 'M', depth, side };
  });
  // Coarse labels carry no side, so lean on the place number. A back line that includes place 4
  // is a three or a five, where the centre-backs run 4-5-6; in a four they run 6-5.
  const three = out.some((s) => s.line === 'D' && s.place === 4);
  for (const s of out) {
    if (s.side !== 0 || !COARSE.has(s.label)) continue;
    s.side = PLACE_SIDE[s.line]?.[s.place]
      ?? (s.line !== 'D' ? 0 : three ? { 4: -1, 6: 1 }[s.place] ?? 0 : { 6: -1, 5: 1 }[s.place] ?? 0);
  }
  const acrossPitch = (row) => row.sort((a, b) => a.side - b.side || a.i - b.i);
  const detailed = out.some((s) => !COARSE.has(s.label));
  let rows;
  if (detailed && sizes && out.length === 10) {
    // Detailed labels give every player a depth, so the formation's own row sizes can be filled.
    const byDepth = [...out].sort((a, b) => a.depth - b.depth || a.i - b.i);
    let at = 0;
    rows = sizes.map((n) => byDepth.slice(at, (at += n)));
  } else {
    rows = ['D', 'M', 'F'].map((line) => out.filter((s) => s.line === line));
  }
  return [keepers, ...rows.map(acrossPitch)].filter((r) => r.length).map((r) => r.map((s) => s.p));
}

function layout(starters, formation) {
  const shape = SHAPES[formation.text];
  const byPlace = new Map(starters.map((s) => [s.place, s.p]));
  const clean = starters.length === 11 && byPlace.size === 11
    && Array.from({ length: 11 }, (_, k) => k + 1).every((n) => byPlace.has(n));
  if (shape && clean) return [[byPlace.get(1)], ...shape.map((row) => row.map((n) => byPlace.get(n)))];
  return layoutByLabels(starters, formation.sizes);
}

function side(entry) {
  if (!entry || !Array.isArray(entry.roster)) return null;
  const all = entry.roster.filter((e) => e && typeof e === 'object')
    .map((e, i) => ({ p: player(e), place: Number(e.formationPlace) || 0, i, own: str(e.athlete?.position?.abbreviation).trim() }));
  const starters = all.filter((s) => s.p.starter);
  if (!starters.length) return null;
  const formation = readFormation(entry.formation);
  const bench = all.filter((s) => !s.p.starter);
  const used = bench.filter((s) => s.p.on !== null)
    .sort((a, b) => minuteKey(a.p.on) - minuteKey(b.p.on) || a.i - b.i);
  return {
    formation: formation.text,
    confirmed: starters.length === 11,
    rows: layout(starters, formation),
    bench: [...used, ...bench.filter((s) => s.p.on === null)].map((s) => s.p),
  };
}

// The home and away entries of a two-team list: by team id first, then by the feed's homeAway.
function pair(list, homeId, awayId) {
  const items = (Array.isArray(list) ? list : []).filter((x) => x && typeof x === 'object');
  const byId = (id) => (str(id) ? items.find((x) => str(x.team?.id) === str(id)) : undefined);
  const home = byId(homeId) ?? items.find((x) => x.homeAway === 'home' && x !== byId(awayId)) ?? null;
  const away = byId(awayId) ?? items.find((x) => x.homeAway === 'away' && x !== home) ?? null;
  return [home, away === home ? null : away];
}

const count = (name) => (get) => get(name);
// The feed's passPct is a fraction rounded to one decimal (0.7), so accuracy comes from the raw counts.
const share = (part, whole) => (get) => {
  const a = get(part), b = get(whole);
  return a == null || b == null ? null : b > 0 ? Math.round((a / b) * 1000) / 10 : 0;
};
const STATS = [
  ['possession', 'Possession', count('possessionPct'), true],
  ['shots', 'Shots', count('totalShots')],
  ['shotsOnTarget', 'Shots on target', count('shotsOnTarget')],
  ['passes', 'Passes', count('totalPasses')],
  ['passAccuracy', 'Pass accuracy', share('accuratePasses', 'totalPasses'), true],
  ['corners', 'Corners', count('wonCorners')],
  ['fouls', 'Fouls', count('foulsCommitted')],
  ['offsides', 'Offsides', count('offsides')],
  ['yellowCards', 'Yellow cards', count('yellowCards')],
  ['redCards', 'Red cards', count('redCards')],
  ['saves', 'Saves', count('saves')],
  ['tackles', 'Tackles', count('totalTackles')],
  ['interceptions', 'Interceptions', count('interceptions')],
  ['clearances', 'Clearances', count('totalClearance')],
];
// Only a match in progress or over has these; before kick-off the same list holds season totals.
const MATCH_ONLY = ['possessionPct', 'totalShots', 'totalPasses'];

function reader(team) {
  const values = new Map();
  for (const s of Array.isArray(team?.statistics) ? team.statistics : []) {
    if (!s || typeof s !== 'object') continue;
    const text = str(s.displayValue ?? s.value).replace('%', '').trim();
    const n = text === '' ? NaN : Number(text);
    if (s.name && Number.isFinite(n)) values.set(String(s.name), n);
  }
  return (name) => values.get(name) ?? null;
}

function matchStats(json, homeId, awayId) {
  if (json.header?.competitions?.[0]?.status?.type?.state === 'pre') return [];
  const [home, away] = pair(json.boxscore?.teams, homeId, awayId).map(reader);
  if (![home, away].every((get) => MATCH_ONLY.some((name) => get(name) != null))) return [];
  const show = (n, percent) => (percent ? `${Number(n.toFixed(1))}%` : String(n));
  const out = [];
  for (const [key, label, read, percent = false] of STATS) {
    const h = read(home), a = read(away);
    if (h == null || a == null) continue;
    out.push({ key, label, home: h, away: a, homeText: show(h, percent), awayText: show(a, percent), percent });
  }
  // All zeros is the feed's way of saying it has no numbers (some older matches, the first seconds of a new one).
  return out.some((s) => s.home !== 0 || s.away !== 0) ? out : [];
}

export function parseSummary(json, homeId, awayId) {
  const out = EMPTY();
  if (!json || typeof json !== 'object') return out;
  try {
    const [home, away] = pair(json.rosters, homeId, awayId);
    out.lineups = { home: side(home), away: side(away) };
  } catch { out.lineups = { home: null, away: null }; }
  try { out.stats = matchStats(json, homeId, awayId); } catch { out.stats = []; }
  return out;
}
