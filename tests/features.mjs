import assert from "node:assert/strict";
import { once } from "node:events";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { loopbackServer, origin, port, readAssets } from "../loopback.mjs";

const require = createRequire(import.meta.url);
const playwright = process.env.B1_PLAYWRIGHT_CORE || "playwright-core";
assert.equal(require(playwright + "/package.json").version, "1.63.0");
const { chromium } = require(playwright);
const distribution = readAssets(new URL("../dist-basic/", import.meta.url));
const paths = new Set(["/", "/favicon.ico", ...Array.from(distribution.keys(), name => "/" + name)]);
const photo = fileURLToPath(new URL("sample/input/a.png", import.meta.url));
const denied = [];
const server = loopbackServer(distribution, { onDenied: event => denied.push(event) });
const listening = once(server, "listening");
server.listen(port, "127.0.0.1");
await listening;
let browser;

try {
  browser = await chromium.launch({
    executablePath: process.env.B1_CHROMIUM_PATH || undefined,
    chromiumSandbox: true,
    args: ["--disable-background-networking", "--disable-component-update", "--disable-extensions",
      "--disable-sync", "--proxy-server=http://127.0.0.1:1", "--proxy-bypass-list=127.0.0.1",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  });
  const context = await browser.newContext();
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && !request.postData() &&
        ((url.origin === origin && url.href === origin + url.pathname && paths.has(url.pathname)) ||
          url.href.startsWith("blob:" + origin + "/"))) {
      return route.continue();
    }
    denied.push("route");
    await route.abort("blockedbyclient");
  });
  await context.routeWebSocket("**/*", socket => {
    denied.push("WebSocket");
    return socket.close();
  });
  const page = await context.newPage();
  await page.goto(origin + "/");
  await page.waitForFunction(() => document.querySelector("#status")?.textContent.includes("圏外準備済"));
  const memo = "一度だけ保存する合成の観察";
  await page.locator("#memo").fill(memo);
  await page.locator("#photo").setInputFiles(photo);
  await page.locator("#save").evaluate(button => {
    button.click();
    button.click();
  });
  await page.getByText("端末に保存しました", { exact: true }).waitFor();
  await page.locator("#list").click();
  await page.getByRole("heading", { name: "写真帳・1件", exact: true }).waitFor();
  await page.locator("main article").filter({ hasText: memo })
    .getByRole("button", { name: "開く", exact: true }).click();
  const picker = page.locator("#check");
  await picker.waitFor();
  await page.evaluate(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      if (document.querySelector("#check")?.files.item(0) !== this) return original.call(this);
      File.prototype.arrayBuffer = original;
      return new Promise((resolve, reject) => {
        window.releaseSelectedFile = () => original.call(this).then(resolve, reject);
      });
    };
  });
  await picker.setInputFiles(photo);
  await page.waitForFunction(() => typeof window.releaseSelectedFile === "function");
  await picker.evaluate(input => {
    input.dispatchEvent(new Event("cancel"));
    return window.releaseSelectedFile();
  });
  await page.waitForFunction(() => !document.querySelector("main").inert);
  assert.equal(await picker.evaluate(input => input.files.length), 0);
  assert.equal(await page.locator("#message").innerText(), "照合を取り消しました");
  await picker.setInputFiles(photo);
  await page.getByText("原本と一致・サイズとSHA-256を照合しました", { exact: true }).waitFor();
  assert.deepEqual(denied, []);
} finally {
  try {
    await browser?.close();
  } finally {
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}
console.log("PASS-B1-FEATURES");
