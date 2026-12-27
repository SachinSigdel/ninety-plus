import * as L from './logic.js';
import { parseSummary } from './match.js';
import { pitchDots, inkOn, statBars, playerNotes } from './pitch.js';

const FEED = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const $ = (id) => document.getElementById(id);
const state = { offset: 0, parts: {}, updated: null, failed: [], loading: false, openId: null, tab: 'timeline' };
let timer, run = 0, todayKey = L.dayKey(new Date());

// Storage can be full or unavailable; the app still works without it.
const store = {
  get(k, fallback) { try { return JSON.parse(localStorage.getItem(k)) ?? fallback; } catch { return fallback; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};
const favourites = new Set(store.get('favourites', []));

const el = (tag, props = {}, ...kids) => {
  const n = Object.assign(document.createElement(tag), props);
  n.append(...kids.filter((k) => k != null));
  return n;
};
const day = () => L.dayFromOffset(state.offset);
const matches = () => L.onDay(Object.values(state.parts).flat(), day());

// ---------- loading ----------
async function getPart(league, date) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 12000);
  try {
    const r = await fetch(`${FEED}/${league}/scoreboard?dates=${date}`, { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return L.parseFeed(await r.json(), league);
  } finally { clearTimeout(t); }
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
  const key = L.dayKey(day());
  let jobs = L.LEAGUES.flatMap((l) => L.feedDates(day()).map((d) => ({ league: l, date: d, key: `${l.id}:${d}` })));
  // Between full loads, only ask about leagues with a match in play, or that failed or never loaded.
  if (!full) jobs = jobs.filter((j) => !state.parts[j.key] || state.failed.includes(j.key) || state.parts[j.key].some((m) => L.isActive(m)));
  state.loading = true;
  render();
  const results = await Promise.allSettled(jobs.map((j) => getPart(j.league.id, j.date)));
  if (id !== run) return; // a newer load or another day took over
  const failed = [];
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') state.parts[jobs[i].key] = r.value;
    else failed.push(jobs[i].key);
  });
  state.loading = false;
  state.failed = failed;
  if (jobs.length && !failed.length) state.updated = Date.now();
  if (failed.length < jobs.length) saveDay(key);
  render();
  schedule();
}

let lastFull = 0;
function schedule() {
  clearTimeout(timer);
  if (document.hidden) return;
  const delay = state.failed.length ? 15000 : L.pollDelay(matches());
  timer = setTimeout(() => {
    const full = Date.now() - lastFull > 290000;
    if (full) lastFull = Date.now();
    refresh({ full });
  }, delay);
}

function show(offset) {
  state.offset = offset;
  const saved = store.get('days', {})[L.dayKey(day())];
  state.parts = saved?.parts ?? {};
  state.updated = saved?.updated ?? null;
  state.failed = [];
  lastFull = Date.now();
  window.scrollTo(0, 0);
  refresh();
}

// ---------- drawing ----------
const named = (offset) => {
  if (offset === 0) return 'Today';
  if (offset === -1) return 'Yesterday';
  if (offset === 1) return 'Tomorrow';
  return L.dayFromOffset(offset).toLocaleDateString([], { weekday: 'long' });
};
const brief = (offset) => offset === 0 ? 'Today' : L.dayFromOffset(offset).toLocaleDateString([], { weekday: 'short' });
const started = (m) => m.state === 'live' || m.state === 'done';

function lost(m, side) {
  if (m.state !== 'done') return false;
  const other = side === 'home' ? 'away' : 'home';
  const a = m[side], b = m[other];
  return a.score < b.score || (a.score === b.score && a.pens != null && a.pens < b.pens);
}

function scoreEl(m, side) {
  const t = m[side];
  if (!started(m)) return el('div', { className: 'score lost', textContent: '–' });
  return el('div', { className: `score${lost(m, side) ? ' lost' : ''}` },
    t.pens != null ? el('small', { textContent: `(${t.pens}) ` }) : null, String(t.score));
}

function row(m) {
  const side = (s) => {
    const reds = m.events.filter((e) => e.kind === 'red' && e.teamId === m[s].id).length;
    const d = el('div', { className: `side${lost(m, s) ? ' lost' : ''}` }, el('span', { textContent: m[s].name }),
      reds ? el('i', { className: 'reds', textContent: reds, ariaLabel: `${reds} red card${reds > 1 ? 's' : ''}` }) : null);
    d.style.setProperty('--kit', m[s].color);
    return d;
  };
  const b = el('button', { className: `match is-${m.state}`, onclick: () => openSheet(m.id) },
    el('div', { className: 'when', textContent: L.statusLabel(m) }),
    el('div', { style: 'min-width:0' }, side('home'), side('away')),
    el('div', {}, scoreEl(m, 'home'), scoreEl(m, 'away')));
  b.dataset.id = m.id;
  return b;
}

