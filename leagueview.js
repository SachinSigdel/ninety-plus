// The competition screen: fixtures and results, the table, and player leaders.
import * as L from './logic.js';
import { parseTable, parseLeaders, parseAthlete, matchDays } from './league.js';

const SITE = 'https://site.api.espn.com/apis/v2/sports/soccer';
const CORE = 'https://sports.core.api.espn.com/v2/sports/soccer/leagues';
const TABS = [['matches', 'Matches'], ['table', 'Table'], ['players', 'Players']];
const FRESH = { matches: 60000, table: 300000, players: 600000 }; // how long each part is shown before it is fetched again
const TABLE_COLUMNS = [['played', 'P', 'Played'], ['won', 'W', 'Won'], ['drawn', 'D', 'Drawn'], ['lost', 'L', 'Lost'], ['goalDiff', 'GD', 'Goal difference'], ['points', 'Pts', 'Points']];

// deps: the pieces of app.js this screen shares with the others.
export function setupLeague({ el, FEED, store, getJson, row, crest, leagueLogo, favourites, sheetOpen }) {
  const dlg = document.getElementById('league');
  const data = new Map(); // league id -> { season, matches, table, players, at: {}, loading: {}, failed: {} }
  const athletes = store.get('athletes', {}); // athlete id -> { name, short }; names do not change, so they are kept
  let openId = null, tab = 'matches', category = null, shows = null;

  const entry = (id) => {
    if (!data.has(id)) data.set(id, { season: null, matches: null, table: null, players: null, at: {}, loading: {}, failed: {} });
    return data.get(id);
  };

  // ---------- loading ----------
  async function loadMatches(id, d) {
    const board = await getJson(`${FEED}/${id}/scoreboard`);
    d.season = board?.leagues?.[0]?.season?.year ?? d.season;
    // The day-by-day calendar is exact for every competition; the scores feed's own calendar only gives
    // rough round windows for cups and Europe, so it is the fallback.
    let exact = null;
    try { exact = matchDays(await getJson(`${CORE}/${id}/calendar/ondays`), new Date(), { before: 2, after: 4 }); } catch { /* fall back */ }
    const days = exact && (exact.next.length || exact.past.length) ? exact : matchDays(board, new Date(), { before: 2, after: 4 });
    const dates = [...days.next, ...days.past];
    const got = await Promise.allSettled(dates.map((date) => getJson(`${FEED}/${id}/scoreboard?dates=${date}`).then((j) => L.parseFeed(j, id))));
    if (dates.length && got.every((g) => g.status === 'rejected')) throw new Error('No match days loaded');
    const all = new Map();
    let current = [];
    try { current = L.parseFeed(board, id); } catch { /* the calendar was still usable */ }
    for (const m of [...current, ...got.flatMap((g) => (g.status === 'fulfilled' ? g.value : []))]) all.set(m.id, m);
    d.matches = [...all.values()];
  }

  async function loadTable(id, d) {
    d.table = parseTable(await getJson(`${SITE}/${id}/standings`));
    d.season = d.season ?? d.table.season;
  }

  async function loadPlayers(id, d) {
    if (d.season == null) { // the leaders are filed by season, which the scores or the table name
      try { await loadMatches(id, d); } catch { /* try the table */ }
      if (d.season == null) await loadTable(id, d);
      if (d.season == null) throw new Error('Season unknown');
    }
    const season = encodeURIComponent(d.season);
    // The feed answers 404 for a competition it keeps no player stats for: that is "none", not a failure.
    const lists = parseLeaders(await getJson(`${CORE}/${id}/seasons/${season}/types/1/leaders?limit=10`)
      .catch((e) => { if (e?.message === 'HTTP 404') return null; throw e; }));
    d.players = lists;
    // The lists name players only by number; look up the names not seen before, a few at a time.
    const missing = [...new Set(lists.flatMap((c) => c.rows.map((r) => r.athleteId)))].filter((a) => /^\d+$/.test(a) && !athletes[a]);
    let next = 0;
    const worker = async () => {
      while (next < missing.length) {
        const a = missing[next++];
        try {
          const who = parseAthlete(await getJson(`${CORE}/${id}/seasons/${season}/athletes/${a}`));
          if (who) athletes[a] = { name: who.name, short: who.short };
        } catch { /* shown as 'Unknown player'; asked again next time */ }
      }
    };
    await Promise.all(Array.from({ length: 6 }, worker));
    if (missing.length) store.set('athletes', athletes);
  }

  const LOAD = { matches: loadMatches, table: loadTable, players: loadPlayers };
  async function ensure(part, force = false) {
    const id = openId;
    if (!id) return;
    const d = entry(id);
    if (d.loading[part]) return;
    if (!force && !d.failed[part] && d.at[part] && Date.now() - d.at[part] < FRESH[part]) return;
    d.loading[part] = true;
    draw();
    try { await LOAD[part](id, d); d.failed[part] = false; d.at[part] = Date.now(); } catch { d.failed[part] = true; }
    d.loading[part] = false;
    if (openId === id) draw();
  }

  // ---------- drawing ----------
  const note = (text, part, busy) => {
    const again = part ? el('button', { className: 'link', textContent: busy ? 'Trying again' : 'Try again', ariaDisabled: String(Boolean(busy)), onclick: () => ensure(part, true) }) : null;
    if (again) again.dataset.focus = 'retry';
    return el('p', { className: 'foot' }, text, again);
  };
  // What to show for a part that has nothing yet, or a line above older data that could not be refreshed.
  const status = (d, part, what) => {
    const have = part === 'matches' ? d.matches : part === 'table' ? d.table : d.players;
    if (!have) return d.failed[part] ? note(`Couldn’t load the ${what}. `, part, d.loading[part]) : note(`Loading ${what}`);
    return d.failed[part] ? note(`Couldn’t refresh. Showing the ${what} loaded earlier. `, part, d.loading[part]) : null;
  };

  const dayTitle = (key) => {
    const [y, m, day] = key.split('-').map(Number);
    const date = new Date(y, m - 1, day);
    const diff = L.dayDiff(date, new Date());
    const named = diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : diff === -1 ? 'Yesterday' : '';
    const text = date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
    return named ? `${named} · ${text}` : text;
  };
  const byDay = (list) => {
    const days = new Map();
    for (const m of list) {
      const key = L.dayKey(new Date(m.kickoff));
      if (!days.has(key)) days.set(key, []);
      days.get(key).push(m);
    }
    return [...days].map(([key, ms]) => el('div', { className: 'day' }, el('h4', { textContent: dayTitle(key) }), el('div', { className: 'group' }, ...ms.map(row))));
  };

  function matchesPanel(d) {
    const line = status(d, 'matches', 'matches');
    if (!d.matches) return [line];
    const time = (m) => Date.parse(m.kickoff);
    const played = (m) => m.state === 'done' || (m.state === 'off' && time(m) < Date.now());
    const coming = d.matches.filter((m) => !played(m)).sort((a, b) => time(a) - time(b) || a.home.name.localeCompare(b.home.name));
    const results = d.matches.filter(played).sort((a, b) => time(b) - time(a) || a.home.name.localeCompare(b.home.name));
    if (!coming.length && !results.length) return [line, note('No matches are listed for this competition right now.')];
    return [line,
      coming.length ? el('section', {}, el('h3', { textContent: 'Fixtures' }), ...byDay(coming)) : null,
      results.length ? el('section', {}, el('h3', { textContent: 'Results' }), ...byDay(results)) : null];
  }

  function tablePanel(d) {
    const line = status(d, 'table', 'table');
    if (!d.table) return [line];
    if (!d.table.groups.length) return [line, note('This competition has no table.')];
    const notes = new Map();
    const groups = d.table.groups.map((g) => {
      const head = el('tr', {}, el('th', { scope: 'col', className: 'pos' }, el('span', { className: 'sr', textContent: 'Position' })),
        el('th', { scope: 'col', className: 'club-col', textContent: 'Team' }),
        ...TABLE_COLUMNS.map(([, short, long]) => el('th', { scope: 'col' }, el('span', { ariaHidden: 'true', textContent: short }), el('span', { className: 'sr', textContent: long }))));
      const rows = g.rows.map((r) => {
        if (r.note?.text && !notes.has(r.note.text)) notes.set(r.note.text, r.note.color);
        const pos = el('td', { className: 'pos', textContent: r.rank });
        if (r.note?.color) pos.style.boxShadow = `inset 3px 0 0 ${r.note.color}`;
        return el('tr', { className: favourites.has(r.team.id) ? 'mine' : '' }, pos,
          el('th', { scope: 'row', className: 'club-col' }, el('span', {}, crest({ ...r.team, color: '#8a8fa3' }, 24), el('span', { textContent: r.team.name }))),
          ...TABLE_COLUMNS.map(([key]) => el('td', { className: key === 'points' ? 'pts' : '', textContent: r[key] })));
      });
      return el('section', {}, d.table.groups.length > 1 ? el('h3', { textContent: g.name }) : null,
        el('div', { className: 'group' }, el('table', { className: 'standings' }, el('thead', {}, head), el('tbody', {}, ...rows))));
    });
    const key = notes.size ? el('p', { className: 'key' }, ...[...notes].flatMap(([text, color]) => {
      const chip = el('i', { className: 'chip' });
      chip.style.background = color || 'transparent';
      return [chip, text];
    })) : null;
    return [line, ...groups, key];
  }

  // Teams seen in this competition's table and matches, for the crest and name beside a player.
  function teamsOf(d) {
    const teams = new Map();
    for (const g of d.table?.groups ?? []) for (const r of g.rows) teams.set(r.team.id, { ...r.team, color: '#8a8fa3' });
    for (const m of d.matches ?? []) for (const t of [m.home, m.away]) if (!teams.has(t.id)) teams.set(t.id, t);
    return teams;
  }

  function playersPanel(d) {
    const line = status(d, 'players', 'player stats');
    if (!d.players) return [line];
    if (!d.players.length) return [line, note('No player stats are available for this competition yet.')];
    const picked = d.players.find((c) => c.key === category) ?? d.players[0];
    const chips = el('div', { className: 'chips', role: 'group', ariaLabel: 'Statistic' }, ...d.players.map((c) => {
      const b = el('button', { textContent: c.label, ariaPressed: String(c === picked), onclick: () => { category = c.key; draw(); } });
      b.dataset.focus = `cat-${c.key}`;
      return b;
    }));
    const teams = teamsOf(d);
    let place = 0;
    const rows = picked.rows.map((r, i) => {
      if (i === 0 || r.value !== picked.rows[i - 1].value) place = i + 1; // equal numbers share a place
      const who = athletes[r.athleteId];
      const team = teams.get(r.teamId) ?? { id: r.teamId, name: '', color: '#8a8fa3',
        logo: /^\d+$/.test(r.teamId) ? `https://a.espncdn.com/i/teamlogos/soccer/500/${r.teamId}.png` : '' };
      return el('li', { className: favourites.has(r.teamId) ? 'mine' : '' }, el('span', { className: 'pos', textContent: place }), crest(team, 24),
        el('span', { className: 'who' }, who?.name ?? 'Unknown player', el('small', { textContent: team.name })),
        el('b', { textContent: r.text }));
    });
    return [line, chips, el('ol', { className: 'leaders group', ariaLabel: picked.label }, ...rows)];
  }

  function draw() {
    if (!openId) return;
    const league = L.LEAGUES.find((l) => l.id === openId) ?? { id: openId, name: '' };
    const d = entry(openId);
    const now = JSON.stringify([openId, tab, category, d.matches, d.table, d.players, d.loading, d.failed, d.season, [...favourites],
      d.players?.flatMap((c) => c.rows.map((r) => athletes[r.athleteId]?.name))]);
    if (now === shows) return;
    shows = now;
    const top = dlg.scrollTop;
    const focus = document.activeElement?.dataset?.focus;
    const close = el('button', { textContent: '‹ Scores', ariaLabel: 'Back to scores', onclick: () => dlg.close() });
    close.dataset.focus = 'close';
    const tabs = el('div', { className: 'tabs', role: 'tablist', ariaLabel: league.name }, ...TABS.map(([id, text]) => {
      const b = el('button', { role: 'tab', id: `ltab-${id}`, textContent: text, ariaSelected: String(tab === id), tabIndex: tab === id ? 0 : -1, onclick: () => pick(id) });
      b.setAttribute('aria-controls', 'lpanel');
      b.dataset.focus = `ltab-${id}`;
      return b;
    }));
    tabs.onkeydown = (e) => {
      const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
      if (!step) return;
      const i = TABS.findIndex(([id]) => id === tab);
      pick(TABS[(i + step + TABS.length) % TABS.length][0]);
      dlg.querySelector(`#ltab-${tab}`).focus();
    };
    const body = tab === 'table' ? tablePanel(d) : tab === 'players' ? playersPanel(d) : matchesPanel(d);
    const panel = el('div', { id: 'lpanel', role: 'tabpanel', className: `panel ${tab}` }, ...body);
    panel.setAttribute('aria-labelledby', `ltab-${tab}`);
    const season = d.season ? `${d.season}–${String((Number(d.season) + 1) % 100).padStart(2, '0')} season` : '';
    dlg.replaceChildren(el('div', { className: 'bar' }, close),
      el('div', { className: 'league-head' }, leagueLogo(league, 44), el('div', {}, el('h1', { textContent: league.name }), el('p', { textContent: season }))),
      tabs, panel);
    dlg.scrollTop = top;
    if (focus) dlg.querySelector(`[data-focus="${focus}"]`)?.focus({ preventScroll: true });
  }

  function pick(id) {
    if (id === tab) return;
    tab = id;
    draw();
    const top = dlg.querySelector('#lpanel').offsetTop - dlg.querySelector('.tabs').offsetHeight;
    if (dlg.scrollTop > top) dlg.scrollTop = top;
    ensure(tab);
  }

  function open(id) {
    openId = id;
    tab = 'matches';
    category = null;
    shows = null;
    draw();
    dlg.showModal();
    dlg.focus({ preventScroll: true });
    dlg.scrollTop = 0;
    document.documentElement.style.overflow = 'hidden';
    ensure('matches');
  }
  dlg.addEventListener('close', () => {
    openId = null;
    if (!sheetOpen()) document.documentElement.style.overflow = '';
  });

  return {
    open,
    isOpen: () => Boolean(openId),
    redraw: () => { shows = null; draw(); },
    // Called when the app comes back to the front: fetch again whatever has gone stale.
    wake: () => { if (openId) ensure(tab); },
  };
}
