import { readFileSync, copyFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const hash = createHash("sha256");
for (const file of [
  "index.html",
  "style.css",
  "manifest.webmanifest",
  "leaf.svg",
  "main.js",
  "store.js",
  "remote.js",
]) {
  if (!file.endsWith(".js")) copyFileSync("app/" + file, "dist/" + file);
  hash.update(readFileSync("dist/" + file));
}
const sw = readFileSync("app/sw.js", "utf8");
writeFileSync("dist/sw.js", sw.replace("REVISION", hash.update(sw).digest("hex").slice(0, 16)));
