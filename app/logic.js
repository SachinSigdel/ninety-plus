// Pure score logic: no DOM, no network.
export const LEAGUES = [
  { id: 'eng.1', name: 'Premier League' },
  { id: 'uefa.champions', name: 'Champions League' },
  { id: 'esp.1', name: 'La Liga' },
  { id: 'ita.1', name: 'Serie A' },
  { id: 'ger.1', name: 'Bundesliga' },
  { id: 'fra.1', name: 'Ligue 1' },
];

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

export function buildSections(matches, favourites) {
  const isFav = (m) => favourites.has(m.home.id) || favourites.has(m.away.id);
  const sections = [{ id: 'mine', name: 'My teams', matches: matches.filter(isFav).sort(order) }];
  const leagues = LEAGUES.map((l) => ({
    ...l, matches: matches.filter((m) => m.league === l.id && !isFav(m)).sort(order),
  }));
  const live = (s) => (s.matches.some((m) => m.state === 'live') ? 0 : 1);
  return [...sections, ...leagues.sort((a, b) => live(a) - live(b))].filter((s) => s.matches.length);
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
