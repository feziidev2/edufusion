/*
 * EduFusion Suite service worker — installability + a non-sensitive offline shell.
 *
 * Policy (matches the PRD):
 *  - Only same-origin GET requests for static, non-sensitive assets are cached
 *    (build chunks, icons, manifest). API calls, authenticated documents and
 *    anything containing tokens are never cached or served offline.
 *  - Fee payment, marks and attendance are never silently posted offline: POST
 *    requests always go to the network. Offline entry stays disabled until an
 *    explicit Pending Sync queue with conflict review is shipped.
 */

const CACHE = "edufusion-shell-v1";
const SHELL_ASSETS = ["/icon.svg", "/manifest.webmanifest"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return; // never intercept writes — no silent offline posting
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/")) return; // dynamic data is never cached
  if (request.headers.has("authorization") || request.headers.has("cookie")) return;

  const isStatic = url.pathname.startsWith("/_next/static/") || SHELL_ASSETS.includes(url.pathname);
  if (!isStatic) return; // navigations and everything else go to the network

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      }).catch(() => cached);
    }),
  );
});
