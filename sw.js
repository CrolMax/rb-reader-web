const CACHE = "rb-reader-web-14";
const shell = [
  "index.html", "reader.js", "pack.js", "tulip.js", "validation.js", "audio.js", "style.css", "qr-code.js",
  "manifest.webmanifest", "icon-192.png", "icon-512.png"
].map(path => new URL(path, self.registration.scope).href);

self.addEventListener("install", event => {
  const requests = shell.map(url => new Request(url, { cache: "reload" }));
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(requests)));
});

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(key => key.startsWith("rb-reader-web-") && key !== CACHE)
      .map(key => caches.delete(key)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  const scope = new URL(self.registration.scope);
  const isHome = event.request.mode === "navigate" &&
    (url.pathname === scope.pathname || url.pathname === new URL(shell[0]).pathname);
  if (!isHome && !shell.includes(url.href)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    return await cache.match(isHome ? shell[0] : event.request) || fetch(event.request);
  })());
});
