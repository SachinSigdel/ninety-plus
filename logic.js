// Pure score logic: no DOM, no network.
export const LEAGUES = [
  { id: 'eng.1', name: 'Premier League', logo: 23 },
  { id: 'uefa.champions', name: 'Champions League', logo: 2 },
  { id: 'esp.1', name: 'La Liga', logo: 15 },
  { id: 'ita.1', name: 'Serie A', logo: 12 },
  { id: 'ger.1', name: 'Bundesliga', logo: 10 },
  { id: 'fra.1', name: 'Ligue 1', logo: 9 },
];

// The six above are always shown. Competitions that followed teams play in (cups, Europe) are added after them,
// read from each team's own schedule, so they follow the team from season to season.
const BASE = LEAGUES.length;
const SLUG = /^[a-z0-9]+(\.[a-z0-9_]+)+$/;
export function teamLeagues(...schedules) {
  const out = new Map();
  for (const s of schedules) for (const e of s?.events ?? []) {
    const id = e?.league?.slug;
    const name = e?.league?.abbreviation || e?.league?.name;
    if (typeof id === 'string' && SLUG.test(id) && typeof name === 'string' && name && !out.has(id))
      out.set(id, { id, name: id === 'club.friendly' ? 'Friendlies' : name.replace(/^English /, '') });
  }
  return [...out.values()];
}
// logos: league id -> logo number learned from the feed. own: only followed teams' matches are listed
// (friendlies are one worldwide list with hundreds of matches).
export function setExtraLeagues(list, logos = {}) {
  LEAGUES.length = BASE;
  for (const l of list ?? []) {
    if (!l || !SLUG.test(l.id) || LEAGUES.some((x) => x.id === l.id)) continue;
    LEAGUES.push({ id: l.id, name: String(l.name || l.id), logo: logos[l.id] ?? null, extra: true, own: l.id === 'club.friendly' });
  }
  return LEAGUES;
}
export const logoId = (href) => {
  const n = typeof href === 'string' ? /^https:\/\/a\.espncdn\.com\/i\/leaguelogos\/soccer\/500\/(\d+)\.png$/.exec(href) : null;
  return n ? Number(n[1]) : null;
};
// Matches worth listing: in a competition on the list, and for an 'own' competition only a followed team's.
export function visible(matches, favourites) {
  return matches.filter((m) => {
    const l = LEAGUES.find((x) => x.id === m.league);
    return Boolean(l) && (!l.own || favourites.has(m.home.id) || favourites.has(m.away.id));
  });
}

// Crests and league logos come from the feed's own image host, which can resize them.
// px is the size wanted in device pixels; dark asks for the version drawn for dark backgrounds (not every club has one).
const IMAGES = 'https://a.espncdn.com';
const sized = (path, px, dark) => `${IMAGES}/combiner/i?img=${dark ? path.replace('/500/', '/500-dark/') : path}&h=${px}&w=${px}`;
export function crestUrl(logo, px, dark = false) {
  const path = typeof logo === 'string' && logo.startsWith(`${IMAGES}/i/teamlogos/`) && /\/500\/[\w-]+\.png$/.test(logo) ? logo.slice(IMAGES.length) : '';
  return path ? sized(path, px, dark) : '';
}
export const leagueLogoUrl = (league, px, dark = false) => (league?.logo ? sized(`/i/leaguelogos/soccer/500/${league.logo}.png`, px, dark) : '');
// Kit pictures are listed in kits.json by team id; the host serves a 250 px version at /small.
export const kitUrl = (kits, teamId) => {
  const url = kits?.[teamId];
  return typeof url === 'string' && url.startsWith('https://r2.thesportsdb.com/images/') ? `${url}/small` : '';
};

const MIN = 60000;
const pad = (n) => String(n).padStart(2, '0');

export const dayKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export function dayFromOffset(offset, now = new Date()) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
}

// Whole calendar days from b to a: -1 when a is the day before b.
export const dayDiff = (a, b) =>
  Math.round((Date.UTC(a.getFullYear(), a.getMonth(), a.getDate()) - Date.UTC(b.getFullYear(), b.getMonth(), b.getDate())) / 86400000);

// The feed files matches by UTC date, so one local day can span two feed days.
export function feedDates(day) {
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate());
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime() - 1;
  const fmt = (d) => d.toISOString().slice(0, 10).replaceAll('-', '');
  return [...new Set([fmt(start), fmt(new Date(end))])];
}

