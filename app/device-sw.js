const prefix = "device-static-v1-";
const cacheName = prefix + "REVISION";
const assets = ASSET_DIGESTS;
const local = "http://127.0.0.1:58632";
const hosted = local.startsWith("https://");
if (self.location.origin !== local || self.registration.scope !== local + "/" ||
    (hosted && self.location.href !== local + "/sw.js")) {
  throw Error("Dedicated loopback origin or configured HTTPS origin and root scope required");
}
const credentials = hosted ? "same-origin" : "omit";
const types = {
  "/": ["text/html"],
  "/style.css": ["text/css"],
  "/manifest.webmanifest": ["application/manifest+json", "application/json"],
  "/leaf.svg": ["image/svg+xml"],
  "/device.js": ["text/javascript", "application/javascript"],
  "/vault.js": ["text/javascript", "application/javascript"],
};
async function correct(response, path) {
  if (!response || !response.ok || response.redirected || response.url !== local + path) return false;
  if (hosted && (response.status !== 200 ||
      !types[path].includes(response.headers.get("content-type")?.split(";")[0].trim().toLowerCase()))) return false;
  const bytes = await crypto.subtle.digest("SHA-256", await response.clone().arrayBuffer());
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,"0")).join("") === assets[path];
}
function fetchStatic(path) {
  if (!Object.hasOwn(assets, path)) return Promise.resolve(Response.error());
  return fetch(hosted ? local + path : path, { method: "GET", cache: "no-store", credentials, redirect: "error" });
}
self.addEventListener("install", event => event.waitUntil((async () => {
  // Complete and verify the whole set before touching a new cache.
  const entries = await Promise.all(Object.keys(assets).map(async path => {
    const response = await fetchStatic(path);
    if (!await correct(response, path)) throw Error("Incomplete static update");
    return [path, response];
  }));
  const cache = await caches.open(cacheName);
  const writes = await Promise.allSettled(entries.map(([path, response]) => cache.put(path, response)));
  if (writes.some(result => result.status === "rejected")) {
    await caches.delete(cacheName);
    throw Error("Incomplete static cache");
  }
})()));
self.addEventListener("activate", event => event.waitUntil((async () => {
  for (const name of await caches.keys()) {
    if (name !== cacheName && /^device-static-v1-[a-f0-9]{24}$/.test(name)) {
      const old = await caches.open(name);
      const urls = (await old.keys()).map(r => r.url);
      if (urls.length === Object.keys(assets).length && Object.keys(assets).every(p => urls.includes(local+p)))
        await caches.delete(name);
    }
  }
  await clients.claim();
})()));
self.addEventListener("message", e => {
  if (e.data !== "static-ready" || !e.ports[0]) return;
  e.waitUntil((async () => {
    const cache = await caches.open(cacheName);
    for (const path of Object.keys(assets)) {
      if (!await correct(await cache.match(path),path)) return e.ports[0].postMessage(false);
    }
    e.ports[0].postMessage(true);
  })());
});
self.addEventListener("fetch", e => {
  const req = e.request;
  const url = new URL(req.url);
  const path = url.pathname === "/index.html" ? "/" : url.pathname;
  if (req.method !== "GET" || url.origin !== local || req.url !== local + url.pathname ||
      !Object.hasOwn(assets, path)) {
    e.respondWith(Response.error());
    return;
  }
  e.respondWith((async () => {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(path);
    if (await correct(cached, path)) return cached;
    const fresh = await fetchStatic(path);
    if (!await correct(fresh,path)) return Response.error();
    await cache.put(path,fresh.clone());
    return fresh;
  })());
});
