// LifeOS service worker: app shell offline, API always live (never cached).
const CACHE = "lifeos-__VERSION__"; // replaced by the server with the release version
const SHELL = [
  "/",
  "/static/css/app.css",
  "/static/js/app.js",
  "/static/js/store.js",
  "/static/js/scripture.js",
  "/static/js/progress.js",
  "/static/js/score.js",
  "/static/js/plan.js",
  "/static/js/lifts.js",
  "/static/js/updates.js",
  "/static/fonts/inter-400.ttf",
  "/static/fonts/inter-600.ttf",
  "/static/fonts/inter-700.ttf",
  "/static/icons/icon-192.png",
  "/manifest.webmanifest",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // Live only: API, health, the Android feed/APKs (authenticated, never cached) and asset links.
  if (/^\/(api|android|\.well-known)\//.test(url.pathname) || url.pathname === "/healthz") return;

  // Pages: network first (picks up deploys + Authentik redirects), cached shell when offline.
  if (e.request.mode === "navigate") {
    e.respondWith(fetch(e.request).catch(() => caches.match("/")));
    return;
  }
  // Static assets: cache first, refresh in the background.
  e.respondWith(
    caches.match(e.request).then((hit) => {
      const net = fetch(e.request).then((res) => {
        if (res.ok && res.type === "basic") caches.open(CACHE).then((c) => c.put(e.request, res.clone()));
        return res;
      }).catch(() => hit);
      return hit || net;
    }),
  );
});