const OFF = {
  STATUS_POSTPONED: 'Postponed', STATUS_CANCELED: 'Cancelled',
  STATUS_ABANDONED: 'Abandoned', STATUS_SUSPENDED: 'Suspended', STATUS_DELAYED: 'Delayed',
};

function team(c) {
  const t = c.team ?? {};
  const hex = /^[0-9a-f]{6}$/i;
  return {
    id: String(t.id ?? c.id),
    name: t.shortDisplayName || t.displayName || 'TBC',
    fullName: t.displayName || t.shortDisplayName || 'TBC',
    color: hex.test(t.color) ? `#${t.color}` : '#8a8fa3',
    logo: typeof t.logo === 'string' ? t.logo : '',
    score: Number(c.score ?? 0),
    pens: c.shootoutScore == null ? null : Number(c.shootoutScore),
  };
}

function matchEvent(d) {
  let kind = null;
  if (d.redCard) kind = 'red';
  else if (d.yellowCard) kind = 'yellow';
  else if (d.scoringPlay) kind = 'goal';
  if (!kind || d.shootout) return null;
  return {
    kind,
    teamId: String(d.team?.id ?? ''),
    minute: d.clock?.displayValue ?? '',
    player: d.athletesInvolved?.[0]?.displayName ?? '',
    note: d.ownGoal ? 'own goal' : d.penaltyKick ? 'penalty' : '',
  };
}

export function parseMatch(e, leagueId) {
  const c = e.competitions?.[0];
  const home = c?.competitors?.find((t) => t.homeAway === 'home');
  const away = c?.competitors?.find((t) => t.homeAway === 'away');
  if (!home || !away) return null;
  const type = e.status?.type ?? {};
  const off = OFF[type.name] ?? null;
  return {
    id: String(e.id), league: leagueId, kickoff: e.date,
    state: off ? 'off' : type.state === 'in' ? 'live' : type.state === 'post' ? 'done' : 'soon',
    off, statusName: type.name ?? '', short: type.shortDetail ?? '',
    clock: e.status?.displayClock ?? '',
    home: team(home), away: team(away),
    venue: c.venue?.fullName ?? '',
    events: (c.details ?? []).map(matchEvent).filter(Boolean),
  };
}

export function parseFeed(json, leagueId) {
  if (!Array.isArray(json?.events)) throw new Error('Unexpected score data');
  return json.events.map((e) => parseMatch(e, leagueId)).filter(Boolean);
}

export const kickoffTime = (m) =>
  new Date(m.kickoff).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

export function statusLabel(m) {
  if (m.state === 'off') return m.off;
  if (m.state === 'soon') return kickoffTime(m);
  if (m.state === 'live') {
    if (m.statusName === 'STATUS_HALFTIME') return 'HT';
    if (m.statusName === 'STATUS_SHOOTOUT') return 'Pens';
    return m.clock || 'Live';
  }
  if (m.home.pens != null || /pen/i.test(m.short)) return 'Pens';
  return /aet/i.test(m.short) ? 'AET' : 'FT';
}

// Has a score worth showing. A suspended or abandoned match counts once something happened in it.
export const started = (m) => m.state === 'live' || m.state === 'done'
  || (m.state === 'off' && (m.home.score + m.away.score > 0 || m.events.length > 0));

// One line for a screen reader: 'Coventry 1, Chelsea 3, full time'.
const SAY = { FT: 'full time', HT: 'half time', AET: 'after extra time', Pens: 'penalties' };
export function spoken(m) {
  const label = statusLabel(m);
  const side = (t) => {
    const reds = m.events.filter((e) => e.kind === 'red' && e.teamId === t.id).length;
    return [t.name, started(m) ? ` ${t.score}` : '', started(m) && t.pens != null ? ` (${t.pens} on penalties)` : '',
      reds ? `, ${reds} red card${reds > 1 ? 's' : ''}` : ''].join('');
  };
  return `${side(m.home)}, ${side(m.away)}, ${m.state === 'soon' ? `kick-off ${label}` : SAY[label] ?? label}`;
}

export const onDay = (matches, day) =>
  matches.filter((m) => dayKey(new Date(m.kickoff)) === dayKey(day));

const RANK = { live: 0, soon: 1, done: 2, off: 3 };
const order = (a, b) =>
  RANK[a.state] - RANK[b.state] || a.kickoff.localeCompare(b.kickoff) || a.home.name.localeCompare(b.home.name);

