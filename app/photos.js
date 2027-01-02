// Player photos for the line-ups. The scores feed has a photo for only about 1 player in 20, so the
// rest are looked up by name at TheSportsDB (free key), slowly, one at a time, and remembered.
// No DOM. The network, the storage and the clock are passed in, so everything here can be tested.
//
// API
// ---
// createPhotos(options?) -> photos
//   options (all optional):
//     fetch       defaults to the browser's fetch
//     storage     { getItem, setItem }, defaults to localStorage. May be missing or broken (private
//                 mode, full disk): the photos then live in memory for this visit only.
//     now         () -> milliseconds, defaults to Date.now
//     setTimeout  defaults to the global one
//     gapMs       pause between two requests, default 5000. Measured on 2 Jan 2027: the free key
//                 blocked the whole connection (HTTP 429, "retry after 120 s") after 11-14 requests
//                 spaced 2.6-4 s apart, and never in 32 requests spaced 5-6 s apart.
//     pauseMs     rest after a failed request, default 130000 (the block lasts 120 s)
//     maxEntries  most players remembered, default 800 (about 60 KB of storage)
//     missDays    how long "no photo" is remembered before asking again, default 7
//
// photos.photoUrl(player, team, size?) -> string | null
//   Instant, never asks the network. The link to show for this player, or null when none is known
//   (yet). size is 'tiny' (100 px), 'small' (200 px, the default: right for a 40 pt avatar on a 3x
//   screen, which needs 120 px) or 'medium' (350 px).
//   player = { id, name, headshot? }   id and name as in match.js. headshot is the feed's own
//            athlete.headshot.href when it has one; it is used first and needs no lookup.
//   team   = { id, name, names? }      the club as the feed names it; names is an optional list of
//            other spellings. Not needed for an answer already remembered, so it may be left out here.
//
// photos.request(players, team, onNew?) -> number
//   Queues a lookup for every player of `team` who has no photo and no recent "no photo" on record,
//   and returns how many lookups were added. Put the players you want first at the front (starters
//   before the bench). onNew(playerId) is called, one player at a time and never during request()
//   itself, each time a photo turns up; call photoUrl again for that player then. A squad of 20
//   fills in over roughly two minutes the first time and is instant ever after.
//   Asking again for a player already in the queue adds nothing but does add the onNew.
//
// photos.clear()    drops everything still queued (call it when the match screen closes)
// photos.pending()  how many lookups are still queued
//
// Nothing here throws, whatever the network, the storage or the arguments do.
//
// Which photo is trusted
// ----------------------
// The free key answers a name search with ONE player, its best guess, which is often somebody else
// ("Rodri" gives a retired Gabino Rodríguez, "Jocelin Ta Bi" gives Jocelin Behiratche of Slovácko).
// An answer is used only if it is a football player with a picture, the name agrees (sameName), and
//   - his club there is this club (sameClub: same name, or its U21 / B side), or
//   - a second request for his full record shows the feed's own player id. This rescues players
//     whose club is out of date there, or spelled differently.
// A one-word name matched to a longer one ('Gabriel' / 'Gabriel Jesus') always needs the second
// request, same club or not: two team-mates can share a first name.
// A player with no id ('' or missing) gets no lookup and no photo.
// Otherwise it is "no photo", remembered for a week for that player at that club.
// A photo, once found, is kept for good under the feed's player id (it is the same person wherever
// he plays next). Failed requests (offline, blocked) are never remembered as "no photo".
//
// Also exported for tests: plainName, sameName, sameClub.

