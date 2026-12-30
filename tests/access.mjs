import { randomUUID as uuid, randomBytes } from "node:crypto";
import { deepStrictEqual as equal, ok } from "node:assert/strict";

const base = process.env.SUPABASE_URL;
const key = process.env.SUPABASE_ANON_KEY;
const mark = (n) => console.log("METRIC stage " + n);
const jpeg = Buffer.from([255, 216, 255, 254, 0, 4, 0, 1, 255, 217]);

async function request(user, path, body, method, extra = {}) {
  const file = Buffer.isBuffer(body);
  const response = await fetch(base + path, {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    method: method ?? (body === undefined ? "GET" : "POST"),
    headers: {
      apikey: key,
      Authorization: "Bearer " + (user ? user.token : key),
      "Content-Type": file ? "image/jpeg" : "application/json",
      ...extra,
    },
    body: file ? body : JSON.stringify(body),
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  const json = response.headers.get("content-type")?.includes("application/json");
  return {
    status: response.status,
    data: json && bytes.length ? JSON.parse(bytes.toString()) : bytes,
  };
}

async function pass(pending) {
  const { status, data } = await pending;
  ok(status >= 200 && status < 300);
  return data;
}
async function deny(pending) {
  const { status } = await pending;
  ok(status >= 400 && status < 500);
}
async function signup() {
  const data = await pass(
    request(null, "/auth/v1/signup", {
      email: uuid() + "@example.test",
      password: randomBytes(24).toString("hex"),
    }),
  );
  ok(data.access_token && data.user?.id);
  return { id: data.user.id, token: data.access_token };
}

const rpc = (u, name, args = {}) => request(u, "/rest/v1/rpc/" + name, args);
const apply = (u, payload) => rpc(u, "apply_note", { payload });
const resolve = (u, payload) => rpc(u, "resolve_note", { payload });
const events = (u) => pass(rpc(u, "my_events"));
const own = (u) => pass(rpc(u, "my_notes"));
const shared = (u, eid) => pass(rpc(u, "event_notes", { eid }));
const join = (u, eid) => rpc(u, "join_event", { eid });
const revoke = (u, eid, member) => rpc(u, "revoke_member", { eid, member });
const object = "/storage/v1/object/";
const upload = (u, id, suffix = ".jpg") => request(u, object + "views/" + id + suffix, jpeg);
const read = (u, id) => request(u, object + "authenticated/views/" + id + ".jpg");
const sign = (u, id) => request(u, object + "sign/views/" + id + ".jpg", { expiresIn: 60 });
const note = (event, image = null) => ({
  op: uuid(),
  id: uuid(),
  expected: 0,
  field: "sample",
  at: "2026-01-02T03:04:05Z",
  place: "private location",
  name: "sample name",
  memo: "private memo",
  event,
  image,
});
const done = (version) => ({ state: "done", version });
const absent = { state: "absent" };

async function main() {
  equal(base, "http://127.0.0.1:57481");
  ok(key && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(key));
  equal(JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString()).role, "anon");
  mark(71);

  const host = await signup();
  const peer = await signup();
  const other = await signup();
  equal(new Set([host.id, peer.id, other.id]).size, 3);
  mark(72);

  const a = await pass(rpc(host, "create_event", { title: "A" }));
  const b = await pass(rpc(host, "create_event", { title: "B" }));
  ok(a && b && a !== b);
  const [{ invite: inviteA }, { invite: inviteB }] = await events(host);
  ok(inviteA && inviteB);
  equal(new Set([a, b, inviteA, inviteB]).size, 4);
  const photo = uuid(),
    second = uuid(),
    privatePhoto = uuid();
  const first = note(a, photo);
  const calls = {
    my_notes: {},
    my_events: {},
    event_notes: { eid: a },
    create_event: { title: "C" },
    join_event: { eid: inviteA },
    revoke_member: { eid: a, member: peer.id },
    apply_note: { payload: first },
    resolve_note: { payload: first },
  };
  for (const [name, args] of Object.entries(calls)) await deny(rpc(null, name, args));
  for (const u of [null, host]) {
    for (const table of ["events", "members", "notes", "receipts", "image_claims"]) {
      await deny(request(u, "/rest/v1/" + table));
      await deny(request(u, "/rest/v1/" + table, undefined, "GET", { "Accept-Profile": "lite" }));
    }
    await deny(rpc(u, "process_note", { payload: first, resolving: false }));
  }
  mark(73);

  await deny(join(peer, a));
  await pass(join(peer, inviteA));
  await deny(join(peer, inviteA));
  await deny(join(other, inviteA));
  await pass(join(other, inviteB));
  const [{ invite: nextA }, { invite: nextB }] = await events(host);
  ok(nextA && nextB);
  equal(new Set([a, b, inviteA, inviteB, nextA, nextB]).size, 6);
  await deny(join(peer, nextA));
  equal(await events(host), [
    { id: a, title: "A", host: true, invite: nextA, members: [peer.id] },
    { id: b, title: "B", host: true, invite: nextB, members: [other.id] },
  ]);
  equal(await events(peer), [{ id: a, title: "A", host: false, invite: null, members: [] }]);
  await deny(revoke(peer, a, host.id));
  await deny(revoke(other, a, peer.id));
  await deny(revoke(host, a, host.id));
  mark(74);

  await deny(upload(null, uuid()));
  await deny(upload(host, "invalid"));
  await deny(upload(host, uuid(), ".png"));
  await deny(upload(host, "nested/" + uuid()));
  for (const id of [photo, second, privatePhoto]) await pass(upload(host, id));
  equal(await pass(read(host, photo)), jpeg);
  await deny(read(peer, photo));
  await deny(upload(peer, photo));
  await deny(upload(host, photo));
  await deny(request(host, object + "views/" + photo + ".jpg", jpeg, "PUT"));
  // A filtered bulk delete may succeed with zero affected objects.
  const removal = await request(host, object + "views", { prefixes: [photo + ".jpg"] }, "DELETE");
  if (removal.status === 200) equal(removal.data, []);
  else ok(removal.status >= 400 && removal.status < 500);
  equal(await pass(read(host, photo)), jpeg);
  const resolveImage = (u, photo) => rpc(u, "resolve_image", { photo });
  equal(await pass(resolveImage(host, photo)), "received");
  await deny(resolveImage(null, photo));
  equal(await pass(resolveImage(peer, photo)), "absent");
  const blocked = uuid();
  equal(await pass(resolveImage(host, blocked)), "absent");
  await deny(upload(host, blocked));
  await deny(read(host, blocked));
  const contender = uuid();
  const [attempt, receipt] = await Promise.all([
    upload(host, contender),
    pass(resolveImage(host, contender)),
  ]);
  if (receipt === "received") {
    ok(attempt.status < 300);
    equal(await pass(read(host, contender)), jpeg);
  } else {
    equal(receipt, "absent");
    ok(attempt.status >= 400);
    await deny(read(host, contender));
  }
  equal(await pass(rpc(host, "create_event", { title: "A" })), a);
  mark(75);

  await deny(sign(host, photo));
  await deny(request(host, object + "upload/sign/views/" + uuid() + ".jpg", {}));
  const listing = await request(host, object + "list/views", { prefix: "" });
  if (listing.status === 200) equal(listing.data, []);
  else ok(listing.status >= 400 && listing.status < 500);
  mark(76);

  equal(await Promise.all([pass(apply(host, first)), pass(apply(host, first))]), [
    done(1),
    done(1),
  ]);
  equal(await pass(resolve(host, first)), done(1));
  await deny(apply(host, { ...first, memo: "changed" }));
  await deny(resolve(host, { ...first, memo: "changed" }));
  await deny(apply(host, { ...first, op: uuid() }));
  equal((await own(host)).length, 1);
  mark(77);

  const parallel = note(b, second);
  const personal = note(null, privatePhoto);
  for (const item of [parallel, personal]) equal(await pass(apply(host, item)), done(1));
  const mine = await own(host);
  equal(mine.length, 3);
  const visible = await shared(peer, a);
  equal(visible.length, 1);
  equal(Date.parse(visible[0].at), Date.parse(first.at));
  equal(visible[0], {
    id: first.id,
    version: 1,
    field: first.field,
    at: visible[0].at,
    name: first.name,
    event: a,
    image: photo,
  });
  equal(
    mine.find((n) => n.id === first.id),
    { ...visible[0], place: first.place, memo: first.memo },
  );
  equal(await own(peer), []);
  equal(await shared(other, a), []);
  equal(await shared(peer, b), []);
  equal(
    (await shared(other, b)).map((n) => n.id),
    [parallel.id],
  );
  mark(78);

  equal(await pass(read(peer, photo)), jpeg);
  equal(await pass(read(other, second)), jpeg);
  await deny(sign(peer, photo));
  await deny(read(null, photo));
  await deny(read(other, photo));
  await deny(read(peer, second));
  await deny(read(peer, privatePhoto));
  mark(79);

  const edit = { ...first, op: uuid(), expected: 1, image: null };
  await deny(apply(peer, edit));
  await deny(apply(host, { ...edit, event: b }));
  await deny(apply(host, { ...edit, event: null }));
  await deny(apply(peer, note(a, photo)));
  await deny(apply(other, note(a)));
  await deny(apply(host, note(a, uuid())));
  await deny(apply(host, { ...note(a), owner: other.id }));
  for (const [field, size] of Object.entries({ field: 100, place: 150, name: 150, memo: 2000 })) {
    await deny(apply(host, { ...note(a), [field]: "x".repeat(size + 1) }));
  }
  await deny(rpc(host, "create_event", { title: "x".repeat(101) }));
  equal(await shared(peer, a), visible);
  mark(80);

  const replacement = uuid();
  await pass(upload(host, replacement));
  const candidates = ["one", "two"].map((name) => ({
    ...edit,
    op: uuid(),
    image: replacement,
    name,
  }));
  const results = await Promise.all(candidates.map((payload) => apply(host, payload)));
  const winner = results.findIndex((r) => r.status === 200);
  ok(winner >= 0);
  equal(results[winner].data, done(2));
  equal(results[1 - winner].status, 400);
  equal(await pass(resolve(host, candidates[winner])), done(2));
  equal(await pass(resolve(host, candidates[1 - winner])), absent);
  equal(await pass(apply(host, first)), done(1));
  const updated = await shared(peer, a);
  equal(updated, [
    { ...visible[0], name: candidates[winner].name, image: replacement, version: 2 },
  ]);
  mark(81);

  const late = note(null);
  equal(await pass(resolve(host, late)), absent);
  equal(await pass(resolve(host, late)), absent);
  await deny(apply(host, late));
  await deny(apply(host, { ...late, name: "changed" }));
  equal(await pass(apply(host, { ...late, op: uuid() })), done(1));
  await deny(apply(host, late));
  equal((await own(host)).filter((n) => n.id === late.id).length, 1);
  mark(82);

  const racing = note(null);
  const [writer, reader] = await Promise.all([apply(host, racing), pass(resolve(host, racing))]);
  const saved = writer.status === 200;
  if (saved) equal(writer.data, done(1));
  else equal(writer.status, 400);
  equal(reader, saved ? done(1) : absent);
  equal((await own(host)).filter((n) => n.id === racing.id).length, saved ? 1 : 0);
  equal(await pass(resolve(host, racing)), reader);
  mark(83);

  await deny(read(peer, photo));
  equal(await pass(read(host, photo)), jpeg);
  equal(await pass(read(peer, replacement)), jpeg);
  await deny(sign(peer, replacement));
  await deny(read(other, replacement));
  const contribution = note(a);
  equal(await pass(apply(peer, contribution)), done(1));
  equal((await shared(host, a)).length, 2);
  await deny(revoke(peer, a, peer.id));
  mark(84);

  await pass(revoke(host, a, peer.id));
  equal(await events(peer), []);
  equal((await events(host))[0].members, []);
  equal(await shared(peer, a), []);
  await deny(join(peer, a));
  await deny(join(peer, inviteA));
  await deny(join(other, inviteA));
  await deny(join(peer, nextA));
  equal((await events(host))[0].invite, nextA);
  await pass(join(other, nextA));
  ok((await events(host))[0].invite !== nextA);
  equal((await events(other))[0], { id: a, title: "A", host: false, invite: null, members: [] });
  await deny(apply(peer, note(a)));
  await deny(apply(peer, { ...contribution, op: uuid(), expected: 1 }));
  equal(
    (await own(peer)).map((n) => n.id),
    [contribution.id],
  );
  mark(85);

  await deny(read(peer, replacement));
  await deny(sign(peer, replacement));
  equal(await pass(read(host, replacement)), jpeg);
  equal(await pass(read(other, second)), jpeg);
  const c = await pass(rpc(host, "create_event", { title: "C" }));
  const code = (await events(host)).find((e) => e.id === c).invite;
  const attempts = await Promise.all([join(peer, code), join(other, code)]);
  equal(attempts.filter((r) => r.status >= 200 && r.status < 300).length, 1);
  equal(attempts.filter((r) => r.status === 400).length, 1);
  const after = (await events(host)).find((e) => e.id === c);
  ok(after.invite && after.invite !== code);
  equal(after.members.length, 1);
  mark(86);

  equal((await pass(request(other, "/auth/v1/user"))).id, other.id);
  await pass(request(other, "/auth/v1/logout?scope=local", {}));
  await deny(rpc(other, "event_notes", { eid: b }));
  await deny(rpc(other, "my_events"));
  await deny(rpc(other, "my_notes"));
  await deny(apply(other, note(null)));
  await deny(resolve(other, note(null)));
  await deny(upload(other, uuid()));
  await deny(read(other, second));
  mark(87);

  await pass(request(host, "/auth/v1/logout?scope=local", {}));
  await deny(read(host, replacement));
  await deny(rpc(host, "my_notes"));
  await deny(resolve(host, first));
  await deny(apply(host, first));
  mark(88);

  await pass(request(peer, "/auth/v1/logout?scope=local", {}));
  await deny(rpc(peer, "my_notes"));
  mark(89);
}

// Diagnostics never include response bodies, account details, keys or addresses.
main().catch((error) => {
  const line = String(error.stack).match(/access\.mjs:(\d+):/);
  console.log("METRIC access_failure_line", Number(line?.[1] || 0));
  process.exitCode = 1;
});
