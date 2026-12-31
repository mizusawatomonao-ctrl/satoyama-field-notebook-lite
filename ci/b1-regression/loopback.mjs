import { createServer } from "node:http";
import { readFileSync } from "node:fs";

export const host = "127.0.0.1:58633";
export const port = 58633;
export const origin = "http://" + host;
export const contentSecurityPolicy = "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'self'; media-src blob:; img-src 'self' blob:; manifest-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const types = {
  "index.html": "text/html", "device.js": "text/javascript", "vault.js": "text/javascript",
  "sw.js": "text/javascript", "leaf.svg": "image/svg+xml", "style.css": "text/css",
  "manifest.webmanifest": "application/manifest+json"
};

export function readAssets(directory) {
  return new Map(Object.keys(types).map(name => [name, readFileSync(new URL(name, directory))]));
}

export function loopbackServer(files, { onDenied = () => {}, unavailable = () => false } = {}) {
  return createServer((request, response) => {
    const name = request.url === "/" ? "index.html" : request.url.slice(1);
    const isStatic = Object.hasOwn(types, name) && files.has(name);
    const hasBody = Boolean(Number(request.headers["content-length"]) || request.headers["transfer-encoding"]);
    const noCredentials = !request.headers.authorization && !request.headers.cookie;
    const cleanGet = request.method === "GET" && request.headers.host === host && !hasBody && noCredentials;
    if (cleanGet && request.url === "/favicon.ico") return response.writeHead(404).end();
    if (!cleanGet || !isStatic) {
      onDenied({ method: request.method, allowedPath: isStatic, hasBody, noCredentials });
      return response.writeHead(404).end();
    }
    if (unavailable(name)) return response.writeHead(503).end();
    response.writeHead(200, {
      "Cache-Control": "no-store",
      "Content-Type": `${types[name]}; charset=utf-8`,
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": contentSecurityPolicy
    }).end(files.get(name));
  });
}
