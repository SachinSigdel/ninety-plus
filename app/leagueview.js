// The competition screen: fixtures and results, the table, and player leaders.
import * as L from './logic.js';
import { parseTable, parseLeaders, parseAthlete, matchDays } from './league.js';

const SITE = 'https://site.api.espn.com/apis/v2/sports/soccer';
const CORE = 'https://sports.core.api.espn.com/v2/sports/soccer/leagues';
const TABS = [['matches', 'Matches'], ['table', 'Table'], ['players', 'Players']];
const FRESH = { matches: 60000, table: 300000, players: 600000 }; // how long each part is shown before it is fetched again
const FULL = 290000; // how often the list of match days is read again; in between, only days with a match on are
const TABLE_COLUMNS = [['played', 'P', 'Played'], ['won', 'W', 'Won'], ['drawn', 'D', 'Drawn'], ['lost', 'L', 'Lost'], ['goalDiff', 'GD', 'Goal difference'], ['points', 'Pts', 'Points']];

// deps: the pieces of app.js this screen shares with the others.
export function setupLeague({ el, FEED, store, getJson, row, crest, leagueLogo, favourites, follow, sheetOpen, onMatches }) {
  const dlg = document.getElementById('league');
  // league id -> what is known of it. pending: the request running for a part. failed: its last load did not (wholly)
  // succeed. partial: it is shown with something missing. byDate: the matches of each feed day in dates.
  const data = new Map();
  const athletes = store.get('athletes', {}); // athlete id -> { name, short }; names do not change, so they are kept
  let openId = null, opened = null, opener = null, tab = 'matches', category = null, shows = null, timer = null, soon = null;

  const entry = (id) => {
    if (!data.has(id)) {
      data.set(id, { season: null, matches: null, table: null, players: null, dates: null, byDate: new Map(), current: [], fullAt: 0,
        naming: false, at: {}, pending: {}, failed: {}, partial: {} });
    }
    return data.get(id);
  };

  // ---------- loading ----------
  async function loadMatches(id, d) {
    const full = !d.dates || Date.now() - d.fullAt >= FULL;
    const listed = new Set([...d.byDate.values()].flat().map((m) => m.id));
    if (full || d.current.some((m) => L.isActive(m) && !listed.has(m.id))) {
      const board = await getJson(`${FEED}/${id}/scoreboard`);
      d.season = board?.leagues?.[0]?.season?.year ?? d.season;
      try { d.current = L.parseFeed(board, id); } catch { d.current = []; /* the calendar was still usable */ }
      if (full) {
        // The day-by-day calendar is exact for every competition; the scores feed's own calendar only gives
        // rough round windows for cups and Europe, so it is the fallback.
        let exact = null;
        try { exact = matchDays(await getJson(`${CORE}/${id}/calendar/ondays`), new Date(), { before: 2, after: 4 }); } catch { /* fall back */ }
        const days = exact && (exact.next.length || exact.past.length) ? exact : matchDays(board, new Date(), { before: 2, after: 4 });
        d.dates = [...days.next, ...days.past];
        for (const date of [...d.byDate.keys()]) if (!d.dates.includes(date)) d.byDate.delete(date);
        d.fullAt = Date.now();
      }
    }
    // Between full loads only the days with a match in play or due, and those that did not load, are asked for.
    const ask = full ? d.dates : d.dates.filter((date) => !d.byDate.get(date) || d.byDate.get(date).some((m) => L.isActive(m)));
    const got = await Promise.allSettled(ask.map((date) => getJson(`${FEED}/${id}/scoreboard?dates=${date}`).then((j) => L.parseFeed(j, id))));
    got.forEach((g, i) => { if (g.status === 'fulfilled') d.byDate.set(ask[i], g.value); });
    if (d.dates.length && !d.byDate.size) throw new Error('No match days loaded');
    const all = new Map();
    for (const m of [...d.current, ...[...d.byDate.values()].flat()]) all.set(m.id, m);
    d.matches = [...all.values()];
    // A day that did not answer keeps what it had; one never loaded is missing from the list, which is said.
    d.partial.matches = d.dates.some((date) => !d.byDate.has(date));
    if (got.some((g) => g.status === 'rejected')) throw new Error('Some match days not loaded');
  }

  async function loadTable(id, d) {
    d.table = parseTable(await getJson(`${SITE}/${id}/standings`));
    d.season = d.season ?? d.table.season;
  }

  async function loadPlayers(id, d) {
    d.partial.players = false;
    // The table (one request) names the clubs and the season the leaders are filed under; failing that, the scores do.
    if (!d.table) await load(id, 'table');
    if (d.season == null) await (d.pending.matches ?? (d.matches ? null : load(id, 'matches')));
    if (d.season == null) throw new Error('Season unknown');
    const season = encodeURIComponent(d.season);
    // The feed answers 404 for a competition it keeps no player stats for: that is "none", not a failure.
    const lists = parseLeaders(await getJson(`${CORE}/${id}/seasons/${season}/types/1/leaders?limit=10`)
      .catch((e) => { if (e?.message === 'HTTP 404') return null; throw e; }));
    d.players = lists;
    // The lists name players only by number; look up the names not seen before, a few at a time.
    // The rankings are shown meanwhile, and each name as it arrives.
    const missing = [...new Set(lists.flatMap((c) => c.rows.map((r) => r.athleteId)))].filter((a) => /^\d+$/.test(a) && !athletes[a]);
    d.naming = missing.length > 0;
    if (openId === id) draw();
    let next = 0, lost = 0;
    const worker = async () => {
      while (next < missing.length) {
        const a = missing[next++];
        try {
          const who = parseAthlete(await getJson(`${CORE}/${id}/seasons/${season}/athletes/${a}`));
          if (who) { athletes[a] = { name: who.name, short: who.short }; later(); }
        } catch (e) { if (e?.message !== 'HTTP 404') lost += 1; /* a player the feed does not know stays 'Unknown player' */ }
      }
    };
    try { await Promise.all(Array.from({ length: 6 }, worker)); } finally { d.naming = false; }
    if (missing.length) store.set('athletes', athletes);
    d.partial.players = lost > 0;
    if (lost) throw new Error('Some names not loaded');
  }

  const LOAD = { matches: loadMatches, table: loadTable, players: loadPlayers };
  // Starts a part's load unless one is running, and returns the running one. It never rejects: the outcome is in failed.
  function load(id, part) {
    const d = entry(id);
    d.pending[part] ??= LOAD[part](id, d).then(() => { d.failed[part] = false; d.at[part] = Date.now(); }, () => { d.failed[part] = true; })
      .then(() => {
        d.pending[part] = null;
        if (part === 'matches') onMatches?.();
        if (openId === id) { draw(); schedule(); }
      });
    return d.pending[part];
  }
  function ensure(part, force = false) {
    const id = openId;
    if (!id) return;
    const d = entry(id);
    if (d.pending[part]) return;
    if (!force && !d.failed[part] && d.at[part] && Date.now() - d.at[part] < FRESH[part]) return;
    load(id, part);
    draw();
  }
  // While the screen is open the scores keep up as on the day screen: every 15 s with a match in play or due,
  // otherwise every five minutes and at the next kick-off. The tab on show is fetched again when it has gone stale.
  function schedule() {
    clearTimeout(timer);
    if (!openId || document.hidden) return;
    const d = entry(openId);
    const wait = d.failed.matches || d.failed[tab] ? 30000 : L.pollDelay(d.matches ?? []);
    timer = setTimeout(() => {
      if (!openId || document.hidden) return;
      ensure('matches', true);
      if (tab !== 'matches') ensure(tab);
      schedule();
    }, wait);
  }
  // Several names arriving together make one redraw.
  const later = () => { soon ??= setTimeout(() => { soon = null; draw(); }, 300); };

  // ---------- drawing ----------
  const note = (text, part, busy) => {
    const again = part ? el('button', { className: 'link', textContent: busy ? 'Trying again' : 'Try again', ariaDisabled: String(Boolean(busy)), onclick: () => ensure(part, true) }) : null;
    if (again) again.dataset.focus = 'retry';
    return el('p', { className: 'foot' }, text, again);
  };
  // What to show for a part that has nothing yet, or a line above older data that could not be refreshed.
  const status = (d, part, what) => {
    const have = part === 'matches' ? d.matches : part === 'table' ? d.table : d.players;
    if (!have) return d.failed[part] ? note(`Couldn’t load the ${what}. `, part, d.pending[part]) : note(`Loading ${what}`);
    if (!d.failed[part]) return null;
    const some = part === 'matches' ? 'Some match days couldn’t be loaded. ' : 'Some names couldn’t be loaded. ';
    return note(d.partial[part] ? some : `Couldn’t refresh. Showing the ${what} loaded earlier. `, part, d.pending[part]);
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
    const live = d.matches.filter((m) => m.state === 'live').sort((a, b) => time(a) - time(b) || a.home.name.localeCompare(b.home.name));
    const coming = d.matches.filter((m) => m.state !== 'live' && !played(m)).sort((a, b) => time(a) - time(b) || a.home.name.localeCompare(b.home.name));
    const results = d.matches.filter(played).sort((a, b) => time(b) - time(a) || a.home.name.localeCompare(b.home.name));
    if (!d.matches.length) return [line, note('No matches are listed for this competition right now.')];
    return [line,
      live.length ? el('section', {}, el('h3', { textContent: 'Live now' }), ...byDay(live)) : null,
      coming.length ? el('section', {}, el('h3', { textContent: 'Fixtures' }), ...byDay(coming)) : null,
      results.length ? el('section', {}, el('h3', { textContent: 'Results' }), ...byDay(results)) : null,
      note('Only the nearest match days are shown: four ahead and two back.')];
  }

  function tablePanel(d, league) {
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
        el('div', { className: 'group' }, el('table', { className: 'standings' },
          el('caption', { className: 'sr', textContent: d.table.groups.length > 1 ? g.name : `${league.name} table` }), el('thead', {}, head), el('tbody', {}, ...rows))));
    });
    // Each colour and its meaning are one piece, so a line never breaks between them.
    const key = notes.size ? el('p', { className: 'key zones' }, ...[...notes].map(([text, color]) => {
      const chip = el('i', { className: 'chip' });
      chip.style.background = color || 'transparent';
      return el('span', {}, chip, text);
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
        el('span', { className: 'who' }, who?.name ?? (d.naming ? 'Loading name' : 'Unknown player'), el('small', { textContent: team.name })),
        el('b', { textContent: r.text }));
    });
    return [line, chips, el('ol', { className: 'leaders group', role: 'list', ariaLabel: picked.label }, ...rows),
      note('The feed keeps no clean-sheet list; Saves is the goalkeeper figure it gives.')];
  }

  function draw() {
    if (!openId) return;
    // The competition is kept as it was when opened: unfollowing a team can take it off the list while it is on screen.
    opened = L.LEAGUES.find((l) => l.id === openId) ?? opened ?? { id: openId, name: '' };
    const league = opened;
    const d = entry(openId);
    const now = JSON.stringify([league, tab, category, d.matches, d.table, d.players, d.failed, d.partial, d.naming, d.season, [...favourites], follow.has(openId),
      TABS.map(([p]) => Boolean(d.failed[p] && d.pending[p])), L.dayKey(new Date()),
      d.players?.flatMap((c) => c.rows.map((r) => athletes[r.athleteId]?.name))]);
    if (now === shows) return;
    shows = now;
    const top = dlg.scrollTop;
    const along = dlg.querySelector('.chips')?.scrollLeft;
    const had = dlg.contains(document.activeElement) ? document.activeElement.dataset : {};
    const focus = had.focus ? `[data-focus="${had.focus}"]` : had.id ? `[data-id="${CSS.escape(had.id)}"]` : null;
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
    const body = tab === 'table' ? tablePanel(d, league) : tab === 'players' ? playersPanel(d) : matchesPanel(d);
    const panel = el('div', { id: 'lpanel', role: 'tabpanel', className: `panel ${tab}` }, ...body);
    panel.setAttribute('aria-labelledby', `ltab-${tab}`);
    const season = d.season ? `${d.season}–${String((Number(d.season) + 1) % 100).padStart(2, '0')} season` : '';
    dlg.ariaLabel = league.name || 'Competition';
    dlg.replaceChildren(el('div', { className: 'bar' }, close),
      el('div', { className: 'league-head' }, leagueLogo(league, 44), el('div', {}, el('h1', { textContent: league.name }), el('p', { textContent: season })),
        el('button', { className: 'star', ariaPressed: String(follow.has(openId)), ariaLabel: `Follow ${league.name}`,
          textContent: follow.has(openId) ? '★ Following' : '☆ Follow', onclick: () => follow.toggle(openId) })),
      tabs, panel);
    dlg.scrollTop = top;
    const chips = dlg.querySelector('.chips');
    if (chips && along) chips.scrollLeft = along; // the pressed statistic stays where it was tapped
    if (focus) dlg.querySelector(focus)?.focus({ preventScroll: true });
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
    opener = document.activeElement?.dataset?.id ?? null; // set when the heading or row had keyboard or screen-reader focus
    openId = id;
    opened = null;
    tab = 'matches';
    category = null;
    shows = null;
    draw();
    dlg.showModal();
    dlg.focus({ preventScroll: true });
    dlg.scrollTop = 0;
    document.documentElement.style.overflow = 'hidden';
    ensure('matches');
    schedule();
  }
  dlg.addEventListener('close', () => {
    openId = null;
    clearTimeout(timer);
    if (!sheetOpen()) document.documentElement.style.overflow = '';
    // The day list may have been redrawn meanwhile, which leaves the browser nothing to return focus to.
    if (opener) document.querySelector(`#list [data-id="${CSS.escape(opener)}"]`)?.focus({ preventScroll: true });
  });

  return {
    open,
    isOpen: () => Boolean(openId),
    redraw: () => { shows = null; draw(); },
    // Called when the app comes back to the front: fetch again whatever has gone stale.
    wake: () => { if (openId) { ensure('matches'); ensure(tab); schedule(); } },
    // For a match opened from here that the day screen does not hold: its latest copy, when its scores were
    // last read, and whether they may have moved on since.
    match: (id) => { for (const d of data.values()) { const m = d.matches?.find((x) => x.id === id); if (m) return m; } return null; },
    loadedAt: (id) => data.get(id)?.at.matches ?? null,
    late: (id) => { const d = data.get(id); return !d?.at.matches || Boolean(d.failed.matches) || Date.now() - d.at.matches > 90000; },
  };
}
