import test from 'node:test';
import assert from 'node:assert/strict';
import { createPhotos, plainName, sameName, sameClub } from '../app/photos.js';

const IMG = 'https://r2.thesportsdb.com/images/media/player/';
const DAY = 86400000;
const UNITED = { id: '360', name: 'Manchester United' };
const SUNDERLAND = { id: '366', name: 'Sunderland' };

// Answers shaped like the real ones (searchplayers.php gives one player on the free key).
const rec = (name, team, extra = {}) => ({
  idPlayer: '34145673', strPlayer: name, strTeam: team, strSport: 'Soccer',
  strThumb: IMG + 'thumb/t' + name.length + '.jpg', strCutout: IMG + 'cutout/c' + name.length + '.png', ...extra,
});

// A world with a hand-cranked clock: timers run only inside drain().
function world(answers, opts = {}) {
  const w = { t: 1_800_000_000_000, timers: [], urls: [], times: [], store: new Map() };
  w.storage = opts.storage || {
    getItem: (k) => (w.store.has(k) ? w.store.get(k) : null),
    setItem: (k, v) => { w.store.set(k, String(v)); },
  };
  w.fetch = async (url, init) => {
    w.urls.push(url); w.times.push(w.t); w.init = init;
    const q = decodeURIComponent(url.split('=').pop());
    const a = typeof answers === 'function' ? answers(q, url) : answers[q];
    if (a === 'down') throw new TypeError('Load failed');
    if (a === 429) return { ok: false, status: 429, json: async () => { throw new Error('not json'); } };
    const body = url.includes('lookupplayer') ? { players: a ? [a] : null } : { player: a ? [a] : null };
    return { ok: true, status: 200, json: async () => body };
  };
  w.make = (more = {}) => createPhotos({
    fetch: w.fetch, storage: w.storage, now: () => w.t,
    setTimeout: (fn, ms) => { w.timers.push({ at: w.t + ms, fn }); }, ...more,
  });
  // Runs timers in time order until none are left (or `limit` have run).
  w.drain = async (limit = 500) => {
    for (let n = 0; n < limit && w.timers.length; n++) {
      w.timers.sort((a, b) => a.at - b.at);
      const x = w.timers.shift();
      w.t = Math.max(w.t, x.at);
      x.fn();
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
  };
  return w;
}

test('plainName strips accents, case and punctuation', () => {
  assert.equal(plainName('Enzo Le Fée'), 'enzo le fee');
  assert.equal(plainName("Luke O'Nien"), 'luke o nien');
  assert.equal(plainName('Kim Min-Jae'), 'kim min jae');
  assert.equal(plainName('Martin Ødegaard'), 'martin odegaard');
  assert.equal(plainName('Benjamin Šeško'), 'benjamin sesko');
  assert.equal(plainName(null), '');
  assert.equal(plainName(undefined), '');
});

test('sameName accepts the same person written differently', () => {
  assert.ok(sameName('Lucas Hernández', 'Lucas Hernandez'));
  assert.ok(sameName('Kim Min-Jae', 'Min-jae Kim'));
  assert.ok(sameName('Gabriel Magalhães', 'Gabriel'));
  assert.ok(sameName('Jenson Arron Jones', 'Jenson Jones'));
  assert.ok(sameName('Dan Ballard', 'Danny Ballard'));
});

test('sameName rejects the wrong people the search really returned', () => {
  assert.equal(sameName('Jocelin Ta Bi', 'Jocelin Behiratche'), false);
  assert.equal(sameName('Rodri', 'Gabino Rodríguez Rodríguez'), false);
  assert.equal(sameName('Pedri', 'Pedrinho'), false);
  assert.equal(sameName('Daniel Armer', 'Pablo Armero'), false);
  assert.equal(sameName('Gabriel Magalhães', 'Gabriel Agbonlahor'), false);
  assert.equal(sameName('Nico Williams', 'Iñaki Williams'), false);
  assert.equal(sameName('', 'Luke Shaw'), false);
  assert.equal(sameName('Luke Shaw', null), false);
});

test('sameClub: the club itself or its young side, nothing else', () => {
  assert.ok(sameClub('Manchester United', UNITED));
  assert.ok(sameClub('Manchester United U21', UNITED));
  assert.ok(sameClub('Sunderland AFC', SUNDERLAND));
  assert.ok(sameClub('Barcelona B', { name: 'FC Barcelona' }));
  assert.ok(sameClub('Inter Milan', { name: 'Internazionale', names: ['Inter Milan'] }));
  assert.equal(sameClub('Manchester City', UNITED), false);
  assert.equal(sameClub('Inter Milan', { name: 'AC Milan' }), false);
  assert.equal(sameClub('Real Sociedad', { name: 'Real Madrid' }), false);
  assert.equal(sameClub('_Retired-Soccer', SUNDERLAND), false);
  assert.equal(sameClub('', UNITED), false);
  assert.equal(sameClub('Manchester United', null), false);
});

test('a found photo: callback, link in three sizes, one polite request', async () => {
  const w = world({ 'Luke Shaw': rec('Luke Shaw', 'Manchester United') });
  const photos = w.make();
  const shaw = { id: '167127', name: 'Luke Shaw' };
  assert.equal(photos.photoUrl(shaw, UNITED), null);
  const seen = [];
  assert.equal(photos.request([shaw], UNITED, (id) => seen.push(id)), 1);
  assert.deepEqual(seen, [], 'never called during request()');
  assert.equal(photos.pending(), 1);
  await w.drain();
  assert.deepEqual(seen, ['167127']);
  assert.equal(photos.pending(), 0);
  assert.equal(photos.photoUrl(shaw, UNITED), IMG + 'cutout/c9.png/small');
  assert.equal(photos.photoUrl(shaw, UNITED, 'tiny'), IMG + 'cutout/c9.png/tiny');
  assert.equal(photos.photoUrl(shaw, UNITED, 'medium'), IMG + 'cutout/c9.png/medium');
  assert.equal(photos.photoUrl(shaw), IMG + 'cutout/c9.png/small', 'team not needed once known');
  assert.deepEqual(w.urls, ['https://www.thesportsdb.com/api/v1/json/123/searchplayers.php?p=Luke%20Shaw']);
  assert.deepEqual(w.init, { credentials: 'omit', referrerPolicy: 'no-referrer' });
});

test('the portrait is used when there is no cut-out; links from elsewhere are refused', async () => {
  const w = world({
    'Luke Shaw': rec('Luke Shaw', 'Manchester United', { strCutout: null }),
    'Harry Maguire': rec('Harry Maguire', 'Manchester United', { strCutout: 'https://evil.example/x.png', strThumb: 'javascript:alert(1)' }),
  });
  const photos = w.make();
  photos.request([{ id: '1', name: 'Luke Shaw' }, { id: '2', name: 'Harry Maguire' }], UNITED);
  await w.drain();
  assert.equal(photos.photoUrl({ id: '1' }), IMG + 'thumb/t9.jpg/small');
  assert.equal(photos.photoUrl({ id: '2' }), null);
});

test('requests are spaced by the gap', async () => {
  const names = ['Luke Shaw', 'Harry Maguire', 'Diogo Dalot', 'Amad Diallo'];
  const w = world((q) => rec(q, 'Manchester United'));
  const photos = w.make();
  assert.equal(photos.request(names.map((name, i) => ({ id: String(i + 1), name })), UNITED), 4);
  await w.drain();
  assert.equal(w.urls.length, 4);
  assert.deepEqual(w.times.map((t) => t - w.times[0]), [0, 5000, 10000, 15000]);
  const w2 = world((q) => rec(q, 'Manchester United'));
  w2.make({ gapMs: 2500 }).request(names.map((name, i) => ({ id: String(i + 1), name })), UNITED);
  await w2.drain();
  assert.deepEqual(w2.times.map((t) => t - w2.times[0]), [0, 2500, 5000, 7500]);
});

test('wrong person, other sport, no picture, nobody: all "no photo", no callback', async () => {
  const w = world({
    'Jocelin Ta Bi': rec('Jocelin Behiratche', 'Slovácko'),
    'Tymur Tutierov': rec('Tymur Tutierov', '_Retired-Soccer', { strThumb: '', strCutout: '' }),
    'Felix Scott': rec('Felix Scott', 'Sunderland', { strSport: 'Rugby' }),
    'Tom Proctor': null,
  });
  const photos = w.make();
  const squad = [['1', 'Jocelin Ta Bi'], ['2', 'Tymur Tutierov'], ['3', 'Felix Scott'], ['4', 'Tom Proctor']].map(([id, name]) => ({ id, name }));
  const seen = [];
  photos.request(squad, SUNDERLAND, (id) => seen.push(id));
  await w.drain();
  assert.deepEqual(seen, []);
  assert.equal(w.urls.length, 4, 'no second request for any of them');
  squad.forEach((p) => assert.equal(photos.photoUrl(p, SUNDERLAND), null));
});

test('a miss is remembered for a week, for that club only, and survives a reload', async () => {
  const w = world({ 'Tom Proctor': null });
  const proctor = { id: '3111010', name: 'Tom Proctor' };
  w.make().request([proctor], SUNDERLAND);
  await w.drain();
  assert.equal(w.urls.length, 1);
  const again = w.make();   // a new visit, same storage
  assert.equal(again.request([proctor], SUNDERLAND), 0);
  w.t += 6 * DAY;
  assert.equal(again.request([proctor], SUNDERLAND), 0);
  assert.equal(again.request([proctor], { id: '999', name: 'England' }), 1, 'another team asks afresh');
  again.clear();
  w.t += 2 * DAY;
  assert.equal(again.request([proctor], SUNDERLAND), 1, 'asked again after a week');
});

test('a hit is kept for good and survives a reload without any request', async () => {
  const w = world({ 'Luke Shaw': rec('Luke Shaw', 'Manchester United') });
  const shaw = { id: 167127, name: 'Luke Shaw' };   // a number id works too
  w.make().request([shaw], UNITED);
  await w.drain();
  w.t += 400 * DAY;
  const again = w.make();
  assert.equal(again.photoUrl(shaw, UNITED), IMG + 'cutout/c9.png/small');
  assert.equal(again.request([shaw], UNITED), 0);
  assert.equal(again.request([shaw], { id: '1', name: 'England' }), 0, 'same person in another shirt');
  assert.equal(w.urls.length, 1);
});

test('right name at another club: one more request, trusted only with the feed id', async () => {
  const stale = rec('Jasper Samooja', 'HJK Helsinki', { idPlayer: '777' });
  const w = world((q, url) => {
    if (url.includes('lookupplayer')) return q === '777' ? { ...stale, idESPN: '555' } : { ...rec('Danilo', 'Flamengo'), idESPN: '42' };
    return q === 'Danilo' ? rec('Danilo', 'Flamengo', { idPlayer: '888' }) : stale;
  });
  const photos = w.make();
  const seen = [];
  photos.request([{ id: '555', name: 'Jasper Samooja' }, { id: '600', name: 'Danilo' }], { id: '113', name: 'Lecce' }, (id) => seen.push(id));
  await w.drain();
  assert.deepEqual(w.urls.map((u) => u.split('/').pop()), [
    'searchplayers.php?p=Jasper%20Samooja', 'lookupplayer.php?id=777', 'searchplayers.php?p=Danilo', 'lookupplayer.php?id=888',
  ]);
  assert.deepEqual(w.times.map((t) => t - w.times[0]), [0, 5000, 10000, 15000], 'the second request waits its turn too');
  assert.deepEqual(seen, ['555']);
  assert.ok(photos.photoUrl({ id: '555' }));
  assert.equal(photos.photoUrl({ id: '600' }), null, 'the Flamengo Danilo is somebody else');
});

test('a blocked or failed request rests, retries once, and is never remembered as a miss', async () => {
  let calls = 0;
  const w = world(() => { calls += 1; return calls === 1 ? 429 : rec('Luke Shaw', 'Manchester United'); });
  const photos = w.make();
  const shaw = { id: '1', name: 'Luke Shaw' };
  photos.request([shaw], UNITED);
  await w.drain();
  assert.deepEqual(w.times.map((t) => t - w.times[0]), [0, 130000]);
  assert.ok(photos.photoUrl(shaw, UNITED));

  const off = world(() => 'down');
  const p2 = off.make();
  const seen = [];
  p2.request([shaw, { id: '2', name: 'Harry Maguire' }], UNITED, (id) => seen.push(id));
  await off.drain();
  assert.equal(off.urls.length, 4, 'two tries each, then dropped');
  assert.equal(p2.pending(), 0);
  assert.deepEqual(seen, []);
  assert.equal(off.store.size, 0, 'nothing written');
  assert.equal(p2.request([shaw], UNITED), 1, 'queued afresh next time');
});

test('the feed\'s own headshot wins and needs no lookup', () => {
  const w = world({});
  const photos = w.make();
  const roefs = { id: '301449', name: 'Robin Roefs', headshot: 'https://a.espncdn.com/i/headshots/soccer/players/full/301449.png' };
  assert.equal(photos.photoUrl(roefs, SUNDERLAND), 'https://a.espncdn.com/combiner/i?img=/i/headshots/soccer/players/full/301449.png&w=120&h=120');
  assert.equal(photos.photoUrl(roefs, SUNDERLAND, 'tiny'), 'https://a.espncdn.com/combiner/i?img=/i/headshots/soccer/players/full/301449.png&w=100&h=100');
  assert.equal(photos.request([roefs], SUNDERLAND), 0);
  assert.equal(photos.photoUrl({ id: '1', name: 'X', headshot: 'https://evil.example/1.png' }, SUNDERLAND), null);
  assert.equal(w.timers.length, 0);
});

test('duplicates are queued once; clear() empties the queue', async () => {
  const w = world((q) => rec(q, 'Manchester United'));
  const photos = w.make();
  const shaw = { id: '1', name: 'Luke Shaw' };
  const a = [], b = [];
  assert.equal(photos.request([shaw, shaw], UNITED, (id) => a.push(id)), 1);
  assert.equal(photos.request([shaw], UNITED, (id) => b.push(id)), 0);
  await w.drain();
  assert.equal(w.urls.length, 1);
  assert.deepEqual([a, b], [['1'], ['1']], 'both callers hear about it');

  photos.request([{ id: '2', name: 'Harry Maguire' }, { id: '3', name: 'Diogo Dalot' }], UNITED);
  photos.clear();
  assert.equal(photos.pending(), 0);
  await w.drain();
  assert.equal(w.urls.length, 1, 'nothing more was asked');
});

test('the cache is capped: misses go first, then the oldest photos', async () => {
  const w = world((q) => (q.startsWith('Miss') ? null : rec(q, 'Manchester United', { strCutout: IMG + 'cutout/' + q.replace(' ', '') + '.png' })));
  const photos = w.make({ maxEntries: 10, gapMs: 0 });
  const squad = [];
  for (let i = 0; i < 6; i++) squad.push({ id: 'm' + i, name: 'Miss ' + i });
  for (let i = 0; i < 12; i++) squad.push({ id: 'h' + i, name: 'Hit ' + i });
  photos.request(squad, UNITED);
  await w.drain();
  const saved = JSON.parse(w.store.get('matchday.photos.v1'));
  const ids = Object.keys(saved.p);
  assert.ok(ids.length <= 10, `${ids.length} kept`);
  assert.ok(ids.every((id) => id.startsWith('h')), 'no misses left');
  assert.ok(photos.photoUrl({ id: 'h11' }), 'the newest photo is still there');
});

test('never throws: broken storage, garbage storage, garbage arguments, a throwing callback', async () => {
  const boom = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('full'); } };
  const w = world({ 'Luke Shaw': rec('Luke Shaw', 'Manchester United') }, { storage: boom });
  const photos = w.make();
  const shaw = { id: '1', name: 'Luke Shaw' };
  photos.request([shaw], UNITED, () => { throw new Error('ui bug'); });
  await w.drain();
  assert.ok(photos.photoUrl(shaw, UNITED), 'still works in memory');

  for (const junk of ['not json', '{"v":1,"p":[1,2]}', '{"v":1,"p":{"1":"x","2":[5,1],"3":["../../evil",1]}}', 'null']) {
    const g = world({});
    g.store.set('matchday.photos.v1', junk);
    const p = g.make();
    ['1', '2', '3'].forEach((id) => assert.equal(p.photoUrl({ id }), null));
  }

  const p = world({}).make();
  assert.equal(p.photoUrl(), null);
  assert.equal(p.photoUrl(null, null, 'huge'), null);
  assert.equal(p.photoUrl({}), null);
  assert.equal(p.request(), 0);
  assert.equal(p.request('x', UNITED), 0);
  assert.equal(p.request([null, {}, { id: '1' }, { id: '2', name: '' }, 7], UNITED), 0);
  assert.equal(p.request([shaw], null), 0);
  assert.equal(p.request([shaw], { id: '1' }), 0);
  assert.doesNotThrow(() => createPhotos({ fetch: null, storage: null, setTimeout: () => { throw new Error('no timers'); } }).request([shaw], UNITED));
  assert.doesNotThrow(() => createPhotos());
});

