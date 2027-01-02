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
//
// parseEvents(json, homeId, awayId) -> Event[]
//   The match timeline, oldest first: goals with their assists, cards, substitutions, missed penalties,
//   VAR decisions, the period markers and the kicks of a shootout. Same json and ids as parseSummary.
//   Never throws. [] when the feed has no keyEvents (before kick-off the key is simply absent).
//
// Event = {
//   id        the feed's play id, '' if none
//   minute    "66'", "90'+4'", or '' (kick-off and shootout kicks have none)
//   kind      'goal' | 'own-goal' | 'penalty-goal' | 'penalty-missed' | 'yellow' | 'second-yellow' | 'red'
//             | 'sub' | 'var' | 'period' | 'shootout-goal' | 'shootout-missed'
//   side      'home' | 'away' | null. The team the event belongs to: who scored, whose player was carded
//             or substituted, who took the penalty, who the VAR call is about. For an own goal it is the
//             side whose score went UP, not the side of the player named. null for period markers.
//   player    display name of the main person, '' if none: the scorer (for an own goal the unlucky
//             defender, who plays for the OTHER side), the carded player, the player coming ON, the
//             penalty taker, the player a VAR call names
//   playerId  his feed id, '' if unknown
//   other     the second person, '' if none: the assister of a goal, the player going OFF in a
//             substitution, the goalkeeper who saved a penalty
//   otherId   his feed id, '' if unknown (always '' for a goalkeeper; an assister named only in the
//             feed's sentence gets his id from the line-ups when he is listed there)
//   note      short extra words, '' if none
//               goals      'penalty', 'own goal', 'header', 'volley', 'free kick', and ', VAR confirmed'
//                          added when the feed says the goal stood after a review
//               penalties  'penalty saved' | 'penalty missed'; shootout misses 'saved' | 'missed'
//               cards      'second yellow'; a straight red carries the reason ('violent conduct')
//               sub        'injury' when the feed says so
//               var        'VAR: penalty', 'VAR: card upgraded', 'VAR: goal disallowed', ...
//               period     'Kick-off', 'Half-time', 'Second half', 'Full time', 'End of 90 minutes',
//                          'Extra time', 'Extra time half-time', 'Extra time second half',
//                          'End of extra time', 'Penalty shootout', 'End of match'
//   score     home-away after the event when the feed's sentence gives it: '1-0' on goals, and on the
//             period markers that quote it (half-time, full time). On shootout kicks it is the shootout
//             tally after the kick ('3-2'), also after a miss. '' otherwise.
// }
//   Where things come from (checked on 17 summaries, Aug - Dec 2026: Premier League, La Liga, Champions
//   League, FA Cup, League Cup, a friendly):
//   - keyEvents has goals, cards, substitutions, in-play penalties and the period markers.
//   - VAR decisions are NOT in keyEvents; they are only in `commentary`, from where they are merged in
//     at the place the commentary has them. The same goes for shootout kicks, which are read from the
//     summary's `shootout` list (it has player and team ids) and ordered by the commentary.
//   - 'Start Delay' / 'End Delay' (stoppages, mostly injuries, half of them with no words at all) are
//     dropped, as is any type this file does not know, unless it is a scoring play (then it is a goal).
//   - Smaller cup ties come without period markers; nothing is made up for them.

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

// ---- Timeline ----

const PERIODS = {
  kickoff: 'Kick-off', halftime: 'Half-time', 'start-2nd-half': 'Second half', 'end-regular-time': 'Full time',
  'start-extra-time': 'Extra time', 'halftime-extra-time': 'Extra time half-time',
  'start-2nd-half-extra-time': 'Extra time second half', 'end-extra-time': 'End of extra time',
  'start-shootout': 'Penalty shootout', 'end-match': 'End of match',
};
const GOAL_STYLE = [[/header/, 'header'], [/volley/, 'volley'], [/free-?kick/, 'free kick']];
// 'VAR Decision: Penalty Brentford.' and 'VAR Decision: Card upgraded Tyrone Mings (Aston Villa).' are
// the two wordings seen. The 'goal' ones are the data provider's other known wordings, not yet met here.
const VAR_WORDS = [[/^no goal/i, 'goal disallowed'], [/^goal/i, 'goal stands'], [/^no penalty/i, 'no penalty'],
  [/^penalty/i, 'penalty'], [/^card upgraded/i, 'card upgraded']];

