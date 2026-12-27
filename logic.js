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
export function isActive(m, now = Date.now()) {
  const k = Date.parse(m.kickoff);
  if (m.state === 'live') return true;
  return m.state === 'soon' && now >= k - 2 * MIN && now <= k + 180 * MIN;
}

export function pollDelay(matches, now = Date.now()) {
  return matches.some((m) => isActive(m, now)) ? 15000 : 5 * MIN;
}