test('nonsense back from the site counts as a failure, not a miss', async () => {
  const w = world({});
  w.fetch = async (url) => { w.urls.push(url); return { ok: true, json: async () => { throw new SyntaxError('html'); } }; };
  const photos = w.make();
  photos.request([{ id: '1', name: 'Luke Shaw' }], UNITED);
  await w.drain();
  assert.equal(w.urls.length, 2);
  assert.equal(w.store.size, 0);
});

// ---- Added by the independent check ----

test('a one-word name against a longer one needs the feed id, even at the same club', async () => {
  const ARSENAL = { id: '359', name: 'Arsenal' };
  // 'Gabriel' (Magalhães) and Gabriel Jesus are team-mates: the club alone cannot tell them apart.
  const w = world((q, url) => (url.includes('lookupplayer')
    ? rec('Gabriel Jesus', 'Arsenal', { idESPN: '205179' })
    : rec('Gabriel Jesus', 'Arsenal')));
  const photos = w.make();
  photos.request([{ id: '247017', name: 'Gabriel' }], ARSENAL);
  await w.drain();
  assert.equal(w.urls.length, 2, 'search, then his record');
  assert.equal(photos.photoUrl({ id: '247017' }), null);
  // The same answer is taken when the record carries this player's own id.
  const w2 = world((q, url) => (url.includes('lookupplayer')
    ? rec('Alisson Becker', 'Liverpool', { idESPN: '159922' })
    : rec('Alisson Becker', 'Liverpool')));
  const p2 = w2.make();
  p2.request([{ id: '159922', name: 'Alisson' }], { id: '364', name: 'Liverpool' });
  await w2.drain();
  assert.ok(p2.photoUrl({ id: '159922' }));
});