// 'Penalty - Scored' -> 'penalty-scored'. The feed's own slug has a triple dash ('penalty---scored').
const slug = (type) => str(type?.type || type?.text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const fold = (name) => str(name).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
const people = (play) => (Array.isArray(play?.participants) ? play.participants : [])
  .map((p) => ({ id: str(p?.athlete?.id), name: str(p?.athlete?.displayName).trim() }));

// 'Goal! Arsenal 2, Real Madrid 4. ...' -> { home: 2, away: 4 }. The home side is always named first.
// In a shootout the kicks are in brackets ('Barrow 3(1), Kidderminster Harriers 3.') and are skipped.
function scoreIn(text) {
  const m = / (\d+)(?:\(\d+\))?, [^,]+? (\d+)(?:\(\d+\))?\.(?=\s|$|\p{Lu})/u.exec(str(text));
  return m ? { home: Number(m[1]), away: Number(m[2]) } : null;
}

function eventKind(play) {
  const type = slug(play.type);
  const text = str(play.text);
  if (/^var/.test(type)) return 'var';
  if (/own-goal/.test(type)) return 'own-goal';
  if (/penalty.*scored/.test(type)) return 'penalty-goal';
  // 'Penalty - Saved', 'Penalty - Missed' and 'Penalty - Hit Woodwork' (Castellón v Albacete, 16 Dec 2026:
  // 'Penalty missed! Still Castellón 3, Albacete 1. José Corpas (Albacete) hits the bar ...').
  if (/penalty.*(saved|missed|woodwork)/.test(type) || (/^penalty/.test(type) && /^penalty (missed|saved)/i.test(text))) return 'penalty-missed';
  if (/^goal/.test(type)) return 'goal';
  // The feed has no type for a second yellow: it is a 'Red Card' whose sentence starts 'Second yellow card to'.
  if (/second-yellow/.test(type) || (/(red|yellow)-card/.test(type) && /^second yellow/i.test(text))) return 'second-yellow';
  if (/red-card/.test(type)) return 'red';
  if (/yellow-card/.test(type)) return 'yellow';
  if (/^substitution/.test(type)) return 'sub';
  if (PERIODS[type]) return 'period';
  return play.scoringPlay === true ? 'goal' : null;
}

export function parseEvents(json, homeId, awayId) {
  try { return timeline(json, homeId, awayId); } catch { return []; }
}

function timeline(json, homeId, awayId) {
  if (!json || typeof json !== 'object') return [];
  const raw = (Array.isArray(json.keyEvents) ? json.keyEvents : []).filter((e) => e && typeof e === 'object');
  if (!raw.length) return [];
  const commentary = (Array.isArray(json.commentary) ? json.commentary : [])
    .filter((c) => c && typeof c === 'object' && c.play && typeof c.play === 'object');

  // Which side a team is: the ids passed in (ignored when the header knows the teams and does not list
  // them), then the header's own home/away, then the team's name (commentary plays name the team but
  // carry no id).
  const sideById = new Map(), sideByName = new Map(), idByName = new Map();
  const listed = (Array.isArray(json.header?.competitions?.[0]?.competitors) ? json.header.competitions[0].competitors : [])
    .filter((c) => c && typeof c === 'object').map((c) => ({ id: str(c.team?.id ?? c.id), where: c.homeAway, team: c.team ?? {} }));
  const known = (id) => !listed.length || listed.some((c) => c.id === id);
  if (str(homeId) && known(str(homeId))) sideById.set(str(homeId), 'home');
  if (str(awayId) && known(str(awayId)) && !sideById.has(str(awayId))) sideById.set(str(awayId), 'away');
  for (const c of listed) {
    const free = (c.where === 'home' || c.where === 'away') && ![...sideById.values()].includes(c.where);
    if (c.id && !sideById.has(c.id) && free) sideById.set(c.id, c.where);
  }
  for (const c of listed) {
    for (const n of [c.team.displayName, c.team.name, c.team.shortDisplayName, c.team.location]) {
      if (str(n).trim() && sideById.has(c.id)) sideByName.set(fold(n), sideById.get(c.id));
    }
  }
  for (const e of raw) {
    const s = sideById.get(str(e.team?.id));
    if (s && str(e.team?.displayName).trim()) sideByName.set(fold(e.team.displayName), s);
    for (const p of people(e)) if (p.id && p.name && !idByName.has(fold(p.name))) idByName.set(fold(p.name), p.id);
  }
  for (const r of Array.isArray(json.rosters) ? json.rosters : []) {
    for (const e of Array.isArray(r?.roster) ? r.roster : []) {
      const id = str(e?.athlete?.id), name = fold(e?.athlete?.displayName);
      if (id && name && !idByName.has(name)) idByName.set(name, id);
    }
  }
  const sideOf = (team) => sideById.get(str(team?.id)) ?? sideByName.get(fold(team?.displayName)) ?? null;
  const person = (p) => ({ name: p?.name ?? '', id: p?.id || idByName.get(fold(p?.name)) || '' });

  const shots = shootoutKicks(json, commentary, sideOf);
  // A play without an id can be neither matched nor doubled.
  const shotIds = new Set(shots.map((k) => k.id).filter(Boolean));
  const index = new Map(raw.map((e, i) => [str(e.id), i]).filter(([id]) => id));
  const later = (i, test) => raw.slice(i + 1).some(test);

  // One play -> one Event, or null for the ones that are dropped.
  const build = (play, i) => {
    const kind = eventKind(play);
    if (!kind || shotIds.has(str(play.id))) return null;
    const type = slug(play.type), text = str(play.text);
    const [first, second] = people(play).map(person);
    const ev = {
      id: str(play.id), minute: str(play.clock?.displayValue), kind, side: sideOf(play.team),
      player: first?.name ?? '', playerId: first?.id ?? '', other: '', otherId: '', note: '', score: '',
    };
    if (kind === 'period') {
      const more = type === 'end-regular-time'
        && later(i, (e) => Number(e.period?.number) > 2 || /extra-time|shootout/.test(slug(e.type)));
      Object.assign(ev, { side: null, player: '', playerId: '', note: more ? 'End of 90 minutes' : PERIODS[type] });
      if (type === 'kickoff') ev.minute = '';
    } else if (kind === 'sub') {
      if (second) Object.assign(ev, { other: second.name, otherId: second.id });
      if (/because of an injury/i.test(text)) ev.note = 'injury';
    } else if (kind === 'goal' || kind === 'penalty-goal' || kind === 'own-goal') {
      const notes = [kind === 'own-goal' ? 'own goal' : kind === 'penalty-goal' ? 'penalty' : GOAL_STYLE.find(([re]) => re.test(type))?.[1]];
      if (/confirmed following VAR/i.test(text)) notes.push('VAR confirmed');
      ev.note = notes.filter(Boolean).join(', ');
      // The second participant of a goal is the assister. The sentence ('... Assisted by X with a cross.')
      // is the cross-check: when there is a sentence and it names no assist, the second name is not trusted;
      // when it names one the feed left out of the participants (seen in FA Cup ties), the name is taken from it.
      const told = /Assisted by (.+?)(?: with | following |\.|$)/.exec(text)?.[1]?.trim();
      if (kind === 'goal') {
        const helper = second && (told || !text) ? second : told ? person({ name: told }) : null;
        if (helper) Object.assign(ev, { other: helper.name, otherId: helper.id });
      }
    } else if (kind === 'penalty-missed') {
      const saved = /saved/i.test(`${type} ${text}`);
      ev.note = saved ? 'penalty saved' : 'penalty missed';
      if (saved) ev.other = keeper(text);
    } else if (kind === 'second-yellow') {
      ev.note = 'second yellow';
    } else if (kind === 'red') {
      ev.note = /shown the red card for (?:an? )?(.+?)\.?$/i.exec(text)?.[1]?.trim() ?? '';
    } else if (kind === 'var') {
      ev.note = `VAR: ${varWords(text, ev.player, [...sideByName.keys()])}`;
    }
    return ev;
  };

  // at = the keyEvent an item follows (its own index for a keyEvent), nth = its turn among the extras there.
  const items = [];
  raw.forEach((e, i) => { const ev = build(e, i); if (ev) items.push({ at: i, nth: 0, ev, play: e }); });
  let nth = 0;

  // VAR decisions live only in the commentary. Each goes right after the last keyEvent the commentary
  // lists before it; if the two lists share no play at all, it goes by period and clock instead.
  const shared = commentary.some((c) => index.has(str(c.play.id)));
  const seen = new Set(index.keys());
  let last = -1;
  for (const c of commentary) {
    const id = str(c.play.id);
    if (index.has(id)) { last = index.get(id); continue; }
    if (seen.has(id) || eventKind(c.play) !== 'var') continue;
    if (id) seen.add(id);
    const ev = build({ ...c.play, text: c.play.text ?? c.text }, -1);
    if (ev) items.push({ at: shared ? last : byClock(raw, c.play), nth: ++nth, ev, play: c.play });
  }

  // Shootout kicks go after 'Start Shootout', or failing that before a closing 'End Match', or last.
  if (shots.length) {
    const start = raw.findIndex((e) => slug(e.type) === 'start-shootout');
    const end = slug(raw[raw.length - 1].type) === 'end-match' ? raw.length - 1.5 : raw.length;
    for (const ev of shots) items.push({ at: start >= 0 ? start : end, nth: ++nth, ev });
  }
  items.sort((a, b) => a.at - b.at || a.nth - b.nth);

  // The running score, from the feed's own sentences. It settles the side of an own goal: the feed
  // files an own goal under the team that BENEFITS (4 of 4 seen), and the score going up confirms it.
  let now = { home: 0, away: 0 };
  for (const { ev, play } of items) {
    if (!play || /^shootout/.test(ev.kind)) continue;
    const goal = ev.kind === 'goal' || ev.kind === 'own-goal' || ev.kind === 'penalty-goal';
    const told = goal || ev.kind === 'period' ? scoreIn(play.text) : null;
    if (!told) continue;
    ev.score = `${told.home}-${told.away}`;
    if (ev.kind === 'own-goal') {
      const up = ['home', 'away'].filter((s) => told[s] === now[s] + 1);
      if (up.length === 1 && told.home + told.away === now.home + now.away + 1) ev.side = up[0];
    }
    now = told;
  }
  return items.map((x) => x.ev);
}

// 'Penalty saved. X (A) right footed shot saved in the centre of the goal by Robin Roefs (B).' -> 'Robin Roefs'
const keeper = (text) => /saved .*?\bby ([^()]+?) \(/i.exec(str(text))?.[1]?.trim() ?? '';

// 'VAR Decision: Card upgraded Tyrone Mings (Aston Villa).' -> 'card upgraded'; 'VAR Decision: Penalty
// Brentford.' -> 'penalty'. The player and the team are cut off: they are in player and side already.
function varWords(text, player, teams) {
  let words = str(text).replace(/^\s*VAR(?: Decision)?\s*[:-]?\s*/i, '').replace(/\.\s*$/, '').trim();
  const cuts = [player, ...teams].filter(Boolean).map((n) => fold(words).indexOf(fold(n))).filter((n) => n > 0);
  if (cuts.length && fold(words).length === words.length) words = words.slice(0, Math.min(...cuts)).trim();
  words = words.replace(/\s*\([^)]*\)\s*$/, '').trim();
  const known = VAR_WORDS.find(([re]) => re.test(words));
  return known ? known[1] : words ? words[0].toLowerCase() + words.slice(1) : 'review';
}

// Index of the last keyEvent not later than this play, by period and clock (-1 if it precedes them all).
function byClock(raw, play) {
  const key = (p) => [Number(p.period?.number) || 0, Number(p.clock?.value) || 0];
  const [period, clock] = key(play);
  let at = -1;
  raw.forEach((e, i) => { const [p, c] = key(e); if (p < period || (p === period && c <= clock)) at = i; });
  return at;
}

// The kicks of a shootout, in the order they were taken, from the summary's `shootout` list:
// [{ id: teamId, team: name, shots: [{ id, playerId, player, shotNumber, didScore }] }]. A shot's id is
// its commentary play id, and the commentary gives the order (and whether a miss was saved); without
// commentary the ids themselves, which rise with time, give it.
function shootoutKicks(json, commentary, sideOf) {
  const told = new Map();
  commentary.forEach((c, i) => { if (!told.has(str(c.play.id))) told.set(str(c.play.id), { i, text: str(c.play.text ?? c.text) }); });
  const kicks = [];
  for (const team of Array.isArray(json.shootout) ? json.shootout : []) {
    for (const s of Array.isArray(team?.shots) ? team.shots : []) {
      if (!s || typeof s !== 'object') continue;
      kicks.push({ s, side: sideOf({ id: team.id, displayName: team.team }), seen: told.get(str(s.id)) });
    }
  }
  const turn = (k) => [k.seen ? k.seen.i : Infinity, Number(k.s.id) || Infinity, Number(k.s.shotNumber) || 0];
  kicks.sort((a, b) => { const x = turn(a), y = turn(b); return (x[0] - y[0] || 0) || (x[1] - y[1] || 0) || x[2] - y[2]; });
  const tally = { home: 0, away: 0 };
  return kicks.map(({ s, side: kicker, seen }) => {
    const scored = s.didScore === true;
    if (scored && kicker) tally[kicker]++;
    const saved = !scored && /saved/i.test(seen?.text ?? '');
    return {
      id: str(s.id), minute: '', kind: scored ? 'shootout-goal' : 'shootout-missed', side: kicker,
      player: str(s.player).trim(), playerId: str(s.playerId),
      other: saved ? keeper(seen.text) : '', otherId: '',
      note: scored ? '' : saved ? 'saved' : seen ? 'missed' : '',
      score: kicker ? `${tally.home}-${tally.away}` : '',
    };
  });
}
