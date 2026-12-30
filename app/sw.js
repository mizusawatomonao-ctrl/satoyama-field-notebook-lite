const key = "field-REVISION";
const files = [
  "/",
  "/main.js",
  "/store.js",
  "/remote.js",
  "/style.css",
  "/manifest.webmanifest",
  "/leaf.svg",
];
self.addEventListener("install", (e) => e.waitUntil(caches.open(key).then((c) => c.addAll(files))));
self.addEventListener("activate", (e) =>
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys())
        if (k.startsWith("field-") && k !== key) await caches.delete(k);
      await clients.claim();
    })(),
  ),
);
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (
    e.request.method === "GET" &&
    u.origin === location.origin &&
    !u.search &&
    files.includes(u.pathname)
  )
    e.respondWith(
      caches
        .open(key)
        .then((c) => c.match(e.request))
        .then((r) => r || fetch(e.request)),
    );
});