test('a player without an id is never looked up, stored or shown', async () => {
  const w = world((q, url) => (url.includes('lookupplayer') ? rec(q, 'Elsewhere', { idESPN: '' }) : rec(q, 'Elsewhere')));
  const photos = w.make();
  assert.equal(photos.request([{ id: '', name: 'Luke Shaw' }, { id: ' ', name: 'Harry Maguire' }, { id: {}, name: 'Diogo Dalot' }], UNITED), 0);
  await w.drain();
  assert.equal(w.urls.length, 0);
  assert.equal(photos.photoUrl({ id: '', name: 'Luke Shaw' }), null);
  // An empty id over there does not "agree" with anything.
  photos.request([{ id: 'x1', name: 'Luke Shaw' }], UNITED);
  await w.drain();
  assert.equal(photos.photoUrl({ id: 'x1' }), null);
});

test('an unknown size is the default size, whatever its name', async () => {
  const w = world({ 'Luke Shaw': rec('Luke Shaw', 'Manchester United') });
  const photos = w.make();
  photos.request([{ id: '1', name: 'Luke Shaw' }], UNITED);
  await w.drain();
  const small = photos.photoUrl({ id: '1' });
  const shot = { id: '301449', name: 'Robin Roefs', headshot: 'https://a.espncdn.com/i/headshots/soccer/players/full/301449.png' };
  for (const size of ['huge', 'constructor', '__proto__', 'toString', 7, {}]) {
    assert.equal(photos.photoUrl({ id: '1' }, null, size), small);
    assert.equal(photos.photoUrl(shot, null, size), photos.photoUrl(shot));
  }
});

