// Keeps the app itself opening without a connection. Scores are saved by app.js.
const CACHE = 'ninety-plus-29';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'logic.js', 'match.js', 'pitch.js', 'league.js', 'photos.js', 'leagueview.js', 'manifest.webmanifest', 'ball-180.png', 'logo.png', 'ball-512.png'];
// The host lets browsers reuse files for ten minutes; asking it to check each time makes an update show at once.
const fresh = (url) => new Request(url, { cache: 'no-cache' });
self.addEventListener('install', (e) => {
  // The kit list, the photos and the home-screen widget's page are extras: the app works without them, so a missing one must not stop the rest being saved.
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map(fresh)).then(() => Promise.all(['kits.json', 'photos.json', 'widget.html'].map((f) => c.add(fresh(f)).catch(() => {}))))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith('ninety-plus-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// The network first, so a new version shows at once. On a connection that is up but not delivering, the
// saved copy is used after 2.5 s, and straight away for the other files of that launch.
let stalled = false;
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  const saved = () => caches.match(e.request, { ignoreSearch: true });
  let stored;
  const net = fetch(e.request, { cache: 'no-cache' }).then((r) => {
    stalled = false;
    if (r.ok) { const copy = r.clone(); stored = caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  });
  const late = new Promise((done) => setTimeout(done, stalled ? 0 : 2500)).then(saved)
    .then((hit) => { if (hit) stalled = true; return hit ?? net; });
  e.respondWith(Promise.race([net, late]).catch(() => saved().then((r) => r ?? Response.error())));
  e.waitUntil(net.then(() => stored, () => {}));
});
