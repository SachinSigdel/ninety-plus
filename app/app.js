import * as L from './logic.js';
import { parseSummary, parseEvents } from './match.js';
import { createPhotos } from './photos.js';
import { pitchDots, inkOn, statBars, playerNotes } from './pitch.js';
import { setupLeague } from './leagueview.js';

const FEED = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const $ = (id) => document.getElementById(id);
// day is the date on screen. It is fixed when chosen, so a match still in play at midnight stays where it is.
const state = { day: L.dayFromOffset(0), parts: {}, updated: null, failed: [], loading: false, openId: null, open: null, tab: 'timeline' };
let timer, run = 0, todayKey = L.dayKey(new Date());
let seen = new Set(); // feeds that have answered since this day was shown

// Storage can be full or unavailable; the app still works without it.
const store = {
  get(k, fallback) { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};
// Until the user follows or unfollows anyone, Manchester United (their team) is followed.
const favourites = new Set(store.get('favourites', null) ?? ['360']);
// Inside the iOS app, the followed teams are passed on so its home-screen widget can show their fixtures.
// In a browser there is nobody listening and this does nothing.
// Followed competitions: listed first on every day and in the Competitions list.
const followed = new Set(store.get('leagues', []));
const tellApp = () => { try { window.webkit?.messageHandlers?.bhakundo?.postMessage({ favourites: [...favourites] }); } catch {} };
tellApp();

const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null));
  return n;
};
const matches = () => L.visible(L.onDay(Object.values(state.parts).flat(), state.day), favourites);

// ---------- loading ----------
async function getPart(league, date) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(`${FEED}/${league}/scoreboard?dates=${date}`, { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const json = await r.json();
    // A competition added from a team's schedule has no logo yet; the scores feed names it.
    const known = L.LEAGUES.find((l) => l.id === league);
    const logo = L.logoId(json?.leagues?.[0]?.logos?.[0]?.href);
    if (known && !known.logo && logo) { known.logo = logo; logos[league] = logo; store.set('logos', logos); listShows = null; }
    return L.parseFeed(json, league);
  } finally { clearTimeout(t); }
}

// ---------- followed teams' competitions ----------
const DAY = 86400000;
const logos = store.get('logos', {}); // league id -> logo number
let extra = store.get('extra', {}); // team id -> { at, leagues } from that team's schedule
const leagueIds = () => L.LEAGUES.map((l) => l.id).join();
// Rebuilds the list of competitions from what is known; true when it changed.
function applyLeagues() {
  const before = leagueIds();
  L.setExtraLeagues([...favourites].flatMap((id) => extra[id]?.leagues ?? []), logos);
  return leagueIds() !== before;
}
async function getJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}
// Looks up each followed team's competitions once a day (its fixtures and its results), then reloads if the list changed.
let syncing = false, again = false;
async function syncLeagues() {
  if (applyLeagues()) reload();
  if (syncing) { again = true; return; } // a team followed meanwhile is looked up when this pass ends
  syncing = true;
  do {
    again = false;
    for (const id of [...favourites]) {
      if (extra[id] && Date.now() - extra[id].at < DAY) continue;
      try {
        const base = `${FEED}/all/teams/${encodeURIComponent(id)}/schedule`;
        const found = L.teamLeagues(...await Promise.all([getJson(`${base}?fixture=true`), getJson(base)]));
        extra[id] = { at: Date.now(), leagues: found };
      } catch { /* keep what was known; tried again when the app comes back to the front or online */ }
    }
  } while (again);
  extra = Object.fromEntries(Object.entries(extra).filter(([id]) => favourites.has(id)));
  store.set('extra', extra);
  syncing = false;
  if (applyLeagues()) reload();
}
// The competition list changed: show it, and load what is missing without throwing away a load that is running.
let listChanged = false;
function reload() {
  if (state.loading) { listChanged = true; render(); } else refresh({ full: false });
}

function saveDay(key) {
  const days = store.get('days', {});
  days[key] = { parts: state.parts, updated: state.updated };
  const keep = Object.keys(days).sort((a, b) => days[b].updated - days[a].updated).slice(0, 7);
  store.set('days', Object.fromEntries(keep.map((k) => [k, days[k]])));
}

async function refresh({ full = true } = {}) {
  clearTimeout(timer);
  const id = ++run;
  const key = L.dayKey(state.day);
  if (full) listChanged = false;
  let jobs = L.LEAGUES.flatMap((l) => L.feedDates(state.day).map((d) => ({ league: l, date: d, key: `${l.id}:${d}` })));
  // Between full loads, only ask about leagues with a match in play, or that failed or never loaded.
  if (!full) jobs = jobs.filter((j) => !state.parts[j.key] || state.failed.includes(j.key) || state.parts[j.key].some((m) => L.isActive(m)));
  state.loading = true;
  render();
  // Each league is shown as soon as it answers, so one slow feed does not hold back the rest.
  const results = await Promise.allSettled(jobs.map((j) => getPart(j.league.id, j.date).then((part) => {
    if (id !== run) return;
    state.parts[j.key] = L.visible(part, favourites); // of the worldwide friendlies only followed teams' are kept
    state.failed = state.failed.filter((k) => k !== j.key);
    seen.add(j.key);
    render();
  })));
  if (id !== run) return; // a newer load or another day took over
  const failed = jobs.filter((j, i) => results[i].status === 'rejected').map((j) => j.key);
  state.loading = false;
  state.failed = failed;
  if (jobs.length && !failed.length) state.updated = Date.now();
  if (failed.length < jobs.length) saveDay(key);
  if (listChanged) { listChanged = false; refresh({ full: false }); return; }
  render();
  schedule();
}

