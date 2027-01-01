import { crc32 } from "node:zlib";
import { chromium } from "playwright";
import { start } from "../server.mjs";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
assert.equal(process.env.SUPABASE_URL, "http://127.0.0.1:57481");
assert.equal(
  JSON.parse(Buffer.from(process.env.SUPABASE_ANON_KEY.split(".")[1], "base64url")).role,
  "anon",
);
const metric = (k, v) => console.log("METRIC", k, v);
const server = start(),
  home = await mkdtemp(join(tmpdir(), "forest-"));
const base = "http://127.0.0.1:57490";
let ctx, p;
// With only a loopback interface Chromium reports offline even when the
// local API is reachable. Set a connected test page explicitly before use.
async function connectedPage() {
  const initial = await p.evaluate(() => navigator.onLine);
  metric("initial_online", Number(initial));
  if (!initial) {
    const session = await ctx.newCDPSession(p);
    await session.send("Network.enable");
    await session.send("Network.emulateNetworkConditions", {
      offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    });
  }
  await p.goto(base);
  assert.equal(await p.evaluate(() => navigator.onLine), true);
  const status = await p.evaluate(async () => (await fetch("/client", {cache: "no-store"})).status);
  assert.equal(status, 200);
  metric("loopback_status", status);
}
async function launch(offline = false, offset = 0) {
  ctx = await chromium.launchPersistentContext(home, {
    headless: true,
    offline,
    viewport: { width: 390, height: 844 },
    timezoneId: "Asia/Tokyo",
    acceptDownloads: true,
  });
  p = ctx.pages()[0];
  p.setDefaultTimeout(5500);
  p.on("pageerror", () => {
    metric("page_error", 1);
    process.exitCode = 1;
  });
  if (offset) await p.clock.setFixedTime(new Date(Date.now() + offset));
  if (offline) {
    await p.goto(base);
    assert.equal(await p.evaluate(() => navigator.onLine), false);
  } else {
    await connectedPage();
  }
  await see("圏外準備済");
}
const at = (sel) => p.locator(sel);
const click = (name) => p.getByRole("button", { name, exact: true }).first().click();
const see = (text) => p.getByText(text, { exact: false }).first().waitFor();
const fill = (id, text) => at("#" + id).fill(text);
const hash = (buf) => createHash("sha256").update(buf).digest("hex");
const imgs = [];
async function photo(i) {
  const data = await p.evaluate((i) => {
    const c = document.createElement("canvas"),
      g = c.getContext("2d");
    c.width = 720;
    c.height = 480;
    g.fillStyle = "hsl(" + i * 29 + " 55% 66%)";
    g.fillRect(0, 0, 720, 480);
    for (let j = 0; j < 6; j++) {
      g.fillStyle = "#ffeaa3";
      g.beginPath();
      g.arc(
        360 + 65 * Math.cos((j * Math.PI) / 3),
        240 + 65 * Math.sin((j * Math.PI) / 3),
        39 + i,
        0,
        Math.PI * 2,
      );
      g.fill();
    }
    return c.toDataURL().split(",")[1];
  }, i);
  const png = Buffer.from(data, "base64");
  // Mark the generated PNG with a valid tEXt chunk, never a real coordinate.
  const body = Buffer.from("tEXtComment\0SYNTHETIC_PRIVATE_MARKER");
  const length = Buffer.alloc(4),
    checksum = Buffer.alloc(4);
  length.writeUInt32BE(body.length - 4);
  checksum.writeUInt32BE(crc32(body));
  return Buffer.concat([png.subarray(0, -12), length, body, checksum, png.subarray(-12)]);
}
const memo = (i) => (i ? "観察 " + String(i).padStart(2, "0") : "木陰で一輪");
async function save(i) {
  const img = await photo(i);
  imgs[i] = img;
  if (i === 0) metric("first_bytes", img.length);
  await at("#photo").setInputFiles({ name: "flower.png", mimeType: "image/png", buffer: img });
  await fill("memo", memo(i));
  await at("summary").click();
  await fill("at", "2026-05-10T08:" + String(i).padStart(2, "0"));
  const t = Date.now();
  await click("端末に保存");
  await see("端末に保存しました");
  await see(memo(i));
  await at("main img").evaluate((img) => img.decode());
  metric("save_ms", Date.now() - t);
}
async function open(i) {
  await click("写真帳");
  const card = at("article").filter({ hasText: memo(i) });
  await card.getByRole("button", { name: "開く" }).click();
  await see(memo(i));
  await at("main img").evaluate((img) => img.decode());
}
async function exportCheck(i) {
  const download = p.waitForEvent("download");
  await p.getByText("原本を書き出す").click();
  const path = join(home, "copy" + i + ".png");
  await (await download).saveAs(path);
  const bytes = await readFile(path);
  assert.equal(bytes.length, imgs[i].length);
  assert.equal(hash(bytes), hash(imgs[i]));
  await at("main input[type=file]").setInputFiles(path);
  await see("原本と一致");
}
async function offline() {
  await ctx.setOffline(true);
  assert.equal(await p.evaluate(() => navigator.onLine), false);
  assert.equal(
    await p.evaluate(() =>
      fetch("/client").then(
        () => false,
        () => true,
      ),
    ),
    true,
  );
  const cut = Date.now();
  metric("offline_utc", cut);
  for (let i = 1; i <= 10; i++) {
    await click("次の記録");
    await save(i);
    if (i === 5) await open(2);
  }
  metric("last_utc", Date.now());
  assert.equal(new Set(imgs.map(hash)).size, 11);
  await ctx.close();
  metric("closed_utc", Date.now());
  await launch(true, 7200000);
  metric("restart_utc", Date.now());
  assert.ok((await p.evaluate(() => Date.now())) >= cut + 7200000);
  assert.equal(await p.evaluate(() => navigator.onLine), false);
  await click("写真帳");
  await see("写真帳・11件");
  for (let i = 0; i < 11; i++) {
    await open(i);
    await exportCheck(i);
  }
  await at("main input[type=file]").setInputFiles(join(home, "copy0.png"));
  await see("不一致");
  metric("verified_utc", Date.now());
  await ctx.close();
  await launch();
}
async function failure() {
  await at("#photo").waitFor();
  await fill("memo", "容量試験");
  await p.evaluate(() => {
    const real = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      IDBObjectStore.prototype.put = real;
      this.transaction.abort();
    };
  });
  await click("端末に保存");
  await at("#message")
    .filter({ hasText: /別画面|完了を確認/ })
    .waitFor();
  assert.doesNotMatch(await at("#message").innerText(), /保存しました/);
  assert.equal(await at("#memo").inputValue(), "容量試験");
  await click("写真帳");
  await see("写真帳・11件");
  metric("stage", 11);
}
const alias = () => "lab" + crypto.randomUUID().slice(0, 8);
const a = alias(),
  b = alias(),
  password = crypto.randomUUID();
