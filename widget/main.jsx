// Ninety Plus: the next matches of one team, as a ScriptWidget widget.
// Set the team in the widget's Settings (touch and hold it in ScriptWidget's list).

const FEED = 'https://site.api.espn.com/apis/site/v2/sports/soccer';
const LEAGUES = ['eng.1', 'esp.1', 'ita.1', 'ger.1', 'fra.1', 'uefa.champions'];
const HOUR = 3600000;

const dark = $device.isdarkmode();
const C = dark
  ? { bg: '#14131f', text: '#f4f0e6', dim: '#a5a1b8', warn: '#ffb938' }
  : { bg: '#f5f4f0', text: '#17161f', dim: '#62607a', warn: '#b45309' };

const size = String($getenv('widget-size') || '').toLowerCase();
const shape = size.indexOf('small') >= 0 ? 'small' : size.indexOf('large') >= 0 ? 'large' : 'medium';
const ROWS = { small: 1, medium: 4, large: 6 }[shape];

// "Atlético" and "atletico" should both find the team.
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

async function getJSON(url) {
  return JSON.parse(await fetch(url));
}

// Look the name up in each league's team list. An exact name wins over a partial one.
async function findTeam(name) {
  const want = plain(name);
  let partial = null, failures = 0;
  for (const league of LEAGUES) {
    let teams;
    try {
      const data = await getJSON(`${FEED}/${league}/teams`);
      teams = data.sports[0].leagues[0].teams.map((t) => t.team);
    } catch (e) { failures++; continue; }
    for (const t of teams) {
      const names = [t.displayName, t.shortDisplayName, t.name, t.abbreviation].map(plain).filter(Boolean);
      if (names.indexOf(want) >= 0) return { id: String(t.id), name: t.shortDisplayName || t.displayName };
      if (!partial && want.length >= 3 && names.some((n) => n.indexOf(want) >= 0)) {
        partial = { id: String(t.id), name: t.shortDisplayName || t.displayName };
      }
    }
  }
  if (!partial && failures) throw new Error('team lists unavailable');
  return partial;
}

function readMatches(data, teamId) {
  const out = [];
  for (const e of data.events || []) {
    const c = e.competitions && e.competitions[0];
    const type = (c && c.status && c.status.type) || {};
    const when = Date.parse(e.date);
    if (!c || !isFinite(when) || type.state === 'post') continue;
    if (/POSTPONED|CANCEL|ABANDON/.test(type.name || '')) continue;
    const us = c.competitors.find((t) => String(t.team.id) === teamId);
    const them = c.competitors.find((t) => String(t.team.id) !== teamId);
    if (!us || !them) continue;
    out.push({
      when,
      opponent: them.team.shortDisplayName || them.team.displayName || 'TBC',
      home: us.homeAway === 'home',
      competition: (e.league && (e.league.abbreviation || e.league.name)) || '',
      timeKnown: e.timeValid !== false,
    });
  }
  return out.sort((a, b) => a.when - b.when);
}

// Keep matches that have not finished: a match that kicked off under 2.5 hours ago may still be on.
const upcoming = (list, now) => list.filter((m) => m.when > now - 2.5 * HOUR);

function dayLabel(when, now) {
  const d = new Date(when), t = new Date(now);
  const days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / (24 * HOUR));
  if (days === 0) return 'Today';
  if (days === 1) return 'Tomorrow';
  return d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}
const timeLabel = (m) => (m.timeKnown ? new Date(m.when).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : 'Time to be confirmed');
const clock = (ms) => new Date(ms).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

