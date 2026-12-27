import * as L from './logic.js';

const FEED = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const $ = (id) => document.getElementById(id);
const state = { offset: 0, parts: {}, updated: null, failed: [], loading: false, openId: null };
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
  if (state.openId) drawSheet();
}

function drawSheet() {
  const m = matches().find((x) => x.id === state.openId);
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
  const close = el('button', { textContent: 'Close', onclick: () => sheet.close() });
  close.dataset.focus = 'close';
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
  sheet.replaceChildren(
    el('div', { className: 'bar' }, el('span', { className: m.state === 'live' ? 'now' : '', textContent: L.statusLabel(m) }), close),
    teamRow('home'), teamRow('away'),
    events.length ? el('ul', { className: 'events' }, ...events) : empty && el('p', { className: 'foot', textContent: empty }),
    el('p', { className: 'foot', textContent: [L.LEAGUES.find((l) => l.id === m.league).name, `${kickoffTimeText(m)}`, m.venue].filter(Boolean).join(' · ') }));
  sheet.scrollTop = top;
  if (focus) sheet.querySelector(`[data-focus="${focus}"]`)?.focus({ preventScroll: true });
}
const kickoffTimeText = (m) => `Kick-off ${L.kickoffTime(m)}`;

function openSheet(id) {
  state.openId = id;
  drawSheet();
  $('sheet').showModal();
  document.documentElement.style.overflow = 'hidden';
}
$('sheet').addEventListener('close', () => { state.openId = null; document.documentElement.style.overflow = ''; });
$('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) $('sheet').close(); });

$('prev').onclick = () => show(state.offset - 1);
$('next').onclick = () => show(state.offset + 1);
$('today').onclick = () => show(0);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) { clearTimeout(timer); return; }
  const now = L.dayKey(new Date());
  if (now !== todayKey) { todayKey = now; show(0); } else refresh();
});
window.addEventListener('online', () => refresh());

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
show(0);
