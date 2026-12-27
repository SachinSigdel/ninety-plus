// A competition's table, its player rankings and the days it has matches. Pure: no DOM, no network.
// Nothing here throws: missing or odd input gives the empty shape.
//
// API
// ---
// parseTable(json) -> { season: number|null, groups: Group[] }
//   json    the parsed body of https://site.api.espn.com/apis/v2/sports/soccer/{league}/standings
//   season  the season's starting year as the feed gives it (2026 for 2026-27), null if unknown
//   groups  one for a league, several for a competition played in groups, [] for one without a table.
//           The cups (eng.fa, eng.league_cup) answer with the season and no table at all; the Champions
//           League and Europa League have one group of 36 called 'League Phase'.
//   Group = { name, rows: Row[] }      name is the feed's own ('2026-27 English Premier League', 'League Phase')
//   Row = { rank, team: { id, name, fullName, logo }, played, won, drawn, lost, goalsFor, goalsAgainst,
//           points, goalDiff, note }
//     rows are sorted by rank. team.name is the short name, team.logo the feed's https crest link or ''.
//     goalDiff is ready to show: '+14', '-3', '0'.
//     note is { text, color } or null: what the place is worth ('Champions League', 'Relegation') and the
//     feed's colour for it as '#rrggbb' ('' if it gives none).
//
// parseLeaders(json) -> Category[]
//   json    the parsed body of
//           https://sports.core.api.espn.com/v2/sports/soccer/leagues/{league}/seasons/{season}/types/1/leaders?limit=10
//   Category = { key, label, rows: { athleteId, teamId, value, text }[] }
//   Only goals, assists, shotsOnTarget, saves, yellowCards and redCards, in that order, each only if it
//   has rows. Rows keep the feed's order (best first); rows with nothing to show (value <= 0) are dropped.
//   The feed names players and teams only by link, so rows carry ids: look the player up with
//   parseAthlete and the team in the table. A competition without rankings (eng.league_cup answers
//   HTTP 404 with { error }) gives [].
//
// parseAthlete(json) -> { id, name, short } | null
//   json    the parsed body of .../leagues/{league}/seasons/{season}/athletes/{id}
//   name 'Erling Haaland', short 'Haaland'. null when the feed gives no id or no name.
//
// matchDays(json, now, { before = 2, after = 4 } = {}) -> { past: string[], next: string[] }
//   json    the parsed body of https://site.api.espn.com/apis/site/v2/sports/soccer/{league}/scoreboard
//           or, better for cups and European competitions, of
//           https://sports.core.api.espn.com/v2/sports/soccer/leagues/{league}/calendar/ondays
//   now     a Date
//   Feed days 'YYYYMMDD' on which the competition has matches, each usable as scoreboard?dates=YYYYMMDD.
//   next = today and later, soonest first, at most `after`; past = before today, most recent first, at
//   most `before`. Today is the UTC date of `now`, because the feed files a match under the UTC date of
//   its kick-off.
//
//   What the feed gives depends on the competition (all checked against the live feed, 27 Dec 2026):
//   - Leagues (eng.1, esp.1, ita.1, ger.1, fra.1): the scoreboard's leagues[0].calendar is a list of
//     timestamps, one per match day ('2026-12-29T08:00Z'). The date part is the match day; the time is
//     only midnight on the US west coast (07:00Z in summer, 08:00Z in winter). These days are exact.
//   - Cups and Europe (eng.fa, eng.league_cup, uefa.champions, uefa.europa): the scoreboard's calendar is
//     one object whose entries are ROUNDS, each a window of weeks or months ('League Phase', 27 Aug to
//     15 Feb). The entry's `detail` ('Jan 8-11') is the first and last match day of the round once its
//     matches are scheduled, and just repeats the window while they are not. So from a scoreboard alone
//     the days are GUESSES: every day from a round's first to its last match day, most of which have no
//     match when the round is long ('Sep 8-Jan 27'). The one day the scoreboard itself lists matches for
//     is known to be real and is always kept ahead of the guesses when the list is cut to size.
//   - The calendar/ondays body has eventDate.dates, the same exact list of match days the leagues get,
//     for every competition (it holds only matches already scheduled, so later rounds appear in time).
//     Pass that instead of the scoreboard and cups get exact days too.