let lastFull = 0;
function schedule() {
  clearTimeout(timer);
  if (document.hidden) return;
  const delay = state.failed.length ? 15000 : L.pollDelay(matches());
  timer = setTimeout(() => {
    if (newDay()) return;
    const full = Date.now() - lastFull > 290000;
    if (full) lastFull = Date.now();
    refresh({ full });
  }, delay);
}

function show(day) {
  state.day = day;
  const saved = store.get('days', {})[L.dayKey(day)];
  state.parts = saved?.parts ?? {};
  state.updated = saved?.updated ?? null;
  state.failed = [];
  seen = new Set();
  lastFull = Date.now();
  window.scrollTo(0, 0);
  refresh();
}

// After midnight, move on to the new Today. Not while the old one has a match on screen or in play:
// that day stays up (now named Yesterday) until the match is over. True when the day was changed.
function newDay() {
  const now = L.dayKey(new Date());
  if (now === todayKey) return false;
  const wasToday = L.dayKey(state.day) === todayKey;
  if (wasToday && (state.openId || matches().some((m) => L.isActive(m)))) return false;
  todayKey = now;
  if (wasToday) show(L.dayFromOffset(0));
  return wasToday;
}

// ---------- drawing ----------
const named = (day) => {
  const offset = L.dayDiff(day, new Date());
  if (offset === 0) return 'Today';
  if (offset === -1) return 'Yesterday';
  if (offset === 1) return 'Tomorrow';
  return day.toLocaleDateString([], { weekday: 'long' });
};
const put = (id, text) => { const n = $(id); if (n.textContent !== text) n.textContent = text; };

function lost(m, side) {
  if (m.state !== 'done') return false;
  const other = side === 'home' ? 'away' : 'home';
  const a = m[side], b = m[other];
  return a.score < b.score || (a.score === b.score && a.pens != null && a.pens < b.pens);
}

function scoreEl(m, side) {
  const t = m[side];
  if (!L.started(m)) return el('div', { className: 'score lost', textContent: '–' });
  return el('div', { className: `score${lost(m, side) ? ' lost' : ''}` },
    t.pens != null ? el('small', { textContent: `(${t.pens}) ` }) : null, String(t.score));
}

// ---------- pictures: club crests, league logos, kits ----------
const darkMode = matchMedia('(prefers-color-scheme: dark)');
const px = (size) => size * 3; // sharp on a 3x phone screen
const broken = new Set(); // links that failed, so a redraw does not ask for them again
// A failure with no connection says nothing about the link. One with a connection is remembered, but only the
// missing dark versions for good: the rest are tried again when the app comes back to the front or online.
const retryPictures = (all) => {
  const before = broken.size;
  for (const u of [...broken]) if (all || !u.includes('/500-dark/')) broken.delete(u);
  if (all || broken.size !== before) redraw();
};
// An image that tries each link in turn and, when none loads, is replaced by fallback().
function picture(urls, cls, fallback) {
  const list = urls.filter((u) => u && !broken.has(u));
  if (!list.length) return fallback();
  const img = el('img', { className: cls, alt: '' });
  let i = 0;
  img.onerror = () => {
    if (navigator.onLine) broken.add(list[i]);
    i += 1;
    if (i < list.length) img.src = list[i]; else img.replaceWith(fallback());
  };
  img.src = list[0];
  return img;
}
// The club's crest; without one (offline, or the feed has none) its kit colour as before.
const crest = (team, size, big = false) => picture(
  [darkMode.matches && L.crestUrl(team.logo, px(size), true), L.crestUrl(team.logo, px(size))],
  big ? 'crest big' : 'crest', () => kit(team, big ? 'kit big' : 'kit'));
const leagueLogo = (league, size = 20) => picture(
  [darkMode.matches && L.leagueLogoUrl(league, px(size), true), L.leagueLogoUrl(league, px(size))], size > 20 ? 'league big' : 'league', () => document.createTextNode(''));
let kits = {};
const jersey = (team) => picture([L.kitUrl(kits, team.id)], 'jersey', () => document.createTextNode(''));

const redCards = (m, s) => m.events.filter((e) => e.kind === 'red' && e.teamId === m[s].id).length;
const kit = (team, cls = 'kit') => { const k = el('i', { className: cls }); k.style.setProperty('--kit', team.color); return k; };

// The scoreboard card: the featured match on the day screen, and the top of the match screen.
// Built from inline elements only, so it can sit inside a button.
function board(m, { full = false, stale = '', live = m.state === 'live', stars = null } = {}) {
  const club = (s) => {
    const reds = redCards(m, s);
    return el('span', { className: `club${lost(m, s) ? ' lost' : ''}` }, crest(m[s], 56, true),
      el('b', { textContent: full ? m[s].fullName : m[s].name }),
      reds ? el('i', { className: 'reds', textContent: reds, ariaLabel: `${reds} red card${reds > 1 ? 's' : ''}` }) : null,
      stars ? stars(s) : null);
  };
  const num = (s) => el('span', { className: `goals${lost(m, s) ? ' lost' : ''}`, textContent: m[s].score });
  const pens = m.home.pens != null && m.away.pens != null ? `${m.home.pens}–${m.away.pens} on penalties` : '';
  const result = L.started(m)
    ? el('span', { className: 'result' }, num('home'), el('span', { className: 'dash', textContent: '–' }), num('away'), pens ? el('small', { textContent: pens }) : null)
    : el('span', { className: 'result' }, el('span', { className: 'kick', textContent: m.state === 'soon' ? L.kickoffTime(m) : '–' }));
  const done = L.progress(m);
  const bar = done === null ? null : el('span', { className: 'progress' }, el('i'));
  if (bar) bar.firstChild.style.width = `${Math.round(done * 100)}%`;
  const league = L.LEAGUES.find((l) => l.id === m.league) ?? { name: '' }; // an open match can outlive its competition being unfollowed
  const b = el('span', { className: `board${live ? ' is-live' : ''}` },
    el('span', { className: 'board-top' }, el('span', { className: 'in' }, leagueLogo(league), league.name), el('span', { className: 'pill', textContent: L.pillLabel(m, stale) })),
    el('span', { className: 'board-main' }, club('home'), result, club('away')), bar,
    full ? el('span', { className: 'meta', textContent: [`${m.state === 'off' && !L.started(m) ? 'Was due' : 'Kick-off'} ${L.kickoffTime(m)}`, m.venue].filter(Boolean).join(' · ') }) : null);
  // Faint enough that the dim text over it stays readable whatever the kit colour.
  b.style.setProperty('--home', `${m.home.color}1f`);
  b.style.setProperty('--away', `${m.away.color}1f`);
  return b;
}

