import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));
process.chdir(root);
assert.equal(process.argv.length, 2, "Set B1_DEPLOY_ORIGIN in the environment to build for HTTPS");
const sourceOrigin = "http://127.0.0.1:58632";
const deployOrigin = process.env.B1_DEPLOY_ORIGIN;
if (deployOrigin !== undefined) {
  const url = new URL(deployOrigin);
  assert(url.protocol === "https:" && url.origin === deployOrigin,
    "B1_DEPLOY_ORIGIN must be a canonical HTTPS origin with no path, query or credentials");
}
const origin = deployOrigin ?? "http://127.0.0.1:58633";
const require = createRequire(import.meta.url);
const tsc = realpathSync(process.env.B1_TYPESCRIPT_CLI || require.resolve("typescript/bin/tsc"));
const compiler = JSON.parse(readFileSync(join(dirname(tsc), "../package.json")));
assert.equal(compiler.version, "5.9.3", "Use the locked TypeScript version");
if (existsSync(".compiled")) assert(lstatSync(".compiled").isDirectory(), "Use a clean compiler output directory");
const compiled = spawnSync(process.execPath, [tsc], { stdio: "inherit" });
assert.equal(compiled.status, 0, "TypeScript compilation failed");

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const staticFiles = ["index.html", "style.css", "manifest.webmanifest", "leaf.svg", "device.js", "vault.js"];
const outputs = new Map(staticFiles.map(name => {
  const source = name === "index.html" ? "app/device.html" : (name.endsWith(".js") ? ".compiled/" : "app/") + name;
  return [name, readFileSync(source)];
}));
const replaceOnce = (text, from, to) => {
  assert.equal(text.split(from).length, 2, `Expected one source marker: ${from}`);
  return text.replace(from, to);
};
const script = outputs.get("device.js").toString("utf8");
assert.match(script, /const syntheticRemoval = false;/);
outputs.set("device.js", Buffer.from(replaceOnce(replaceOnce(script,
  "const basicOnly = false;", "const basicOnly = true;"), sourceOrigin, origin)));
outputs.set("index.html", Buffer.from(replaceOnce(outputs.get("index.html").toString("utf8"),
  '<button id="vault">原本整理</button>', '<template id="vault"></template>')));
const template = replaceOnce(readFileSync("app/device-sw.js", "utf8"), sourceOrigin, origin);
const assets = Object.fromEntries([...outputs].map(([name, bytes]) => [name === "index.html" ? "/" : "/" + name, sha(bytes)]));
const revision = sha(JSON.stringify(assets) + template).slice(0, 24);
outputs.set("sw.js", Buffer.from(replaceOnce(replaceOnce(template, "REVISION", revision), "ASSET_DIGESTS", JSON.stringify(assets))));

const directory = deployOrigin === undefined ? "dist-basic" : "dist-https";
mkdirSync(directory, { recursive: true });
assert(lstatSync(directory).isDirectory(), "Use a clean distribution directory");
for (const name of readdirSync(directory)) {
  const entry = lstatSync(join(directory, name));
  assert(outputs.has(name) && entry.isFile() && entry.nlink === 1, "Use a clean distribution directory");
}
for (const [name, bytes] of outputs) writeFileSync(join(directory, name), bytes);
console.log(`Generated ${outputs.size} B1 assets`);
