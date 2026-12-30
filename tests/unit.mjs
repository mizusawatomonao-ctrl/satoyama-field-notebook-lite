import test from "node:test";
import assert from "node:assert/strict";
import { payload, digest, verifyPhoto } from "../app/store.ts";
import { online, current } from "../app/remote.ts";
test("body has only selected public contract fields", () => {
  const p = payload({
    id: "a",
    owner: "private",
    version: 3,
    photo: new Blob(["bytes"]),
    staged: "private",
    hash: "hash",
    field: "sample",
    event: null,
  });
  assert.deepEqual(Object.keys(p).sort(), [
    "at",
    "event",
    "expected",
    "field",
    "id",
    "image",
    "memo",
    "name",
    "op",
    "place",
  ]);
  assert.equal(p.expected, 3);
  assert.notEqual(p.op, payload({}).op);
});
test("verify byte size and initial hash", async () => {
  const photo = new Blob(["test"]),
    hash = await digest(photo);
  await verifyPhoto({ photo, hash, size: 4 });
  await assert.rejects(verifyPhoto({ photo: new Blob(["tent"]), hash, size: 4 }));
  await assert.rejects(verifyPhoto({ photo, hash, size: 5 }));
});
test("expiry boundary and old identity fail closed", () => {
  const claims = { sub: "u", role: "authenticated", exp: 5, email: "sample@example.test" };
  const token = "test." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".sample";
  const s = { stamp: "A", alias: "sample", owner: "u", until: 5000, token };
  globalThis.localStorage = { getItem: () => JSON.stringify(s) };
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true });
  const real = Date.now;
  try {
    Date.now = () => 4999;
    assert.equal(online(s), true);
    assert.equal(online({ ...s, stamp: "B" }), false);
    assert.equal(online({ ...s, owner: "v" }), false);
    s.owner = "v";
    assert.equal(current().stamp, "unknown");
    s.owner = "u";
    for (const t of [5000, 5001]) {
      Date.now = () => t;
      assert.equal(online(s), false);
    }
  } finally {
    Date.now = real;
  }
});