// Followed competitions come straight after the followed teams, then competitions with a match in play.
export function buildSections(matches, favourites, followed = new Set()) {
  const isFav = (m) => favourites.has(m.home.id) || favourites.has(m.away.id);
  const sections = [{ id: 'mine', name: 'My teams', matches: matches.filter(isFav).sort(order) }];
  const leagues = LEAGUES.map((l) => ({
    ...l, matches: matches.filter((m) => m.league === l.id && !isFav(m)).sort(order),
  }));
  const live = (s) => (s.matches.some((m) => m.state === 'live') ? 0 : 1);
  const pinned = (s) => (followed.has(s.id) ? 0 : 1);
  return [...sections, ...leagues.sort((a, b) => pinned(a) - pinned(b) || live(a) - live(b))].filter((s) => s.matches.length);
}

// Live, or due to have started: worth asking the feed about right now.
// A delayed or suspended match can start again at any moment, so it is watched like one that is due.
export function isActive(m, now = Date.now()) {
  const k = Date.parse(m.kickoff);
  if (m.state === 'live') return true;
  const due = m.state === 'soon' || m.statusName === 'STATUS_DELAYED' || m.statusName === 'STATUS_SUSPENDED';
  return due && now >= k - 2 * MIN && now <= k + 180 * MIN;
}

// Fast while a match is live or due. Otherwise every five minutes, but never sleeping past the next kick-off.
export function pollDelay(matches, now = Date.now()) {
  if (matches.some((m) => isActive(m, now))) return 15000;
  const waits = matches.filter((m) => m.state === 'soon').map((m) => Date.parse(m.kickoff) - 2 * MIN - now).filter((w) => w > 0);
  return Math.max(1000, Math.min(5 * MIN, ...waits));
}

// How long to wait before fetching an open match's lineups and stats again; null when they are not about to change.
// Before kick-off only the lineups can change, so that stops once both are known.
export function detailDelay(m, lineupsKnown = false, now = Date.now()) {
  if (m.state === 'off') return null;
  if (isActive(m, now)) return 30000;
  const k = Date.parse(m.kickoff);
  return m.state === 'soon' && !lineupsKnown && now >= k - 90 * MIN && now < k ? 60000 : null;
}

// The match to feature at the top of the day: one in play (a followed team's first), otherwise a followed
// team's next match, otherwise its latest result. Null on a day with nothing live and no followed team.
export function pickHero(matches, favourites) {
  const fav = (m) => favourites.has(m.home.id) || favourites.has(m.away.id);
  // Equal kick-offs are settled by league order and then name, so the choice does not depend on which feed answered first.
  const league = (m) => LEAGUES.findIndex((l) => l.id === m.league);
  const byKickoff = (a, b) => a.kickoff.localeCompare(b.kickoff) || league(a) - league(b) || a.home.name.localeCompare(b.home.name);
  const favFirst = (a, b) => Number(fav(b)) - Number(fav(a)) || byKickoff(a, b);
  // A followed team's match is pinned to the top whatever else is on: in play first, then the next to
  // start, then the latest one finished. Only with no followed team playing does another live match lead.
  const mine = matches.filter(fav);
  const mineLive = mine.filter((m) => m.state === 'live').sort(byKickoff);
  if (mineLive.length) return mineLive[0];
  const soon = mine.filter((m) => m.state === 'soon').sort(byKickoff);
  if (soon.length) return soon[0];
  const done = mine.filter((m) => m.state === 'done').sort(byKickoff);
  if (mine.length) return done[done.length - 1] ?? mine[0];
  return matches.filter((m) => m.state === 'live').sort(favFirst)[0] ?? null;
}

// The label in the corner of the scoreboard card. stale is the warning for a score that has stopped updating
// ('last updated 19:58'); it is shown whatever the state, as a match still listed as to come may in fact be in play.
export function pillLabel(m, stale = '') {
  const label = m.state === 'soon' ? 'Kick-off' : statusLabel(m);
  return stale ? `${label} · ${stale}` : label;
}

// How far through a live match is, 0 to 1, from the feed's clock text ("67'", "90'+4'"). Null when not live or unknown.
// Full only in a shootout: stoppage time stops just short, and the wait for extra time shows 90 of 120 minutes.
export function progress(m) {
  if (m.state !== 'live') return null;
  if (m.statusName === 'STATUS_HALFTIME') return 0.5;
  if (m.statusName === 'STATUS_SHOOTOUT') return 1;
  if (m.statusName === 'STATUS_END_OF_REGULATION') return 0.75;
  const minute = parseInt(m.clock, 10);
  if (!Number.isFinite(minute) || minute < 0) return null;
  const length = minute > 90 || /EXTRA|OVERTIME/.test(m.statusName) ? 120 : 90;
  return Math.min(0.97, minute / length);
}