// Text or a number as text; anything else (an object where a name should be) is nothing, not '[object Object]'.
const str = (v) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '');
const list = (v) => (Array.isArray(v) ? v : []);
const isObj = (v) => v != null && typeof v === 'object' && !Array.isArray(v);
const num = (v) => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

// ---------------------------------------------------------------------------------------------------
// Table

// The feed's colours are sometimes mistyped with two hashes ('##B5E7CE', seen in eng.1 and esp.1).
function colour(raw) {
  const m = /^#*([0-9a-f]{6})$/i.exec(str(raw).trim());
  return m ? `#${m[1].toLowerCase()}` : '';
}

function crest(team) {
  const logos = list(team.logos).filter((l) => isObj(l) && typeof l.href === 'string' && l.href.startsWith('https://'));
  const best = logos.find((l) => list(l.rel).includes('default')) ?? logos[0];
  return best ? best.href : typeof team.logo === 'string' && team.logo.startsWith('https://') ? team.logo : '';
}

function row(entry, index) {
  if (!isObj(entry) || !isObj(entry.team)) return null;
  const stats = new Map();
  for (const s of list(entry.stats)) {
    if (!isObj(s) || !s.name) continue;
    const n = num(s.value) ?? num(s.displayValue);
    if (n != null) stats.set(String(s.name), n);
  }
  const count = (name) => stats.get(name) ?? 0;
  const t = entry.team;
  const fullName = str(t.displayName || t.name || t.shortDisplayName || t.location).trim();
  const goalsFor = count('pointsFor'), goalsAgainst = count('pointsAgainst');
  const diff = stats.get('pointDifferential') ?? goalsFor - goalsAgainst;
  const rank = stats.get('rank') ?? num(entry.note?.rank);
  const text = isObj(entry.note) ? str(entry.note.description).trim() : '';
  return {
    rank: rank != null && rank > 0 ? rank : index + 1,
    team: { id: str(t.id), name: str(t.shortDisplayName || fullName).trim(), fullName, logo: crest(t) },
    played: count('gamesPlayed'), won: count('wins'), drawn: count('ties'), lost: count('losses'),
    goalsFor, goalsAgainst, points: count('points'),
    goalDiff: diff > 0 ? `+${diff}` : String(diff),
    note: text ? { text, color: colour(entry.note.color) } : null,
  };
}

// Every part of the answer that holds a table. Today each competition has one, directly under
// children[]; a competition with groups has one child per group, and the walk also takes them nested.
function tables(node, out, depth) {
  if (!isObj(node) || depth > 4) return;
  if (Array.isArray(node.standings?.entries)) {
    const rows = node.standings.entries.map(row).filter(Boolean)
      .map((r, i) => [r, i]).sort((a, b) => a[0].rank - b[0].rank || a[1] - b[1]).map(([r]) => r);
    if (rows.length) out.push({ name: str(node.name || node.standings.name || node.abbreviation).trim(), rows });
  }
  for (const child of list(node.children)) tables(child, out, depth + 1);
}

function seasonOf(json) {
  const first = (node, depth) => {
    if (!isObj(node) || depth > 4) return null;
    const own = num(node.season?.year) ?? num(node.standings?.season);
    if (own != null) return own;
    for (const child of list(node.children)) {
      const y = first(child, depth + 1);
      if (y != null) return y;
    }
    return null;
  };
  const y = first(json, 0);
  return y != null && Number.isInteger(y) && y > 1800 && y < 3000 ? y : null;
}