async function load(now) {
  const query = String(($settings && $settings.team) || '').trim();
  if (!query) return { message: 'Choose a team', detail: 'In ScriptWidget, touch and hold this widget, choose Settings and type a team name.' };

  const savedTeam = $storage.getJSON('team');
  let team = savedTeam.query === plain(query) && savedTeam.id ? { id: savedTeam.id, name: savedTeam.name } : null;
  try {
    if (!team) {
      team = await findTeam(query);
      if (!team) return { message: `No team called "${query}"`, detail: 'Check the spelling in this widget\'s Settings. It covers the top leagues of England, Spain, Italy, Germany and France.' };
      $storage.setJSON('team', { query: plain(query), id: team.id, name: team.name });
    }
    const list = upcoming(readMatches(await getJSON(`${FEED}/all/teams/${team.id}/schedule?fixture=true`), team.id), now);
    $storage.setJSON('matches', { id: team.id, at: now, list: list.slice(0, 8) });
    return { team, list };
  } catch (e) {
    // Offline or the feed is down: fall back to the last list saved for this team, and say how old it is.
    const saved = $storage.getJSON('matches');
    if (team && saved.id === team.id && Array.isArray(saved.list)) return { team, list: upcoming(saved.list, now), staleAt: saved.at };
    return { message: 'Couldn\'t load matches', detail: 'The fixtures service didn\'t answer. The widget tries again by itself.' };
  }
}

const venue = (m) => (m.home ? 'home' : 'away');

function Message({ title, detail }) {
  return (
    <vstack padding="14" spacing="6" alignment="leading" frame="max,topLeading" background={C.bg}>
      <text font="headline" color={C.text}>{title}</text>
      <text font="caption" color={C.dim}>{detail}</text>
    </vstack>
  );
}

function Small({ team, list, note }) {
  const m = list[0];
  return (
    <vstack padding="14" spacing="2" alignment="leading" frame="max,topLeading" background={C.bg}>
      <text font="caption" fontWeight="semibold" color={C.dim}>{team.name} next</text>
      <text font="title3" fontWeight="bold" color={C.text}>{m.opponent}</text>
      <text font="caption" color={C.dim}>{venue(m)}{m.competition ? ` · ${m.competition}` : ''}</text>
      <spacer />
      <text font="subheadline" fontWeight="semibold" color={C.text}>{dayLabel(m.when, NOW)}</text>
      <text font="subheadline" color={C.text}>{timeLabel(m)}</text>
      {note ? <text font="caption2" color={C.warn}>{note}</text> : null}
    </vstack>
  );
}

function Rows({ team, list, note }) {
  return (
    <vstack padding="14" spacing={shape === 'large' ? 10 : 6} alignment="leading" frame="max,topLeading" background={C.bg}>
      <hstack>
        <text font="headline" color={C.text}>{team.name}</text>
        <spacer />
        <text font="caption" color={note ? C.warn : C.dim}>{note || 'Next matches'}</text>
      </hstack>
      {list.slice(0, ROWS).map((m) => (
        <hstack alignment="top">
          <vstack alignment="leading" spacing="1">
            <text font="subheadline" fontWeight="semibold" color={C.text}>{m.opponent} ({m.home ? 'H' : 'A'})</text>
            {shape === 'large' && m.competition ? <text font="caption2" color={C.dim}>{m.competition}</text> : null}
          </vstack>
          <spacer />
          <text font="subheadline" color={C.dim}>{dayLabel(m.when, NOW)}{m.timeKnown ? `, ${timeLabel(m)}` : ''}</text>
        </hstack>
      ))}
      <spacer />
    </vstack>
  );
}

const NOW = Date.now();
const result = await load(NOW);
let view;
if (result.message) {
  view = <Message title={result.message} detail={result.detail} />;
} else if (!result.list.length) {
  view = <Message title={result.team.name} detail={result.staleAt ? `No upcoming matches in the list saved ${clock(result.staleAt)}. Couldn't update.` : 'No upcoming matches are scheduled yet.'} />;
} else {
  const note = result.staleAt ? `Not updated since ${clock(result.staleAt)}` : '';
  view = shape === 'small' ? <Small team={result.team} list={result.list} note={note} /> : <Rows team={result.team} list={result.list} note={note} />;
}
$render(view);
