import { createServer } from "node:http";
import { readFileSync } from "node:fs";
const host = "127.0.0.1:57490";
const types = {
  js: "text/javascript",
  css: "text/css",
  html: "text/html",
  svg: "image/svg+xml",
  webmanifest: "application/manifest+json",
};
const paths = [
  "index.html",
  "style.css",
  "manifest.webmanifest",
  "leaf.svg",
  "main.js",
  "store.js",
  "remote.js",
  "sw.js",
];
if (process.env.SUPABASE_URL && process.env.SUPABASE_URL !== "http://127.0.0.1:57481")
  throw Error("Local only");
const key = process.env.SUPABASE_ANON_KEY;
if (
  key &&
  !key.startsWith("sb_publishable_") &&
  JSON.parse(Buffer.from(key.split(".")[1], "base64url")).role !== "anon"
)
  throw Error("Public client only");
export function start() {
  return createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' blob:; connect-src 'self' http://127.0.0.1:57481; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    const file = req.url === "/" ? "index.html" : req.url.slice(1);
    if (
      req.headers.host !== host ||
      req.method !== "GET" ||
      (!paths.includes(file) && file !== "client")
    ) {
      res.writeHead(404).end();
      return;
    }
    if (file === "client") {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify(key || ""));
      return;
    }
    res.setHeader("Content-Type", types[file.split(".").pop()] + "; charset=utf-8");
    res.end(readFileSync("dist/" + file));
  }).listen(57490, "127.0.0.1");
}
if (import.meta.main) start();