function heroCard(m) {
  // The card sits under no league heading, so its spoken name says the competition too.
  const b = el('button', { className: 'hero', ariaLabel: `${L.LEAGUES.find((l) => l.id === m.league)?.name ?? ''}, ${L.spoken(m)}`, onclick: () => openSheet(m.id) }, board(m));
  b.dataset.id = m.id;
  return b;
}

// keep: the match is not part of the day on screen (it was opened from a competition), so the row hands it over.
function row(m, keep = false) {
  const side = (s) => {
    const reds = redCards(m, s);
    return el('div', { className: `side${lost(m, s) ? ' lost' : ''}` }, crest(m[s], 24), el('span', { textContent: m[s].name }),
      reds ? el('i', { className: 'reds', textContent: reds, ariaLabel: `${reds} red card${reds > 1 ? 's' : ''}` }) : null);
  };
  const b = el('button', { className: `match is-${m.state}`, ariaLabel: L.spoken(m), onclick: () => openSheet(m.id, keep ? m : null) },
    el('div', { className: 'when', textContent: L.statusLabel(m) }),
    el('div', { style: 'min-width:0' }, side('home'), side('away')),
    el('div', {}, scoreEl(m, 'home'), scoreEl(m, 'away')));
  b.dataset.id = m.id;
  return b;
}

