// Service worker for 한소절 코치. Two jobs:
// 1. Adds cross-origin isolation headers to every response, so the page gets SharedArrayBuffer and
//    ONNX Runtime can use several CPU threads (GitHub Pages cannot set these headers itself).
// 2. Keeps the app usable offline once installed:
//    - app files (page, scripts, icons): network first, the cached copy only when offline, so updates show at once;
//    - the separation model and runtime (tens of MB): cached on first use and then read from the cache.
//      Their file names carry no version, so bump BIG when anything in vendor/ or models/ changes.
const SHELL = 'hc-shell-v1';
const BIG = 'hc-big-v1';
const FONTS = 'hc-fonts-v1';
const KEEP = [SHELL, BIG, FONTS];
const PRECACHE = ['./', 'manifest.webmanifest', 'js/app.js', 'js/common.js', 'js/practice.js', 'js/lyrics.js', 'js/analysis.js',
  'js/dsp.js', 'js/solo.js', 'js/worker.js', 'js/separate.js', 'js/install.js', 'js/listen.js', 'js/micreg.js', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  // best effort: one missing file must not stop the update
  e.waitUntil(caches.open(SHELL).then((c) => Promise.all(PRECACHE.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => {})))));
});
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('hc-') && !KEEP.includes(k)) await caches.delete(k);
  await self.clients.claim();
})()));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
  const url = new URL(req.url);
  let get;
  if (req.method !== 'GET' || req.headers.has('range')) get = fetch(req);
  else if (url.origin === location.origin && /\/(vendor|models)\//.test(url.pathname)) get = cacheFirst(e, BIG, req);
  else if (url.origin === location.origin) get = networkFirst(e, SHELL, req);
  else if (url.hostname === 'fonts.gstatic.com') get = cacheFirst(e, FONTS, req);
  else if (url.hostname === 'fonts.googleapis.com') get = networkFirst(e, FONTS, req);
  else get = fetch(req);
  e.respondWith(get.then(isolate));
});

function keep(e, name, req, res) {
  if (res.status === 200 && (res.type === 'basic' || res.type === 'cors')) {
    const copy = res.clone();
    e.waitUntil(caches.open(name).then((c) => c.put(req, copy)).catch(() => {}));
  }
  return res;
}
async function networkFirst(e, name, req) {
  try {
    return keep(e, name, req, await fetch(req));
  } catch (err) {
    const c = await caches.open(name);
    const hit = await c.match(req, { ignoreSearch: req.mode === 'navigate' }) || (req.mode === 'navigate' && await c.match(new URL('./', self.registration.scope).href));
    if (hit) return hit;
    throw err;
  }
}
async function cacheFirst(e, name, req) {
  const hit = await (await caches.open(name)).match(req);
  return hit || keep(e, name, req, await fetch(req));
}
function isolate(res) {
  if (res.status === 0) return res; // opaque: leave untouched
  const h = new Headers(res.headers);
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Resource-Policy', 'cross-origin');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