test('JSON that is not an answer is a failure, not a week of "no photo"', async () => {
  for (const body of ['error code: 1015', { error: 'rate limited' }, [], null, 5]) {
    const w = world({});
    w.fetch = async (url) => { w.urls.push(url); return { ok: true, status: 200, json: async () => body }; };
    const photos = w.make();
    photos.request([{ id: '1', name: 'Luke Shaw' }], UNITED);
    await w.drain();
    assert.equal(w.urls.length, 2, 'one retry');
    assert.equal(w.store.size, 0, 'nothing remembered');
    assert.equal(photos.request([{ id: '1', name: 'Luke Shaw' }], UNITED), 1, 'can be asked again');
    photos.clear();
  }
});

test('storage that was tampered with cannot produce a link to anywhere else', () => {
  const store = { v: 1, p: { 1: ['https://evil.example/a.png', 5], 2: ['cutout/../../../x.png', 5], 3: ['cutout/..', 5],
    4: ['cutout/a.png?x=1', 5], 5: ['cutout/ok.png', 5] } };
  const raw = JSON.stringify(store).replace('"5":', '"__proto__":["cutout/p.png",5],"5":');
  const photos = createPhotos({ storage: { getItem: () => raw, setItem() {} }, fetch: async () => { throw new Error('no network here'); } });
  for (const id of ['1', '2', '3', '4', '0', 'length', 'constructor']) assert.equal(photos.photoUrl({ id }), null, id);
  assert.equal(photos.photoUrl({ id: '5' }), IMG + 'cutout/ok.png/small');
});