export function parseTable(json) {
  const out = { season: null, groups: [] };
  if (!isObj(json)) return out;
  try { out.season = seasonOf(json); } catch { out.season = null; }
  try { tables(json, out.groups, 0); } catch { out.groups = []; }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Player rankings

// The feed has goals twice, as 'goals' and as 'goalsLeaders' (and the same for assists). In all eight
// competitions that have rankings (27 Dec 2026) the two lists hold the same players with the same
// values in the same order; they differ only in the text: 'goals' says '16', 'goalsLeaders' says
// 'Matches: 17, Goals: 16'. The plain one is what is shown here, so 'goals' and 'assists' are read, and
// the ...Leaders list only stands in if the plain one is ever missing. The text is built from the
// value either way.
const CATEGORIES = [
  ['goals', 'Goals', 'goalsLeaders'],
  ['assists', 'Assists', 'assistsLeaders'],
  ['shotsOnTarget', 'Shots on target'],
  ['saves', 'Saves'],
  ['yellowCards', 'Yellow cards'],
  ['redCards', 'Red cards'],
];

const refId = (ref, kind) => {
  const m = new RegExp(`/${kind}/(\\d+)(?:[/?#]|$)`).exec(str(isObj(ref) ? ref.$ref : ref));
  return m ? m[1] : '';
};

function leaderRows(category) {
  const rows = [];
  for (const l of list(category?.leaders)) {
    if (!isObj(l)) continue;
    const value = num(l.value);
    const athleteId = refId(l.athlete, 'athletes') || str(isObj(l.athlete) ? l.athlete.id : '');
    // The lower end of a short list is padded with players on 0 (five of the ten red-card rows in eng.fa).
    if (value == null || value <= 0 || !athleteId) continue;
    const teamId = refId(l.team, 'teams') || str(isObj(l.team) ? l.team.id : '');
    rows.push({ athleteId, teamId, value, text: String(Number(value.toFixed(2))) });
  }
  return rows;
}

export function parseLeaders(json) {
  try {
    if (!isObj(json)) return [];
    const byName = new Map();
    for (const c of list(json.categories)) if (isObj(c) && c.name && !byName.has(String(c.name))) byName.set(String(c.name), c);
    const out = [];
    for (const [key, label, spare] of CATEGORIES) {
      let rows = leaderRows(byName.get(key));
      if (!rows.length && spare) rows = leaderRows(byName.get(spare));
      if (rows.length) out.push({ key, label, rows });
    }
    return out;
  } catch { return []; }
}

// ---------------------------------------------------------------------------------------------------
// Player

export function parseAthlete(json) {
  try {
    if (!isObj(json)) return null;
    const id = str(json.id).trim() || refId(json.$ref, 'athletes');
    const name = str(json.displayName || json.fullName).trim()
      || [json.firstName, json.lastName].map((s) => str(s).trim()).filter(Boolean).join(' ');
    if (!id || !name) return null;
    // Same rule as match.js: the feed's lastName is the legal surname, which is not always what the
    // player is known by, so it is used only when the short name agrees with it.
    const given = str(json.shortName).trim();
    const last = str(json.lastName).trim();
    const short = last && (!given || given === last || given.endsWith(` ${last}`))
      ? last : given.replace(/^\p{Lu}\.\s+/u, '') || name;
    return { id, name, short };
  } catch { return null; }
}

// ---------------------------------------------------------------------------------------------------
// Match days

const DAY = 86400000;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ymd = (ms) => new Date(ms).toISOString().slice(0, 10).replaceAll('-', '');

// '2026-12-29T08:00Z' or '20261229' -> '20261229'; anything else -> ''.
function feedDay(v) {
  const m = /^(\d{4})-?(\d{2})-?(\d{2})(?:$|T)/.exec(typeof v === 'string' ? v.trim() : '');
  if (!m) return '';
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return ymd(ms) === `${m[1]}${m[2]}${m[3]}` ? `${m[1]}${m[2]}${m[3]}` : '';
}
const dayMs = (day) => Date.UTC(Number(day.slice(0, 4)), Number(day.slice(4, 6)) - 1, Number(day.slice(6, 8)));

// A round's window as [first day, last day] in ms. Windows run from midnight to 23:59 on the US west
// coast, so they start at 07:00Z or 08:00Z and end at 06:59Z or 07:59Z of the morning AFTER the last day.
function windowOf(entry) {
  const start = feedDay(entry.startDate);
  const endAt = Date.parse(str(entry.endDate));
  if (!start || !Number.isFinite(endAt)) return null;
  const from = dayMs(start);
  const to = dayMs(ymd(new Date(endAt).getUTCMinutes() === 59 ? endAt - DAY / 2 : endAt));
  return to >= from ? [from, to] : null;
}

// 'Jan 8-11', 'Sep 8-Jan 27', 'May 16' -> [first day, last day] in ms, in the year that puts it inside
// the round's window; null when it does not read as dates.
function detailOf(text, [from, to]) {
  const m = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:\s*[-–]\s*(?:([a-z]{3})[a-z]*\.?\s+)?(\d{1,2}))?$/i.exec(str(text).trim());
  if (!m) return null;
  const m1 = MONTHS.indexOf(m[1].toLowerCase());
  const m2 = m[3] ? MONTHS.indexOf(m[3].toLowerCase()) : m1;
  if (m1 < 0 || m2 < 0) return null;
  for (let y = new Date(from).getUTCFullYear(); y <= new Date(to).getUTCFullYear(); y++) {
    const a = Date.UTC(y, m1, Number(m[2]));
    let b = Date.UTC(y, m2, Number(m[4] ?? m[2]));
    if (b < a) b = Date.UTC(y + 1, m2, Number(m[4] ?? m[2]));
    if (a >= from - DAY && b <= to + DAY) return [a, b];
  }
  return null;
}