function notice() {
  const n = $('notice');
  const at = state.updated && new Date(state.updated).toLocaleString([], {
    ...(L.dayKey(new Date(state.updated)) === L.dayKey(new Date()) ? {} : { day: 'numeric', month: 'short' }), hour: '2-digit', minute: '2-digit' });
  let text = '', warn = false;
  if (state.failed.length) {
    warn = true;
    const leagues = [...new Set(state.failed.map((k) => L.LEAGUES.find((l) => k.startsWith(`${l.id}:`)).name))];
    const what = leagues.length === L.LEAGUES.length ? 'scores' : leagues.join(', ');
    text = `Couldn’t update ${what}. ${at ? `Last updated ${at}.` : 'Trying again.'}`;
  } else if (state.loading && !state.updated) text = 'Loading scores';
  else if (at) text = `Updated ${at}`;
  if (n.textContent !== text) n.textContent = text;
  n.classList.toggle('warn', warn);
}

function render() {
  $('prev').textContent = `‹ ${brief(state.offset - 1)}`;
  $('next').textContent = `${brief(state.offset + 1)} ›`;
  $('dayname').textContent = named(state.offset);
  $('daydate').textContent = day().toLocaleDateString([], { day: 'numeric', month: 'long' });
  notice();

  const focused = document.activeElement?.dataset?.id;
  const sections = L.buildSections(matches(), favourites);
  if (sections.length) {
    $('list').replaceChildren(...sections.map((s) =>
      el('section', {}, el('h2', { textContent: s.name }), ...s.matches.map(row))));
    if (focused) $('list').querySelector(`[data-id="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
  } else if (state.loading) $('list').replaceChildren();
  else if (state.failed.length) {
    $('list').replaceChildren(el('div', { className: 'empty' }, el('strong', { textContent: 'Scores aren’t available' }),
      'Check your connection. The app keeps trying.', el('br'), el('button', { textContent: 'Try now', onclick: () => refresh() })));
  } else {
    $('list').replaceChildren(el('div', { className: 'empty' }, el('strong', { textContent: 'No matches' }),
      'None of your six leagues play on this day.'));
  }
  if (state.openId) { drawSheet(); syncDetails(); }
}

// ---------- match details: lineups and stats ----------
// The detail download is large, so it only happens while a match is open.
const details = new Map(); // match id -> { data, failed, loading, state }
let detailTimer;
const openMatch = () => matches().find((x) => x.id === state.openId);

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
    entry.data = parseSummary(await r.json(), m.home.id, m.away.id);
    entry.failed = false;
  } catch { entry.failed = true; }
  clearTimeout(t);
  entry.loading = false;
  entry.state = m.state;
  if (state.openId === m.id) { drawSheet(); scheduleDetails(); }
}

function scheduleDetails() {
  clearTimeout(detailTimer);
  const m = openMatch();
  if (!m || document.hidden) return;
  const entry = details.get(m.id);
  if (!entry?.failed && !L.isActive(m)) return;
  detailTimer = setTimeout(() => { const now = openMatch(); if (now) loadDetails(now); }, entry?.failed ? 15000 : 30000);
}

// Called after every scores update: fetch details the first time, and again when the match kicks off or ends.
function syncDetails() {
  const m = openMatch();
  if (!m) return;
  const entry = details.get(m.id);
  if (!entry || (!entry.loading && entry.state !== m.state)) loadDetails(m);
}

const note = (text, retry) => el('p', { className: 'foot' }, text,
  retry ? el('button', { className: 'link', textContent: 'Try again', onclick: () => { const m = openMatch(); if (m) loadDetails(m); } }) : null);

function marks(p) {
  const out = [];
  if (p.goals) out.push(el('i', { className: 'mark goal', textContent: p.goals > 1 ? p.goals : '' }));
  if (p.ownGoals) out.push(el('i', { className: 'mark goal own', textContent: 'OG' }));
  if (p.yellow) out.push(el('i', { className: 'mark yellow' }));
  if (p.red) out.push(el('i', { className: 'mark red' }));
  return out;
}

function dot(d, kit) {
  const p = d.player;
  const label = [p.number, p.name, ...playerNotes(p)].filter(Boolean).join(', ');
  const shirt = el('b', { textContent: p.number });
  shirt.style.background = kit;
  shirt.style.color = inkOn(kit);
  const n = el('div', { className: 'dot', role: 'img', ariaLabel: label },
    el('span', { className: 'shirt' }, shirt, ...marks(p), p.off !== null ? el('i', { className: 'swap', textContent: '↓' }) : null),
    el('span', { className: 'name', textContent: p.short }));
  n.style.left = `${d.x}%`; n.style.top = `${d.y}%`; n.style.width = `${d.width}%`;
  return n;
}

function benchList(team, side) {
  if (!side?.bench.length) return null;
  return el('section', { className: 'bench' }, el('h3', { textContent: `${team.name} substitutes` }),
    el('ul', {}, ...side.bench.map((p) => el('li', { className: p.on === null ? 'unused' : '' },
      el('span', { className: 'num', textContent: p.number }),
      el('span', { className: 'who', textContent: p.name }, ...marks(p)),
      el('span', { className: 'min', textContent: p.on === null ? '' : `↑ ${p.on}`.trim(), ariaLabel: p.on === null ? 'not used' : `came on ${p.on}`.trim() })))));
}

function lineupsPanel(m, entry) {
  const data = entry?.data;
  const { home, away } = data?.lineups ?? {};
  if (!home && !away) {
    if (!data && entry?.failed) return [note('Couldn’t load the lineups. ', true)];
    if (!data) return [note('Loading lineups')];
    return [note(m.state === 'soon' ? 'Lineups aren’t out yet. They usually appear about an hour before kick-off.' : 'No lineups are available for this match.')];
  }
  const head = (team, side, where) => el('div', { className: `side-head ${where}` }, el('b', { textContent: team.fullName }),
    el('span', { textContent: side ? [side.formation, side.confirmed ? '' : 'incomplete'].filter(Boolean).join(' · ') : 'lineup not available' }));
  const pitch = el('div', { className: 'pitch', role: 'group', ariaLabel: 'Starting lineups' },
    el('i', { className: 'box top' }), el('i', { className: 'box bottom' }), el('i', { className: 'circle' }),
    ...pitchDots(home, 'top').map((d) => dot(d, m.home.color)), ...pitchDots(away, 'bottom').map((d) => dot(d, m.away.color)));
  return [
    entry.failed ? note('Couldn’t refresh. Showing the lineups loaded earlier. ', true) : null,
    head(m.home, home, 'top'), pitch, head(m.away, away, 'bottom'),
    el('p', { className: 'key' }, el('i', { className: 'mark goal' }), 'Goal', el('i', { className: 'mark yellow' }), 'Yellow', el('i', { className: 'mark red' }), 'Red',
      el('i', { className: 'swap', textContent: '↓' }), 'Went off', el('i', { className: 'swap', textContent: '↑' }), 'Came on'),
    benchList(m.home, home), benchList(m.away, away),
  ];
}

function statsPanel(m, entry) {
  const data = entry?.data;
  if (!data?.stats.length) {
    if (!data && entry?.failed) return [note('Couldn’t load the stats. ', true)];
    if (!data) return [note('Loading stats')];
    return [note(m.state === 'soon' ? 'Stats appear once the match starts.' : 'No stats are available for this match.')];
  }
  const chip = (team) => { const c = el('i', { className: 'chip' }); c.style.background = team.color; return c; };
  const bar = (len, team, cls) => {
    const fill = el('i'); fill.style.width = `${len}%`; fill.style.background = team.color;
    return el('span', { className: `track ${cls}` }, fill);
  };
  return [
    entry.failed ? note('Couldn’t refresh. Showing the stats loaded earlier. ', true) : null,
    el('div', { className: 'legend' }, el('span', {}, chip(m.home), m.home.name), el('span', {}, m.away.name, chip(m.away))),
    el('ul', { className: 'stats' }, ...data.stats.map((s) => {
      const b = statBars(s);
      const lead = (x, y) => (x > y ? 'lead' : '');
      return el('li', {}, el('b', { className: lead(s.home, s.away), textContent: s.homeText }), el('span', { textContent: s.label }),
        el('b', { className: lead(s.away, s.home), textContent: s.awayText }), bar(b.home, m.home, 'home'), bar(b.away, m.away, 'away'));
    })),
  ];
}

function timelinePanel(m) {
  const word = { goal: 'Goal', yellow: 'Yellow card', red: 'Red card' };
  const events = m.events.map((e) => {
    const who = e.teamId === m.home.id ? m.home.name : e.teamId === m.away.id ? m.away.name : '';
    // The feed credits an own goal to the side that benefits.
    const info = e.note === 'own goal' ? `Own goal, counts for ${who}` : [who, e.note].filter(Boolean).join(', ');
    return el('li', {}, el('span', { className: 'min', textContent: e.minute }),
      el('i', { className: `mark ${e.kind}`, role: 'img', ariaLabel: word[e.kind] }),
      el('div', {}, e.player || word[e.kind], el('small', { textContent: info })));
  });
  const empty = m.state === 'soon' ? 'Goals and cards appear here once the match starts.'
    : started(m) ? 'No goals or cards.' : null;
  return [
    events.length ? el('ul', { className: 'events' }, ...events) : empty && note(empty),
    note([L.LEAGUES.find((l) => l.id === m.league).name, `Kick-off ${L.kickoffTime(m)}`, m.venue].filter(Boolean).join(' · ')),
  ];
}

const TABS = [['timeline', 'Timeline'], ['lineups', 'Lineups'], ['stats', 'Stats']];

function drawSheet() {
  const m = openMatch();
  if (!m) return;
  const sheet = $('sheet');
  const top = sheet.scrollTop;
  const focus = document.activeElement?.dataset?.focus;
  const teamRow = (s) => {
    const t = m[s], on = favourites.has(t.id);
    const star = el('button', { className: 'star', textContent: on ? '★' : '☆', ariaPressed: String(on), ariaLabel: `Follow ${t.fullName}`,
      onclick: () => { on ? favourites.delete(t.id) : favourites.add(t.id); store.set('favourites', [...favourites]); render(); } });
    star.dataset.focus = `star-${s}`;
    return el('div', { className: 'team' }, star, el('b', { textContent: t.fullName }), scoreEl(m, s));
  };
  const close = el('button', { textContent: '‹ Scores', ariaLabel: 'Back to scores', onclick: () => sheet.close() });
  close.dataset.focus = 'close';
  const tabs = el('div', { className: 'tabs', role: 'tablist', ariaLabel: 'Match details' }, ...TABS.map(([id, text]) => {
    const b = el('button', { role: 'tab', id: `tab-${id}`, textContent: text, ariaSelected: String(state.tab === id), tabIndex: state.tab === id ? 0 : -1,
      onclick: () => { state.tab = id; drawSheet(); } });
    b.setAttribute('aria-controls', 'panel');
    b.dataset.focus = `tab-${id}`;
    return b;
  }));
  tabs.onkeydown = (e) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    const i = TABS.findIndex(([id]) => id === state.tab);
    state.tab = TABS[(i + step + TABS.length) % TABS.length][0];
    drawSheet();
    sheet.querySelector(`#tab-${state.tab}`).focus();
  };
  const entry = details.get(m.id);
  const body = state.tab === 'lineups' ? lineupsPanel(m, entry) : state.tab === 'stats' ? statsPanel(m, entry) : timelinePanel(m);
  const panel = el('div', { id: 'panel', role: 'tabpanel', className: `panel ${state.tab}` }, ...body);
  panel.setAttribute('aria-labelledby', `tab-${state.tab}`);
  sheet.replaceChildren(
    el('div', { className: 'bar' }, close, el('span', { className: m.state === 'live' ? 'now' : '', textContent: L.statusLabel(m) })),
    teamRow('home'), teamRow('away'), tabs, panel);
  sheet.scrollTop = top;
  if (focus) sheet.querySelector(`[data-focus="${focus}"]`)?.focus({ preventScroll: true });
}

function openSheet(id) {
  state.openId = id;
  state.tab = 'timeline';
  drawSheet();
  $('sheet').showModal();
  $('sheet').scrollTop = 0;
  document.documentElement.style.overflow = 'hidden';
  syncDetails();
  scheduleDetails();
}
$('sheet').addEventListener('close', () => { state.openId = null; clearTimeout(detailTimer); document.documentElement.style.overflow = ''; });

$('prev').onclick = () => show(state.offset - 1);
$('next').onclick = () => show(state.offset + 1);
$('today').onclick = () => show(0);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clearTimeout(timer); clearTimeout(detailTimer); return; }
  const now = L.dayKey(new Date());
  if (now !== todayKey) { todayKey = now; show(0); } else refresh();
  const m = openMatch();
  if (m && (L.isActive(m) || details.get(m.id)?.failed)) loadDetails(m);
});
window.addEventListener('online', () => refresh());

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
show(0);