const clock = (at) => at && new Date(at).toLocaleString([], {
  ...(L.dayKey(new Date(at)) === L.dayKey(new Date()) ? {} : { day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit' });
const updatedAt = () => clock(state.updated);

function notice() {
  const n = $('notice');
  const at = updatedAt();
  let text = '', warn = false;
  if (state.failed.length) {
    warn = true;
    const leagues = [...new Set(state.failed.map((k) => L.LEAGUES.find((l) => k.startsWith(`${l.id}:`))?.name).filter(Boolean))];
    const what = leagues.length === L.LEAGUES.length ? 'scores' : leagues.join(', ');
    text = `Couldn’t update ${what}. ${at ? `Last updated ${at}.` : 'Trying again.'}`;
  } else if (state.loading && !state.updated) text = 'Loading scores';
  if (n.textContent !== text) n.textContent = text;
  n.classList.toggle('warn', warn);
}

// The date bar: a month back and three months ahead, scrolled sideways, with the chosen day kept in the middle.
// It is built once (and again when the date changes or a day outside it is chosen); choosing a day only moves the marker.
let stripBuilt, stripDay;
function strip() {
  const today = new Date();
  const box = $('strip');
  const diff = L.dayDiff(state.day, today);
  const from = Math.min(-30, diff - 7), to = Math.max(90, diff + 7);
  const built = `${L.dayKey(today)} ${from} ${to}`;
  const fresh = built !== stripBuilt;
  if (fresh) {
    stripBuilt = built;
    const focused = box.contains(document.activeElement);
    box.replaceChildren(...Array.from({ length: to - from + 1 }, (_, i) => {
      const d = L.dayFromOffset(from + i, today);
      // The first of a month carries the month's name, so the bar says where you are after a long scroll.
      const first = d.getDate() === 1;
      const b = el('button', { className: `${from + i === 0 ? 'is-today' : ''}${first ? ' is-first' : ''}`, ariaLabel: `${named(d)}, ${d.toLocaleDateString([], { day: 'numeric', month: 'long' })}`, onclick: () => show(d) },
        el('small', { textContent: from + i === 0 ? 'Today' : d.toLocaleDateString([], first ? { month: 'short' } : { weekday: 'short' }) }), el('b', { textContent: d.getDate() }));
      b.dataset.day = L.dayKey(d);
      return b;
    }));
    if (focused) box.querySelector(`[data-day="${L.dayKey(state.day)}"]`)?.focus({ preventScroll: true });
  }
  const key = L.dayKey(state.day);
  if (fresh || key !== stripDay) {
    stripDay = key;
    box.querySelector('[aria-current]')?.removeAttribute('aria-current');
    const now = box.querySelector(`[data-day="${key}"]`);
    if (now) {
      now.setAttribute('aria-current', 'date');
      box.scrollTo({ left: now.offsetLeft - (box.clientWidth - now.offsetWidth) / 2, behavior: fresh ? 'auto' : 'smooth' });
    }
  }
  $('today').hidden = diff === 0;
}

let listShows; // what the list was last built from: an update that changes nothing leaves the rows alone
function render() {
  // The heading: the weekday over the date, written '2nd Jan, 2027'. The date bar says which day is today.
  put('dayname', state.day.toLocaleDateString([], { weekday: 'long' }));
  const dd = state.day.getDate(), nth = dd % 10 === 1 && dd !== 11 ? 'st' : dd % 10 === 2 && dd !== 12 ? 'nd' : dd % 10 === 3 && dd !== 13 ? 'rd' : 'th';
  put('daydate', `${dd}${nth} ${state.day.toLocaleDateString('en', { month: 'short' })}, ${state.day.getFullYear()}`);
  strip();
  notice();

  const hero = L.pickHero(matches(), favourites);
  const sections = L.buildSections(matches().filter((m) => m !== hero), favourites, followed);
  // Blank only for a first load with nothing to show yet; later loads keep the message that is there.
  const view = sections.length || hero ? 'rows' : state.loading && !state.updated && !state.failed.length ? 'blank' : state.failed.length ? 'error' : 'none';
  const shows = JSON.stringify([view, hero, sections, L.LEAGUES]);
  // Every competition, playing today or not, with its fixtures, table and player stats one tap away.
  const competitions = () => el('section', { className: 'competitions' }, el('h2', {}, el('span', { textContent: 'Competitions' })),
    el('div', { className: 'group' }, ...L.LEAGUES.filter((l) => !l.own).sort((a, b) => Number(followed.has(b.id)) - Number(followed.has(a.id))).map((l) => {
      const on = followed.has(l.id);
      const b = el('button', { className: 'comp', onclick: () => league.open(l.id) }, leagueLogo(l, 28),
        el('span', {}, l.name, on ? el('b', { className: 'pin', textContent: '★', ariaLabel: ', following' }) : null), el('i', { ariaHidden: 'true', textContent: '›' }));
      b.dataset.id = `league-${l.id}`;
      return b;
    })));
  const heading = (s) => {
    const count = el('small', {}, String(s.matches.length), el('span', { className: 'sr', textContent: s.matches.length === 1 ? ' match' : ' matches' }));
    const name = el('span', {}, s.logo ? leagueLogo(s) : null, s.name);
    if (s.id === 'mine' || s.own) return el('h2', {}, name, count);
    const more = el('button', { className: 'more', ariaLabel: `${s.name}: fixtures, table and player stats`, onclick: () => league.open(s.id) }, name, el('i', { ariaHidden: 'true', textContent: '›' }));
    more.dataset.id = `more-${s.id}`;
    return el('h2', {}, more, count);
  };
  if (shows !== listShows) {
    listShows = shows;
    const focused = document.activeElement?.dataset?.id;
    if (view === 'rows') {
      $('list').replaceChildren(...(hero ? [heroCard(hero)] : []), ...sections.map((s) =>
        el('section', {}, heading(s), el('div', { className: 'group' }, ...s.matches.map((m) => row(m))))), competitions());
      if (focused) $('list').querySelector(`[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
    } else if (view === 'blank') $('list').replaceChildren();
    else if (view === 'error') {
      $('list').replaceChildren(el('div', { className: 'empty' }, el('strong', { textContent: 'Scores aren’t available' }),
        'Check your connection. The app keeps trying.', el('br'), el('button', { textContent: 'Try now', onclick: () => refresh() })), competitions());
    } else {
      $('list').replaceChildren(el('div', { className: 'empty' }, el('strong', { textContent: 'No matches' }),
        'None of your competitions play on this day.'), competitions());
    }
  }
  if (state.openId) { drawSheet(); syncDetails(); }
}

// ---------- match details: lineups and stats ----------
// The detail download is large, so it only happens while a match is open.
const details = new Map(); // match id -> { data, failed, loading, state, at }
let detailTimer = null;
const stopDetails = () => { clearTimeout(detailTimer); detailTimer = null; };
// Looked up in every loaded feed, not just the shown day, then in the competition screen's own matches (which it
// keeps up to date while it is open), and the last copy is kept, so an open match cannot go missing.
const held = (id) => Object.values(state.parts).flat().find((x) => x.id === id);
function openMatch() {
  if (!state.openId) return null;
  state.open = held(state.openId) ?? league.match(state.openId) ?? state.open;
  return state.open;
}

// A change here means the timeline loaded earlier is missing something: a goal or a card.
const scoreOf = (m) => `${m.home.score}-${m.away.score}-${m.events.length}`;

async function loadDetails(m) {
  const entry = details.get(m.id) ?? {};
  if (entry.loading) return;
  entry.loading = true;
  details.set(m.id, entry);
  if (state.openId === m.id) drawSheet();
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const r = await fetch(`${FEED}/${m.league}/summary?event=${encodeURIComponent(m.id)}`, { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const json = await r.json();
    entry.data = parseSummary(json, m.home.id, m.away.id);
    entry.data.events = parseEvents(json, m.home.id, m.away.id);
    entry.failed = false;
    entry.at = Date.now();
  } catch { entry.failed = true; }
  clearTimeout(t);
  entry.loading = false;
  entry.state = m.state;
  entry.score = scoreOf(m);
  if (state.openId === m.id) { drawSheet(); scheduleDetails(); }
}

// How long until the details are worth fetching again; null when they are not about to change.
function detailWait(m, entry) {
  if (entry?.failed) return 15000;
  const { home, away } = entry?.data?.lineups ?? {};
  return L.detailDelay(m, Boolean(home?.confirmed && away?.confirmed));
}

function scheduleDetails() {
  stopDetails();
  const m = openMatch();
  if (!m || document.hidden) return;
  const entry = details.get(m.id);
  const wait = detailWait(m, entry);
  if (wait === null || entry?.loading) return;
  detailTimer = setTimeout(() => { detailTimer = null; const now = openMatch(); if (now) loadDetails(now); }, wait);
}

// Called after every scores update: fetch details the first time, and again when the match kicks off or ends.
// On opening a match or coming back to the app (reopened), also when they failed or have had time to change.
function syncDetails(reopened) {
  const m = openMatch();
  if (!m) return;
  const entry = details.get(m.id);
  const aged = reopened && (entry?.failed || (detailWait(m, entry) !== null && Date.now() - entry?.at > 20000));
  if (!entry || (!entry.loading && (entry.state !== m.state || entry.score !== scoreOf(m) || aged))) loadDetails(m);
  else if (!detailTimer) scheduleDetails(); // keeps the repeat going, and starts it when lineups come due
}

function note(text, retry, busy) {
  const again = retry ? el('button', { className: 'link', textContent: busy ? 'Trying again' : 'Try again', ariaDisabled: String(Boolean(busy)),
    onclick: () => { const m = openMatch(); if (m) loadDetails(m); } }) : null;
  if (again) again.dataset.focus = 'retry';
  return el('p', { className: 'foot' }, text, again);
}
// Lineups or stats loaded a while ago are being fetched again (not the routine repeat, which would flicker).
const catchingUp = (entry) => Boolean(entry?.loading && entry.data && !entry.failed && Date.now() - entry.at > 120000);
// The line above lineups or stats loaded earlier, when they could not be refreshed or are catching up.
const older = (entry, what) => entry.failed ? note(`Couldn’t refresh. Showing the ${what} loaded earlier. `, true, entry.loading)
  : catchingUp(entry) ? note('Updating') : null;

function marks(p) {
  const mark = (cls, label, text = '') => el('i', { className: `mark ${cls}`, role: 'img', ariaLabel: label, textContent: text });
  const out = [];
  // One ball a goal, up to three; more than that is a ball and the number.
  if (p.goals > 3) out.push(mark('goal', `${p.goals} goals`), el('i', { className: 'count', ariaHidden: 'true', textContent: p.goals }));
  else for (let i = 0; i < p.goals; i++) out.push(mark('goal', 'Goal'));
  for (let i = 0; i < p.ownGoals; i++) out.push(mark('goal own', 'Own goal'));
  if (p.yellow) out.push(mark('yellow', 'Yellow card'));
  if (p.red) out.push(mark('red', 'Sent off'));
  return out;
}

function dot(d, team) {
  const kit = team.color;
  const p = d.player;
  const label = [p.number, p.name, ...playerNotes(p)].filter(Boolean).join(', ');
  const shirt = el('b', { textContent: p.number });
  shirt.style.background = kit;
  shirt.style.color = inkOn(kit);
  // With a photo the number moves to a small tag in the kit colour.
  const url = photoFor(p, team);
  let pic = null;
  if (url) {
    pic = el('img', { alt: '', decoding: 'async', src: url });
    pic.onerror = () => { pic.remove(); holder.classList.remove('has-photo'); };
  }
  const holder = el('span', { className: `shirt${url ? ' has-photo' : ''}` }, shirt, pic,
    ...marks(p), p.off !== null ? el('i', { className: 'swap', textContent: '↓' }) : null);
  const n = el('div', { className: 'dot', role: 'img', ariaLabel: label }, holder,
    el('span', { className: 'name', textContent: p.short }));
  n.style.left = `${d.x}%`; n.style.top = `${d.y}%`; n.style.width = `${d.width}%`;
  return n;
}

// The two benches side by side: home on the left, away on the right, each in the feed's order
// (those who came on first). Each side is its own list, so a screen reader reads one team at a time.
function benches(m, home, away) {
  if (!home?.bench.length && !away?.bench.length) return null;
  const moves = (p, on, off) => [p.on === null ? null : `${on} ${p.on}`.trim(), p.off === null ? null : `${off} ${p.off}`.trim()].filter(Boolean);
  const column = (team, side, where) => el('div', { className: `bench-side ${where}` },
    el('h4', {}, crest(team, 20), team.name),
    side?.bench.length ? el('ul', { ariaLabel: `${team.fullName} substitutes` }, ...side.bench.map((p) => el('li', { className: p.on === null ? 'unused' : '' },
      face(p, team),
      el('span', { className: 'who' }, el('span', { className: 'nm', textContent: p.short || p.name, title: p.name }),
        el('small', {}, el('span', { textContent: moves(p, '↑', '↓').join(' '), ariaLabel: moves(p, 'came on', 'went off').join(', ') || 'not used' }), ...marks(p))))))
      : el('p', { className: 'none', textContent: 'No substitutes listed' }));
  return el('section', { className: 'bench' }, el('h3', { textContent: 'Substitutes' }),
    el('div', { className: 'bench-cols' }, column(m.home, home, 'home'), column(m.away, away, 'away')));
}

// A player's picture where there is one, over the shirt number it replaces.
function face(p, team) {
  const n = el('span', { className: 'face' }, el('b', { textContent: p.number, ariaHidden: 'true' }));
  const url = photoFor(p, team);
  if (url) {
    const img = el('img', { alt: '', loading: 'lazy', decoding: 'async', src: url });
    img.onerror = () => img.remove();
    n.append(img);
  }
  return n;
}
// Player photos are looked up by name, one every few seconds, and remembered for good; see photos.js.
const photos = createPhotos();
const club = (team) => ({ id: team.id, name: team.fullName, names: [team.name] });
// photos.json (built by tools/fetch_photos.py) gives most players a studio headshot at once; anyone missing
// from it falls back to the slower look-up by name.
let headshots = {};
const photoFor = (p, team) => (headshots[p.id] ? `https://media.api-sports.io/football/players/${headshots[p.id]}.png` : photos.photoUrl(p, club(team)));
let photoCount = 0; // goes up with every photo found, so the open lineups are drawn again
function wantPhotos(m, home, away) {
  const found = () => { photoCount++; if (state.openId === m.id && state.tab === 'lineups') drawSheet(); };
  // Starters of both sides before either bench, so the pitch fills first.
  const missing = (list) => list.filter((p) => !headshots[p.id]);
  for (const pick of [(s) => s.rows.flat(), (s) => s.bench]) {
    if (home) photos.request(missing(pick(home)), club(m.home), found);
    if (away) photos.request(missing(pick(away)), club(m.away), found);
  }
}

function lineupsPanel(m, entry) {
  const data = entry?.data;
  const { home, away } = data?.lineups ?? {};
  if (!home && !away) {
    if (!data && entry?.failed) return [note('Couldn’t load the lineups. ', true, entry.loading)];
    if (!data) return [note('Loading lineups')];
    return [note(m.state === 'soon' ? 'Lineups aren’t out yet. They usually appear about an hour before kick-off.' : 'No lineups are available for this match.')];
  }
  wantPhotos(m, home, away);
  const head = (team, side, where) => el('div', { className: `side-head ${where}` }, el('b', {}, jersey(team), team.fullName),
    el('span', { textContent: side ? [side.formation, side.confirmed ? '' : 'incomplete'].filter(Boolean).join(' · ') : 'lineup not available' }));
  // Each side is its own named group, so a screen reader says whose players follow.
  const starters = (team, side, end) => side && el('div', { role: 'group', ariaLabel: `${team.fullName} starters` },
    ...pitchDots(side, end).map((d) => dot(d, team)));
  const pitch = el('div', { className: 'pitch', role: 'group', ariaLabel: 'Starting lineups' },
    el('i', { className: 'box top' }), el('i', { className: 'box bottom' }), el('i', { className: 'circle' }),
    starters(m.home, home, 'top'), starters(m.away, away, 'bottom'));
  return [
    older(entry, 'lineups'),
    head(m.home, home, 'top'), pitch, head(m.away, away, 'bottom'),
    el('p', { className: 'key' }, el('i', { className: 'mark goal' }), 'Goal', el('i', { className: 'mark yellow' }), 'Yellow', el('i', { className: 'mark red' }), 'Red',
      el('i', { className: 'swap', textContent: '↓' }), 'Went off', el('i', { className: 'swap', textContent: '↑' }), 'Came on'),
    benches(m, home, away),
  ];
}

function statsPanel(m, entry) {
  const data = entry?.data;
  if (!data?.stats.length) {
    if (!data && entry?.failed) return [note('Couldn’t load the stats. ', true, entry.loading)];
    if (!data) return [note('Loading stats')];
    return [note(m.state === 'soon' ? 'Stats appear once the match starts.' : 'No stats are available for this match.')];
  }
  const chip = (team) => { const c = el('i', { className: 'chip' }); c.style.background = team.color; return c; };
  const bar = (len, team, cls) => {
    const fill = el('i'); fill.style.width = `${len}%`; fill.style.background = team.color;
    return el('span', { className: `track ${cls}` }, fill);
  };
  return [
    older(entry, 'stats'),
    el('div', { className: 'legend' }, el('span', {}, chip(m.home), m.home.name), el('span', {}, m.away.name, chip(m.away))),
    el('ul', { className: 'stats' }, ...data.stats.map((s) => {
      const b = statBars(s);
      const lead = (x, y) => (x > y ? 'lead' : '');
      // Position alone says which number is whose, so a screen reader gets the row as one sentence instead.
      return el('li', {}, el('b', { className: lead(s.home, s.away), textContent: s.homeText, ariaHidden: 'true' }), el('span', { textContent: s.label, ariaHidden: 'true' }),
        el('b', { className: lead(s.away, s.home), textContent: s.awayText, ariaHidden: 'true' }), bar(b.home, m.home, 'home'), bar(b.away, m.away, 'away'),
        el('span', { className: 'sr', textContent: `${s.label}: ${m.home.name} ${s.homeText}, ${m.away.name} ${s.awayText}` }));
    })),
  ];
}

// The timeline. The full one (assists, substitutions, penalties, VAR, the halves) comes with the match details;
// until those have loaded, and for matches the feed has no details for, goals and cards from the scores are shown.
function timelinePanel(m, entry) {
  const full = entry?.data?.events ?? [];
  const events = full.length ? full.map((e) => fullEvent(m, e)) : m.events.map((e) => plainEvent(m, e));
  const empty = m.state === 'soon' ? 'Goals, cards and substitutions appear here once the match starts.'
    : L.started(m) ? 'No goals or cards.' : null;
  return [
    events.length ? el('div', { className: 'sides', ariaHidden: 'true' }, el('span', {}, crest(m.home, 24), m.home.name), el('span', {}, m.away.name, crest(m.away, 24))) : null,
    events.length ? el('ul', { className: 'events' }, ...events) : empty && note(empty),
    !full.length && events.length && entry?.loading ? note('Loading the full timeline') : null,
  ];
}

// One line of the timeline on its team's side of the minute column.
function sided(side, minute, what, who) {
  if (who) what.append(el('span', { className: 'sr', textContent: `, ${who}` }));
  // Without a team from the feed the event goes on neither side, rather than be shown as the home team's.
  if (!who) return el('li', { className: 'unsided' }, el('span', { className: 'min', textContent: minute }), what);
  const away = side === 'away';
  return el('li', { className: away ? 'away' : 'home' }, away ? el('span') : what, el('span', { className: 'min', textContent: minute }), away ? what : el('span'));
}

function plainEvent(m, e) {
  const word = { goal: 'Goal', yellow: 'Yellow card', red: 'Red card' };
  const away = e.teamId === m.away.id;
  const who = away ? m.away.name : e.teamId === m.home.id ? m.home.name : '';
  // The feed credits an own goal to the side that benefits.
  const info = e.note === 'own goal' ? (who ? `Own goal, counts for ${who}` : 'Own goal') : [word[e.kind], e.note].filter(Boolean).join(', ');
  const what = el('span', { className: 'ev' }, el('i', { className: `mark ${e.kind}`, ariaHidden: 'true' }),
    el('span', {}, e.player || word[e.kind], el('small', { textContent: info })));
  return sided(away ? 'away' : 'home', e.minute, what, who);
}

const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
function fullEvent(m, e) {
  const who = e.side === 'home' ? m.home.name : e.side === 'away' ? m.away.name : '';
  if (e.kind === 'period') {
    return el('li', { className: 'period' }, el('span', { textContent: [e.note, e.score.replace('-', ' - ')].filter(Boolean).join(' · ') }));
  }
  const icon = (cls, text = '') => el('i', { className: cls, ariaHidden: 'true', textContent: text });
  const line = (main, ...small) => el('span', {}, main, ...small.filter(Boolean).map((t) => el('small', { textContent: t })));
  const extra = (skip) => e.note.split(', ').filter((n) => n && n !== skip).map(cap).join(', ');
  let mark, text;
  if (e.kind === 'goal' || e.kind === 'penalty-goal') {
    mark = icon('mark goal');
    text = line(e.player || 'Goal', e.other ? `Assist: ${e.other}` : '', extra() || (e.other ? '' : 'Goal'));
  } else if (e.kind === 'own-goal') {
    mark = icon('mark goal own');
    text = line(e.player || 'Own goal', who ? `Own goal, counts for ${who}` : 'Own goal');
  } else if (e.kind === 'penalty-missed') {
    mark = icon('mark miss');
    text = line(e.player || 'Penalty', extra() || 'Penalty missed', e.other ? `Saved by ${e.other}` : '');
  } else if (e.kind === 'shootout-goal' || e.kind === 'shootout-missed') {
    const scored = e.kind === 'shootout-goal';
    mark = icon(scored ? 'mark goal' : 'mark miss');
    text = line(e.player || 'Penalty', [scored ? 'Scored' : cap(e.note || 'missed'), e.score.replace('-', ' - ')].filter(Boolean).join(' · '));
  } else if (e.kind === 'yellow' || e.kind === 'red' || e.kind === 'second-yellow') {
    mark = e.kind === 'second-yellow' ? el('span', { className: 'two', ariaHidden: 'true' }, icon('mark yellow'), icon('mark red')) : icon(`mark ${e.kind}`);
    const word = { yellow: 'Yellow card', red: 'Red card', 'second-yellow': 'Second yellow, sent off' }[e.kind];
    text = line(e.player || word, [word, extra('second yellow')].filter(Boolean).join(' · '));
  } else if (e.kind === 'sub') {
    mark = icon('mark sub', '⇅');
    text = el('span', {}, el('span', { className: 'on' }, el('span', { className: 'sr', textContent: 'On: ' }), e.player || 'Substitution'),
      e.other ? el('small', { className: 'off' }, el('span', { className: 'sr', textContent: 'off: ' }), e.other) : null,
      e.note ? el('small', { textContent: cap(e.note) }) : null);
  } else {
    mark = icon('mark var', 'VAR');
    text = line(e.player || cap(e.note.replace(/^VAR:\s*/, '')) || 'VAR check', e.player ? cap(e.note.replace(/^VAR:\s*/, '')) : '');
  }
  const goal = e.kind === 'goal' || e.kind === 'penalty-goal' || e.kind === 'own-goal';
  const what = el('span', { className: `ev${goal ? ' scored' : ''}` }, mark, text);
  const minute = goal && e.score ? el('span', { className: 'min goal' }, el('b', { textContent: e.score.replace('-', ' - ') }), el('small', { textContent: e.minute })) : null;
  const li = sided(e.side, e.minute, what, who);
  if (minute) li.querySelector('.min').replaceWith(minute);
  return li;
}

const TABS = [['timeline', 'Timeline'], ['lineups', 'Lineups'], ['stats', 'Stats']];

// The open match may have moved on without the app knowing: its scores failed to load, or have not loaded since the day was shown.
function behind(m) {
  if (!held(m.id)) return (m.state === 'live' || L.isActive(m)) && league.late(m.league); // its scores come from the competition screen
  const mine = (k) => k.startsWith(`${m.league}:`);
  return (m.state === 'live' || L.isActive(m)) && (state.failed.some(mine) || ![...seen].some(mine));
}

let sheetShows; // what the match screen was last built from, as for the list
function drawSheet() {
  const m = openMatch();
  if (!m) return;
  const sheet = $('sheet');
  const entry = details.get(m.id);
  // The day list's notice is covered by this screen, so a score that has stopped updating says so here.
  const late = behind(m), at = held(m.id) ? updatedAt() : clock(league.loadedAt(m.league));
  const stale = late ? (at ? `last updated ${at}` : 'not up to date') : '';
  const shows = JSON.stringify([m, stale, state.tab, state.tab === 'lineups' ? photoCount : 0, favourites.has(m.home.id), favourites.has(m.away.id),
    entry?.data, entry?.failed, entry?.failed && entry.loading, catchingUp(entry)]);
  if (shows === sheetShows) return;
  sheetShows = shows;
  const top = sheet.scrollTop;
  const focus = document.activeElement?.dataset?.focus;
  const star = (s) => {
    const t = m[s], on = favourites.has(t.id);
    const b = el('button', { className: 'star', textContent: on ? '★ Following' : '☆ Follow', ariaPressed: String(on), ariaLabel: `Follow ${t.fullName}`,
      onclick: () => {
        on ? favourites.delete(t.id) : favourites.add(t.id);
        store.set('favourites', [...favourites]);
        tellApp();
        // Friendlies are kept for followed teams only, so a newly followed team's are asked for again.
        const own = Object.keys(state.parts).filter((k) => L.LEAGUES.some((l) => l.own && k.startsWith(`${l.id}:`)));
        if (!on && own.length) { for (const k of own) delete state.parts[k]; reload(); }
        render(); syncLeagues(); league.redraw();
      } });
    b.dataset.focus = `star-${s}`;
    return b;
  };
  const close = el('button', { textContent: '‹ Scores', ariaLabel: 'Back to scores', onclick: () => sheet.close() });
  close.dataset.focus = 'close';
  const tabs = el('div', { className: 'tabs', role: 'tablist', ariaLabel: 'Match details' }, ...TABS.map(([id, text]) => {
    const b = el('button', { role: 'tab', id: `tab-${id}`, textContent: text, ariaSelected: String(state.tab === id), tabIndex: state.tab === id ? 0 : -1,
      onclick: () => pickTab(id) });
    b.setAttribute('aria-controls', 'panel');
    b.dataset.focus = `tab-${id}`;
    return b;
  }));
  tabs.onkeydown = (e) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    const i = TABS.findIndex(([id]) => id === state.tab);
    pickTab(TABS[(i + step + TABS.length) % TABS.length][0]);
    sheet.querySelector(`#tab-${state.tab}`).focus();
  };
  const body = state.tab === 'lineups' ? lineupsPanel(m, entry) : state.tab === 'stats' ? statsPanel(m, entry) : timelinePanel(m, entry);
  const panel = el('div', { id: 'panel', role: 'tabpanel', className: `panel ${state.tab}` }, ...body);
  panel.setAttribute('aria-labelledby', `tab-${state.tab}`);
  sheet.replaceChildren(
    el('div', { className: 'bar' }, close),
    el('div', { className: 'top' }, board(m, { full: true, stale, live: m.state === 'live' && !late, stars: star })), tabs, panel);
  sheet.scrollTop = top;
  if (focus) sheet.querySelector(`[data-focus="${focus}"]`)?.focus({ preventScroll: true });
}

// A newly picked tab starts at its top, just under the pinned tab bar, not at the old tab's scroll position.
function pickTab(id) {
  if (id === state.tab) return;
  state.tab = id;
  drawSheet();
  const sheet = $('sheet');
  const top = sheet.querySelector('#panel').offsetTop - sheet.querySelector('.tabs').offsetHeight;
  if (sheet.scrollTop > top) sheet.scrollTop = top;
}

let fromRow = false; // the row had keyboard or screen-reader focus when it opened the match
function openSheet(id, kept = null) {
  fromRow = document.activeElement?.dataset?.id === id;
  state.openId = id;
  state.open = kept;
  state.tab = 'timeline';
  sheetShows = null;
  drawSheet();
  const sheet = $('sheet');
  sheet.showModal();
  // Focus goes to the screen itself, not its first button: iOS would draw a focus ring on that after a tap.
  sheet.focus({ preventScroll: true });
  sheet.scrollTop = 0;
  document.documentElement.style.overflow = 'hidden';
  syncDetails(true);
}
$('sheet').addEventListener('close', () => {
  photos.clear();
  const id = state.openId;
  state.openId = state.open = null;
  stopDetails();
  document.documentElement.style.overflow = league.isOpen() ? 'hidden' : '';
  // The row may have been redrawn while the match was open, which leaves the browser nothing to return focus to.
  if (fromRow) $(league.isOpen() ? 'league' : 'list').querySelector(`[data-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  newDay();
});

$('today').onclick = () => { todayKey = L.dayKey(new Date()); show(L.dayFromOffset(0)); };

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clearTimeout(timer); stopDetails(); return; }
  retryPictures(false);
  if (!newDay()) refresh();
  syncDetails(true);
  syncLeagues();
  league.wake();
});
window.addEventListener('online', () => { retryPictures(true); refresh(); syncLeagues(); league.wake(); });
// iOS shows a pressed state (:active) only on pages that listen for touches.
document.addEventListener('touchstart', () => {}, { passive: true });

// Redraw everything: the pictures on screen depend on the kit list and on light or dark.
const redraw = () => { listShows = sheetShows = null; render(); league.redraw(); };
const follow = { has: (id) => followed.has(id), toggle: (id) => {
  followed.has(id) ? followed.delete(id) : followed.add(id);
  store.set('leagues', [...followed]);
  redraw();
} };
const league = setupLeague({ el, FEED, store, getJson, crest, leagueLogo, favourites, follow, row: (m) => row(m, true), sheetOpen: () => Boolean(state.openId),
  onMatches: () => { if (state.openId) { drawSheet(); syncDetails(); } } });
fetch('photos.json').then((r) => (r.ok ? r.json() : {})).then((h) => { headshots = h ?? {}; photoCount++; redraw(); }).catch(() => {});
fetch('kits.json').then((r) => (r.ok ? r.json() : {})).then((k) => { kits = k ?? {}; redraw(); }).catch(() => {});
darkMode.addEventListener?.('change', redraw);

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
applyLeagues();
show(L.dayFromOffset(0));
syncLeagues();
