import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const [, , staticDirectory] = process.argv;
assert(staticDirectory, "Usage: node unit-b1.mjs <fixed static7>");
const origin = "http://127.0.0.1:58633";
const source = readFileSync(join(staticDirectory, "sw.js"), "utf8");
const assets = new Map(["/", "/style.css", "/manifest.webmanifest", "/leaf.svg", "/device.js", "/vault.js"]
  .map(path => [path, readFileSync(join(staticDirectory, path === "/" ? "index.html" : path.slice(1)))]));

function harness(options = {}) {
  const events = new Map();
  const stores = new Map();
  const calls = { opened: [], deleted: [], received: [], claimed: 0 };
  function response(path, bytes = assets.get(path), extra = {}) {
    return { ok: true, redirected: false, url: origin + path,
      clone: () => response(path, bytes, extra),
      arrayBuffer: async () => Uint8Array.from(bytes).buffer,
      ...extra };
  }
  const caches = {
    async keys() { return [...stores.keys()]; },
    async delete(name) { calls.deleted.push(name); return stores.delete(name); },
    async open(name) {
      calls.opened.push(name);
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name);
      return { keys: async () => [...store.keys()].map(path => ({ url: origin + path })),
        match: async path => store.get(path), put: async (path, body) => { store.set(path, body); } };
    }
  };
  runInNewContext(source, {
    self: { location: { origin: options.origin ?? origin },
      registration: { scope: options.scope ?? origin + "/" },
      addEventListener: (name, fn) => { events.set(name, fn); } },
    caches, crypto: webcrypto, Response, URL,
    clients: { async claim() { calls.claimed++; } },
    fetch: async (path, settings) => {
      calls.received.push(path);
      assert.equal(settings.credentials, "omit");
      assert.equal(settings.redirect, "error");
      assert.equal(settings.cache, "no-store");
      return options.fetch?.(path, response) ?? response(path);
    }
  });
  function event(name, properties = {}) {
    let result;
    const capture = value => { assert.equal(result, undefined); result = value; };
    events.get(name)({ ...properties, waitUntil: capture, respondWith: capture });
    return result;
  }
  return { calls, stores, response, event };
}

test("the installed script refuses a different origin or registration scope", () => {
  assert.throws(() => harness({ origin: "http://localhost:58633" }), /Dedicated loopback origin/);
  assert.throws(() => harness({ scope: origin + "/elsewhere/" }), /Dedicated loopback origin/);
});

test("an invalid fetch is rejected without cache access or fallback traffic", async () => {
  const h = harness();
  for (const [method, url] of [["POST", origin + "/"], ["GET", origin + "/?memo=synthetic"],
    ["GET", origin + "/sharing"], ["GET", origin + "/%76ault.js"], ["GET", "http://localhost:58633/"]]) {
    const reply = await h.event("fetch", { request: { method, url } });
    assert.equal(reply.type, "error");
  }
  assert.deepEqual(h.calls.opened, []);
  assert.deepEqual(h.calls.received, []);
});

test("mismatched static bytes leave even a new cache uncreated", async () => {
  const h = harness({ fetch: (path, reply) => path === "/style.css" ? reply(path, Buffer.from("synthetic")) : reply(path) });
  h.stores.set("other-cache", new Map());
  await assert.rejects(h.event("install"), /Incomplete static update/);
  assert.deepEqual(h.calls.opened, []);
  assert.deepEqual([...h.stores.keys()], ["other-cache"]);
  assert.equal(h.calls.received.length, 6);
});

test("activation retires only old caches with the exact expected six URLs", async () => {
  const h = harness();
  await h.event("install");
  const [active] = h.stores.keys();
  const old = "device-static-v1-" + "1".repeat(24);
  const wrongShape = "device-static-v1-" + "2".repeat(24);
  h.stores.set(old, new Map(h.stores.get(active)));
  const mixed = new Map(h.stores.get(active));
  mixed.delete("/style.css");
  mixed.set("/related-but-different", undefined);
  h.stores.set(wrongShape, mixed);
  h.stores.set("separate", new Map(h.stores.get(active)));
  await h.event("activate");
  assert.deepEqual(h.calls.deleted, [old]);
  assert.equal(h.calls.claimed, 1);
  assert.deepEqual([...h.stores.keys()], [active, wrongShape, "separate"]);
});

test("readiness responds only to the intended message and verified cache", async () => {
  const h = harness();
  await h.event("install");
  const statuses = [];
  const ports = [{ postMessage: value => statuses.push(value) }];
  assert.equal(h.event("message", { data: "other", ports }), undefined);
  assert.equal(h.event("message", { data: "static-ready", ports: [] }), undefined);
  await h.event("message", { data: "static-ready", ports });
  const [cache] = h.stores.values();
  cache.set("/style.css", h.response("/style.css", Buffer.from("synthetic")));
  await h.event("message", { data: "static-ready", ports });
  assert.deepEqual(statuses, [true, false]);
});

test("tampered cached bytes are replaced only by an eligible fresh response", async () => {
  let redirected = false;
  const h = harness({ fetch: (path, reply) => reply(path, assets.get(path), { redirected }) });
  await h.event("install");
  const [cache] = h.stores.values();
  const path = "/leaf.svg";
  const bad = h.response(path, Buffer.from("synthetic"));
  cache.set(path, bad);
  const request = { method: "GET", url: origin + path };
  redirected = true;
  assert.equal((await h.event("fetch", { request })).type, "error");
  assert.equal(cache.get(path), bad);
  redirected = false;
  const repaired = await h.event("fetch", { request });
  assert.deepEqual(Buffer.from(await repaired.arrayBuffer()), assets.get(path));
  assert.notEqual(cache.get(path), bad);
});