const identity = () => p.evaluate(() => JSON.parse(localStorage.getItem("identity")));
const api = "http://127.0.0.1:57481";
async function direct(path, body, token) {
  const res = await fetch(api + path, {
    method: body ? "POST" : "GET",
    headers: {
      apikey: process.env.SUPABASE_ANON_KEY,
      Authorization: "Bearer " + (token || (await identity()).token),
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
    redirect: "error",
  });
  return res;
}
async function mine() {
  const r = await direct("/rest/v1/rpc/my_notes", {});
  if (!r.ok) metric("read_status", r.status);
  assert.equal(r.status, 200);
  return r.json();
}
async function enter(id, signup = false, move = false) {
  await click("本人・同期");
  await fill("alias", id);
  await fill("password", password);
  if (move) {
    // The form appears before the asynchronous IndexedDB listing is complete.
    const boxes = at("input[type=checkbox]");
    metric("guest_initial", await boxes.count());
    await boxes.nth(10).waitFor();
    const choices = await boxes.all();
    assert.equal(choices.length, 11);
    for (const c of choices) await c.check();
    p.once("dialog", (d) => d.accept());
  }
  await click(signup ? "合成アカウントを作成" : "ログイン");
  await at("#status").filter({ hasText: id }).waitFor();
  await at("#photo,#title").first().waitFor();
}
async function logout() {
  await click("本人・同期");
  await click("ログアウト");
  await at("#status").filter({ hasText: "ゲスト" }).waitFor();
  await at("#photo,#title").first().waitFor();
}
async function online() {
  metric("stage", 20);
  await enter(a, true, true);
  metric("stage", 201);
  assert.equal((await mine()).length, 0);
  metric("stage", 202);
  await open(0);
  const lose = async (route) => {
    const r = await route.fetch();
    metric("intercept_status", r.status());
    assert.equal(r.status(), 200);
    await route.abort();
  };
  await p.route("**/rpc/apply_note", lose, { times: 1 });
  await click("本文を同期");
  await see("結果不明。");
  assert.equal((await mine()).length, 1);
  await click("元の結果を照会");
  await see("同期を確認しました");
  metric("stage", 21);
  await p.route("**/object/views/*", (r) => r.abort(), { times: 1 });
  await click("表示画像も同期");
  await see("結果不明。");
  await click("元の結果を照会");
  await see("画像は未受領");
  await p.route("**/object/views/*", lose, { times: 1 });
  await click("表示画像も同期");
  await see("結果不明。");
  await click("元の結果を照会");
  await see("画像の受領確認済み");
  await click("表示画像を反映");
  await see("同期を確認しました");
  metric("stage", 22);
  for (let i = 1; i < 11; i++) {
    await open(i);
    if (i === 1) {
      await p.route("**/rpc/apply_note", (r) => r.abort(), { times: 1 });
      await click("本文を同期");
      await see("結果不明。");
      await click("元の結果を照会");
      await see("未受領を確認");
    }
    await p.getByRole("button", { name: "本文を同期" }).evaluate((el) => {
      el.click();
      el.click();
    });
    await see("同期を確認しました");
  }
  const rows = await mine();
  assert.equal(rows.length, 11);
  assert.equal(new Set(rows.map((r) => r.id)).size, 11);
  assert.equal(rows.filter((r) => r.image).length, 1);
  for (let i = 0; i < 11; i++) {
    const r = rows.find((r) => r.memo === memo(i));
    assert.equal(r.field, "みどりの森");
    assert.equal(
      Date.parse(r.at),
      Date.parse("2026-05-10T08:" + String(i).padStart(2, "0") + ":00+09:00"),
    );
    assert.equal(r.version, i ? 1 : 2);
  }
  const view = rows.find((r) => r.image);
  assert.equal(view.memo, memo(0));
  const res = await direct("/storage/v1/object/authenticated/views/" + view.image + ".jpg");
  assert.equal(res.status, 200);
  const jpg = Buffer.from(await res.arrayBuffer());
  assert.equal(jpg.readUInt16BE(), 0xffd8);
  assert.notEqual(hash(jpg), hash(imgs[0]));
  assert.equal(jpg.includes(Buffer.from("Exif")), false);
  const marker = Buffer.from("SYNTHETIC_PRIVATE_MARKER");
  assert.ok(imgs[0].includes(marker) && !jpg.includes(marker));
  metric("sync_utc", Date.now());
  await open(0);
  await click("訂正");
  await fill("name", "架空スミレ");
  await fill("place", "小道");
  await click("端末に保存");
  await see("端末に保存しました");
  await click("本文を同期");
  await see("同期を確認しました");
  const updated = (await mine()).find((r) => r.id === view.id);
  assert.equal(updated.name, "架空スミレ");
  assert.equal(updated.image, view.image);
  await click("写真帳");
  for (const text of ["2026-05-10 08:00", "小道", "架空スミレ"]) {
    await fill("query", text);
    assert.equal(await at("article:visible").count(), 1);
  }
  await click("開く");
  await exportCheck(0);
  await open(10);
  p.once("dialog", (d) => d.accept());
  await click("ごみ箱に移す");
  await see("写真帳・10件");
  await click("ごみ箱へ");
  await see("ごみ箱・1件");
  await click("開く");
  await exportCheck(10);
  await click("元に戻す");
  await open(10);
  await exportCheck(10);
  assert.equal((await mine()).length, 11);
  metric("stage", 23);
}
async function expiry() {
  await click("記録する");
  await fill("title", "みどりの森");
  await click("ここで始める");
  await save(11);
  const me = await identity();
  const serverBefore = await direct("/auth/v1/user");
  assert.equal(serverBefore.status, 200);
  const ttl = me.until - Date.parse(serverBefore.headers.get("date"));
  assert.ok(ttl > 3400000 && ttl <= 3601000);
  metric("ttl_s", Math.floor(ttl / 1000));
  await ctx.setOffline(true);
  await ctx.close();
  await launch(true, me.until - Date.now() - 2000);
  await open(11);
  await exportCheck(11);
  await p.clock.setFixedTime(new Date(me.until));
  await see("期限切れ");
  assert.equal(await p.evaluate(() => Date.now()), me.until);
  await click("本文を同期");
  await see("未送信・接続");
  await p.clock.setFixedTime(new Date(me.until + 7200000));
  await click("次の記録");
  await fill("memo", "期限後の下書き");
  await click("端末に保存");
  await see("端末に保存しました");
  await ctx.setOffline(false);
  await click("本文を同期");
  await see("未送信・接続");
  assert.equal((await direct("/auth/v1/user")).status, 200);
  assert.equal((await mine()).length, 11);
  await ctx.close();
  await launch();
  await enter(a);
  await open(11);
  await exportCheck(11);
  await click("本文を同期");
  await see("同期を確認しました");
  await click("本人・同期");
  await click("同期した活動を確認");
  await see("12件");
  metric("stage", 31);
}
async function eventFlow() {
  await click("観察会");
  await fill("eventTitle", "森の朝");
  await click("回を作成");
  await see("森の朝");
  const invite = await at("code").textContent();
  await fill("eventTitle", "森の夜");
  await click("回を作成");
  await see("森の夜");
  await at("article").filter({ hasText: "森の朝" }).getByText("ここで記録").click();
  await save(12);
  await click("表示画像も同期");
  await see("同期を確認しました");
  await click("次の記録");
  await see("森の朝");
  await click("個人用に戻す");
  await see("自動送信なし");
  await fill("memo", "個人の下書き");
  await click("端末に保存");
  await see("端末に保存しました");
  const old = p;
  let release, arrive;
  const held = new Promise((ok) => {
    release = ok;
  });
  const waiting = new Promise((ok) => {
    arrive = ok;
  });
  await old.route(
    "**/rpc/my_notes",
    async (route) => {
      const response = await route.fetch();
      arrive();
      await held;
      await route.fulfill({ response }).catch(() => {});
    },
    { times: 1 },
  );
  await click("本人・同期");
  await click("同期した活動を確認");
  await waiting;
  p = await ctx.newPage();
  p.setDefaultTimeout(5500);
  await connectedPage();
  await at("#photo").waitFor();
  await logout();
  release();
  await old.locator("#status").filter({ hasText: "ゲスト" }).waitFor();
  assert.ok(!(await old.locator("body").innerText()).includes("架空スミレ"));
  assert.ok(!(await old.locator("body").innerText()).includes("個人の下書き"));
  await enter(b, true);
  await old.locator("#status").filter({ hasText: b }).waitFor();
  await click("写真帳");
  await see("写真帳・0件");
  assert.equal((await mine()).length, 0);
  await click("観察会");
  await fill("invite", invite);
  await click("参加する");
  await see("森の朝");
  assert.ok(!(await at("body").innerText()).includes("森の夜"));
  await click("投稿を見る");
  await see("参加者向け・1件");
  await at("article img").evaluate((img) => img.decode());
  const text = await at("body").innerText();
  assert.ok(text.includes("未同定") && !text.includes(memo(12)) && !text.includes("小道"));
  const cache = await p.evaluate(async () =>
    Promise.all(
      (await caches.keys()).map(async (k) =>
        (await (await caches.open(k)).keys()).map((r) => new URL(r.url).pathname),
      ),
    ),
  );
  assert.deepEqual(
    cache.flat().sort(),
    [
      "/",
      "/main.js",
      "/store.js",
      "/remote.js",
      "/style.css",
      "/manifest.webmanifest",
      "/leaf.svg",
    ].sort(),
  );
  metric("event_utc", Date.now());
  const peer = await identity();
  await ctx.setOffline(true);
  await see("共有表示を終了");
  assert.equal(await at("article").count(), 0);
  await ctx.setOffline(false);
  await click("観察会");
  await click("ここで記録");
  await fill("title", "みどりの森");
  await click("ここで始める");
  await save(13);
  await p.route(
    "**/object/views/*",
    async (route) => {
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      await route.abort();
    },
    { times: 1 },
  );
  await click("表示画像も同期");
  await see("結果不明。");
  await click("元の結果を照会");
  await see("画像の受領確認済み");
  await logout();
  assert.ok([401, 403].includes((await direct("/rest/v1/rpc/my_notes", {}, peer.token)).status));
  await enter(a);
  await click("観察会");
  p.once("dialog", (d) => d.accept());
  await p.getByRole("button", { name: /参加取消/ }).click();
  await p.getByRole("button", { name: /参加取消/ }).waitFor({ state: "detached" });
  await logout();
  await enter(b);
  await click("観察会");
  await at("#invite").waitFor();
  assert.equal(await at("article").count(), 0);
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await open(13);
  await click("表示画像を反映");
  await see("参加資格がありません");
  p.once("dialog", (d) => d.accept());
  await click("画像の反映を取りやめる");
  await see("画像の反映を取りやめました");
  await click("訂正");
  await fill("name", "端末用の名前");
  await click("端末に保存");
  await see("端末に保存しました");
  await exportCheck(13);
  assert.equal((await mine()).length, 0);
  metric("stage", 41);
  await p.evaluate(() => {
    const state = JSON.parse(localStorage.getItem("identity"));
    state.owner = "unknown";
    localStorage.setItem("identity", JSON.stringify(state));
  });
  await p.reload();
  await see("本人不明");
  await click("写真帳");
  await see("写真帳・0件");
  await click("記録する");
  await click("名前を変更");
  await fill("title", "みどりの谷");
  await click("ここで始める");
  await click("新しい場所");
  await fill("title", "みどりの丘");
  await click("ここで始める");
  await at("#field").selectOption({ label: "みどりの谷" });
  await at("#photo").setInputFiles({ name: "flower.png", mimeType: "image/png", buffer: imgs[1] });
  await click("端末に保存");
  await see("端末に保存しました");
  await see("みどりの谷");
  await exportCheck(1);
  metric("stage", 42);
  await click("次の記録");
  await fill("memo", "残すゲスト記録");
  await click("端末に保存");
  await see("端末に保存しました");
  await click("本人・同期");
  await fill("alias", b);
  await fill("password", password);
  const checkboxes = at("input[type=checkbox]");
  await checkboxes.nth(0).check();
  await checkboxes.nth(1).check();
  await p.evaluate(() => {
    let count = 0;
    const old = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (++count === 2) {
        IDBObjectStore.prototype.put = old;
        this.transaction.abort();
        return;
      }
      return old.apply(this, args);
    };
  });
  p.once("dialog", (d) => d.accept());
  await click("ログイン");
  await see("移動できません");
  await click("写真帳");
  await see("写真帳・2件");
  await click("本人・同期");
  await fill("alias", b);
  await fill("password", password);
  await at("label").filter({ hasText: "残すゲスト記録" }).waitFor();
  await at("label")
    .filter({ has: at("img") })
    .locator("input[type=checkbox]")
    .check();
  p.once("dialog", (d) => d.accept());
  await click("ログイン");
  await at("#status").filter({ hasText: b }).waitFor();
  await at("#photo").waitFor();
  await click("写真帳");
  await see("写真帳・2件");
  assert.equal((await mine()).length, 0);
  await logout();
  await click("写真帳");
  await see("写真帳・1件");
  await see("残すゲスト記録");
  metric("stage", 43);
}
try {
  const t = Date.now();
  await launch();
  await fill("title", "みどりの森");
  await click("ここで始める");
  await save(0);
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  metric("first_ms", Date.now() - t);
  metric("first_utc", Date.now());
  await offline();
  await failure();
  await online();
  await expiry();
  await eventFlow();
} catch (error) {
  for (const match of String(error.stack).matchAll(/walk\.mjs:(\d+):/g)) {
    metric("walk_failure_line", Number(match[1]));
  }
  throw error;
} finally {
  await ctx?.close();
  server.closeAllConnections();
  server.close();
}