const API = 'https://www.thesportsdb.com/api/v1/json/123/';
const IMAGES = 'https://r2.thesportsdb.com/images/media/player/';   // only links under here are kept
const PATH = /^[a-z]+\/[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(png|jpg|jpeg)$/;   // 'cutout/abc123.png'
const FEED_SHOTS = 'https://a.espncdn.com/i/headshots/soccer/players/full/';
const STORE_KEY = 'matchday.photos.v1';
const DAY = 86400000;
const SUFFIX = { tiny: '/tiny', small: '/small', medium: '/medium' };
const FEED_PX = { tiny: 100, small: 120, medium: 240 };
const sizeOf = (size) => (size === 'tiny' || size === 'medium' ? size : 'small');
// A player without an id of his own ('' is what match.js gives when the feed has none) is never looked
// up or stored: everybody without an id would otherwise share one photo.
const idOf = (player) => (player && player.id != null && (typeof player.id === 'string' || typeof player.id === 'number') ? String(player.id).trim() : '');

// Letters that do not split into letter + accent.
const ODD = { 'ø': 'o', 'ł': 'l', 'đ': 'd', 'ð': 'd', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ı': 'i', 'þ': 'th' };

// 'Enzo Le Fée' -> 'enzo le fee', "Luke O'Nien" -> 'luke o nien', 'Kim Min-Jae' -> 'kim min jae'
export function plainName(s) {
  try {
    return String(s == null ? '' : s)
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[øłđðßæœıþ]/g, (c) => ODD[c])
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  } catch (e) {
    return '';
  }
}

function words(s) {
  const p = plainName(s);
  return p ? p.split(' ') : [];
}

function within(a, b) {   // every word of a is a word of b
  return a.every((w) => b.indexOf(w) !== -1);
}

// Do the feed's name and the other site's name mean the same player?
// Yes when the words are the same in any order ('Kim Min-Jae' / 'Min-jae Kim'), when one name is
// the other with words left out ('Gabriel Magalhães' / 'Gabriel', 'Jenson Arron Jones' / 'Jenson
// Jones'), or when the last word matches and the first words start alike ('Dan' / 'Danny Ballard').
// 'Nico Williams' and 'Iñaki Williams' are different; so are 'Pedri' and 'Pedrinho'.
export function sameName(a, b) {
  const x = words(a), y = words(b);
  if (!x.length || !y.length) return false;
  if (within(x, y) || within(y, x)) return true;
  if (x.length < 2 || y.length < 2) return false;
  if (x[x.length - 1] !== y[y.length - 1]) return false;
  const f = x[0], g = y[0];
  return f.length >= 3 && g.length >= 3 && (f.indexOf(g) === 0 || g.indexOf(f) === 0);
}

// One of the two names is a single word and the other has more: 'Gabriel' / 'Gabriel Magalhães', but
// also 'Gabriel' / 'Gabriel Jesus'. Too little to go on without the feed's id.
function loose(a, b) {
  const x = words(a), y = words(b);
  return x.length !== y.length && (x.length === 1 || y.length === 1);
}

// Club words that carry no meaning ('Sunderland AFC' is 'Sunderland').
const CLUB_NOISE = ['fc', 'cf', 'afc', 'ac', 'as', 'sc', 'ssc', 'rc', 'cd', 'ud', 'sv', 'vfl', 'vfb', 'tsg', 'club', 'de'];
// What may follow a club's name for its own young or second team.
const YOUTH = /^(u ?\d\d|b|ii|2|reserves|youth|academy|primavera|juvenil|castilla)$/;

function clubWords(s) {
  return words(s).filter((w) => CLUB_NOISE.indexOf(w) === -1);
}

// Is `theirs` (the other site's club name) this club, or its U21 / B side?
// team = { name, names? }. 'Manchester United U21' is Manchester United; 'Manchester City' is not,
// and neither is 'Inter Milan' for 'Milan'.
export function sameClub(theirs, team) {
  const t = clubWords(theirs);
  if (!t.length || !team) return false;
  const ours = [team.name].concat(Array.isArray(team.names) ? team.names : []);
  for (let i = 0; i < ours.length; i++) {
    const o = clubWords(ours[i]);
    if (!o.length || o.length > t.length) continue;
    if (o.join(' ') !== t.slice(0, o.length).join(' ')) continue;
    const rest = t.slice(o.length).join(' ');
    if (rest === '' || YOUTH.test(rest)) return true;
  }
  return false;
}

// The part of a picture link worth keeping ('cutout/abc123.png'), or '' if it is not one of theirs.
// The cut-out (no background) is preferred, then the plain portrait.
function imagePath(rec) {
  const links = [rec && rec.strCutout, rec && rec.strThumb];
  for (let i = 0; i < links.length; i++) {
    const u = links[i];
    if (typeof u === 'string' && u.indexOf(IMAGES) === 0 && PATH.test(u.slice(IMAGES.length))) {
      return u.slice(IMAGES.length);
    }
  }
  return '';
}

function feedShot(player, size) {
  const h = player && player.headshot;
  const id = idOf(player);
  if (typeof h !== 'string' || h.indexOf(FEED_SHOTS) !== 0 || !/^\d+$/.test(id)) return null;
  const px = FEED_PX[sizeOf(size)];
  return 'https://a.espncdn.com/combiner/i?img=/i/headshots/soccer/players/full/' + id + '.png&w=' + px + '&h=' + px;
}

export function createPhotos(options) {
  const o = options || {};
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const later = typeof o.setTimeout === 'function' ? o.setTimeout : (fn, ms) => setTimeout(fn, ms);
  const gapMs = o.gapMs >= 0 ? o.gapMs : 5000;
  const pauseMs = o.pauseMs >= 0 ? o.pauseMs : 130000;
  const maxEntries = o.maxEntries > 0 ? o.maxEntries : 800;
  const missDays = o.missDays > 0 ? o.missDays : 7;

  function doFetch(url) {
    const f = typeof o.fetch === 'function' ? o.fetch : (typeof fetch === 'function' ? fetch : null);
    if (!f) return Promise.reject(new Error('no fetch'));
    // Nothing about the user goes along: no cookies, no page address.
    return Promise.resolve(f(url, { credentials: 'omit', referrerPolicy: 'no-referrer' })).then((r) => {
      if (!r || !r.ok) throw new Error('http ' + (r && r.status));
      return r.json();
    });
  }

  function storage() {
    try {
      return o.storage || (typeof localStorage !== 'undefined' ? localStorage : null);
    } catch (e) {
      return null;
    }
  }

  // Remembered answers: player id -> [path, day] for a photo, [0, day, teamId] for "no photo".
  let known = Object.create(null);
  try {
    const raw = storage() && storage().getItem(STORE_KEY);
    const saved = raw ? JSON.parse(raw) : null;
    if (saved && saved.v === 1 && saved.p && typeof saved.p === 'object') {
      Object.keys(saved.p).forEach((id) => {
        const e = saved.p[id];
        if (Array.isArray(e) && (e[0] === 0 || typeof e[0] === 'string') && typeof e[1] === 'number') known[id] = e;
      });
    }
  } catch (e) {
    known = Object.create(null);
  }

  const today = () => Math.floor(now() / DAY);

  function save() {
    try {
      const ids = Object.keys(known);
      if (ids.length > maxEntries) {
        // Too many: forget the "no photo" notes first, then the oldest photos, down to nine tenths.
        ids.sort((a, b) => (known[a][0] === 0 ? 0 : 1) - (known[b][0] === 0 ? 0 : 1) || known[a][1] - known[b][1]);
        ids.slice(0, ids.length - Math.floor(maxEntries * 0.9)).forEach((id) => { delete known[id]; });
      }
      const s = storage();
      if (s) s.setItem(STORE_KEY, JSON.stringify({ v: 1, p: known }));
    } catch (e) { /* storage full or switched off: carry on in memory */ }
  }

  function remembered(id) {   // the stored path, or ''
    const e = known[id];
    return e && typeof e[0] === 'string' && PATH.test(e[0]) ? e[0] : '';
  }

  function recentMiss(id, teamId) {
    const e = known[id];
    return !!e && e[0] === 0 && e[2] === teamId && today() - e[1] < missDays && today() >= e[1];
  }

  function photoUrl(player, team, size) {
    try {
      const id = idOf(player);
      if (!id) return null;
      const own = feedShot(player, size);
      if (own) return own;
      const path = remembered(id);
      return path ? IMAGES + path + SUFFIX[sizeOf(size)] : null;
    } catch (e) {
      return null;
    }
  }

  // The queue. One job per player; one request at a time, gapMs apart.
  let queue = [];
  let busy = false;      // a timer or a request is outstanding
  let nextAt = 0;        // earliest time for the next request

  function tell(job) {
    job.calls.forEach((fn) => {
      try { fn(job.id); } catch (e) { /* the caller's trouble */ }
    });
  }

  function finish(job, path) {
    known[job.id] = path ? [path, today()] : [0, today(), job.teamId];
    save();
    const i = queue.indexOf(job);
    if (i !== -1) queue.splice(i, 1);
    if (path) tell(job);
  }

  // One request for one job. Resolves when the job has moved on; rejects if the request failed.
  function step(job) {
    if (job.check) {
      // Second request: his full record, to see whether it carries the feed's id for this player.
      return doFetch(API + 'lookupplayer.php?id=' + encodeURIComponent(job.check.id)).then((d) => {
        if (!d || typeof d !== 'object' || !('players' in d)) throw new Error('not an answer');
      const rec = Array.isArray(d.players) ? d.players[0] : null;
        const ok = rec && rec.idESPN != null && /^\d+$/.test(job.id) && String(rec.idESPN).trim() === job.id && rec.strSport === 'Soccer';
        finish(job, ok ? (imagePath(rec) || job.check.path) : '');
      });
    }
    return doFetch(API + 'searchplayers.php?p=' + encodeURIComponent(job.name)).then((d) => {
      // "Nobody by that name" is { player: null }. Anything without that key is not an answer at all
      // (an error page that happens to be JSON) and must not be remembered as "no photo".
      if (!d || typeof d !== 'object' || !('player' in d)) throw new Error('not an answer');
      const list = Array.isArray(d.player) ? d.player : [];
      let doubt = null;
      for (let i = 0; i < list.length; i++) {
        const rec = list[i];
        if (!rec || rec.strSport !== 'Soccer' || !sameName(job.name, rec.strPlayer)) continue;
        const path = imagePath(rec);
        if (!path) continue;
        // A one-word name against a longer one ('Gabriel' / 'Gabriel Jesus', both at Arsenal, are two
        // people) is not settled by the club: it goes to the id check like a stranger.
        if (sameClub(rec.strTeam, job.team) && !loose(job.name, rec.strPlayer)) return finish(job, path);
        if (!doubt && /^\d+$/.test(String(rec.idPlayer || ''))) doubt = { id: String(rec.idPlayer), path };
      }
      if (doubt) job.check = doubt;   // right name, other club: ask for his record next turn
      else finish(job, '');
    });
  }

  function run() {
    const job = queue[0];
    if (!job) { busy = false; return; }
    let p;
    try { p = step(job); } catch (e) { p = Promise.reject(e); }
    p.then(() => {
      nextAt = now() + gapMs;
    }, () => {
      // Offline, blocked, or nonsense back. Nothing is remembered. One more go after a rest, then
      // the job is dropped; the next request() for this player will queue it afresh.
      job.tries += 1;
      if (job.tries >= 2) {
        const i = queue.indexOf(job);
        if (i !== -1) queue.splice(i, 1);
      }
      nextAt = now() + pauseMs;
    }).then(pump0, pump0);
  }

  function pump0() { busy = false; pump(); }

  function pump() {
    if (busy || !queue.length) return;
    busy = true;
    try {
      later(run, Math.max(0, nextAt - now()));
    } catch (e) {
      busy = false;
    }
  }

  function request(players, team, onNew) {
    let added = 0;
    try {
      if (!Array.isArray(players) || !team || team.id == null || !plainName(team.name)) return 0;
      const teamId = String(team.id);
      const club = { name: team.name, names: team.names };
      players.forEach((pl) => {
        const id = idOf(pl);
        if (!id || !plainName(pl.name)) return;
        if (feedShot(pl) || remembered(id) || recentMiss(id, teamId)) return;
        let job = null;
        for (let i = 0; i < queue.length; i++) if (queue[i].id === id) job = queue[i];
        if (!job) {
          job = { id, name: String(pl.name), team: club, teamId, calls: [], tries: 0, check: null };
          queue.push(job);
          added += 1;
        }
        if (typeof onNew === 'function' && job.calls.indexOf(onNew) === -1) job.calls.push(onNew);
      });
      pump();
    } catch (e) { /* never throws */ }
    return added;
  }

  return {
    photoUrl,
    request,
    clear() { queue = []; },
    pending() { return queue.length; },
  };
}