// Reads every shape of calendar the feed has. exact: days the feed names one by one. known: days the
// answer itself lists matches for. spans: [first, last] of each round, for when there is nothing better.
function calendar(json) {
  const exact = new Set(), known = new Set(), spans = [];
  const day = (v) => { const d = feedDay(v); if (d) exact.add(d); };
  const round = (e) => {
    if (!isObj(e)) return;
    const win = windowOf(e);
    if (win) spans.push(detailOf(e.detail, win) ?? win);
  };
  const item = (c) => {
    if (typeof c === 'string') day(c);
    else if (isObj(c) && Array.isArray(c.entries)) c.entries.forEach(round);
    else round(c);
  };
  list(json.eventDate?.dates).forEach(day); // calendar/ondays
  list(json.sections).forEach(item); // calendar/ondays repeats the rounds here
  for (const league of list(json.leagues).slice(0, 1)) list(league?.calendar).forEach(item); // scoreboard
  for (const e of list(json.events)) { const d = feedDay(e?.date); if (d) known.add(d); }
  return { exact, known, spans };
}

const cap = (n, fallback) => (Number.isInteger(n) && n >= 0 ? n : fallback);

export function matchDays(json, now, options = {}) {
  const out = { past: [], next: [] };
  try {
    if (!isObj(json) || !(now instanceof Date) || Number.isNaN(now.getTime())) return out;
    const before = cap(options?.before, 2);
    const after = cap(options?.after, 4);
    const today = ymd(now.getTime());
    const year = now.getUTCFullYear();
    if (year < 0 || year > 9999) return out; // such a date is not written YYYY-MM-DD, so it cannot be compared with feed days
    const { exact, known, spans } = calendar(json);
    const split = (days) => {
      const sorted = [...days].sort();
      return { past: sorted.filter((d) => d < today).reverse(), next: sorted.filter((d) => d >= today) };
    };
    if (exact.size) {
      const all = split(new Set([...exact, ...known]));
      return { past: all.past.slice(0, before), next: all.next.slice(0, after) };
    }
    // Rounds only. Just the days nearest to today can be returned, so only those are spelled out.
    const guesses = new Set();
    const t = dayMs(today);
    for (const [from, to] of spans) {
      for (let d = Math.max(from, t - 400 * DAY); d <= Math.min(to, t + 400 * DAY); d += DAY) guesses.add(ymd(d));
    }
    const sure = split(known), maybe = split([...guesses].filter((d) => !known.has(d)));
    const pick = (side, n) => [...sure[side].slice(0, n), ...maybe[side].slice(0, Math.max(0, n - sure[side].length))];
    out.past = pick('past', before).sort().reverse();
    out.next = pick('next', after).sort();
    return out;
  } catch { return { past: [], next: [] }; }
}
