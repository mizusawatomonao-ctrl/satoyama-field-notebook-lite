import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [, , mode, checkout, results, profiles] = process.argv;
assert(["lock", "light", "e2e"].includes(mode) && checkout, "Usage: node b1-quality.mjs lock|light|e2e <checkout> [isolated evidence] [short isolated browser state]");
const work = realpathSync(checkout);
const regression = fileURLToPath(new URL("./b1-regression/", import.meta.url));
const require = createRequire(import.meta.url);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const fixtureNames = ["a.png", "b.png", "c.webm"];
const fixturePath = name => "tests/sample/input/" + name;
const generatedNames = ["device.js", "index.html", "leaf.svg", "manifest.webmanifest", "style.css", "sw.js", "vault.js"];
const staticInputs = [".gitattributes", ".gitignore", "README.md", "app", "tests", "build.mjs",
  "loopback.mjs", "package-lock.json", "package.json", "start.mjs", "tsconfig.json"];
const compilerVersion = "5.9.3";
const playwrightVersion = "1.63.0";
const approvedPackages = {
  "playwright-core": {
    version: playwrightVersion,
    integrity: "sha512-rYCsBF/M5HjUch52bbtVONEFjv6Xu8sm8h72dNlR5bzIE1fvC/bxgspzkjSfU+MweEMmPM8KJebG6nnyxo5mCg=="
  },
  typescript: {
    version: compilerVersion,
    integrity: "sha512-jl1vZzPDinLr9eUt3J/t7V6FgNEw9QjvBPdysz9KfQDD41fQrC2Y4vKQdiaUpFT4bXlb1RHhLpp8wtm6M5TgSw=="
  }
};
const approvedVersions = Object.fromEntries(Object.entries(approvedPackages).map(([key, value]) => [key, value.version]));
const retainedEnvironment = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  /^(systemroot|windir|localappdata|temp|tmp|userprofile|programfiles|programdata|path|comspec|home|ci|playwright_browsers_path|b1_chromium_path|b1_typescript_cli|b1_playwright_core)$/i.test(key)));
const pass = stage => console.log(`B1-QUALITY ${stage} PASS`);
const read = name => {
  const path = join(work, name);
  assert(lstatSync(path).isFile(), "Expected a regular file");
  return readFileSync(path);
};
const json = name => JSON.parse(read(name).toString("utf8"));
const merge = (base, child) => base ? base + "/" + child : child;
function checkedPath(name) {
  const segments = name.split("/");
  assert(segments.every(segment => /^[A-Za-z0-9._-]+$/.test(segment) && segment !== "." && segment !== ".."));
  assert(!/(?:^|\/)(?:\.env(?:\.|$)|\.npmrc$|\.netrc$|\.(?:git|aws|ssh|codex|test-results|compiled)(?:\/|$)|(?:logs|private|profiles?|node_modules|dist-basic)(?:\/|$)|[^/]+\.(?:log|sqlite3?|pem|pfx|p12|key|zip|tar|gz|map)$)/i.test(name),
    "Non-public path in B1 inputs");
  return name;
}
function list(name) {
  checkedPath(name);
  const path = join(work, name);
  const info = lstatSync(path);
  if (info.isFile()) return [name];
  assert(info.isDirectory(), "Only regular B1 input files or directories are accepted");
  return readdirSync(path).sort().flatMap(child => list(merge(name, child)));
}
function child(args, cwd = work, env = retainedEnvironment, log) {
  const execution = spawnSync(process.execPath, args, { cwd, env, encoding: "utf8", timeout: 3 * 60 * 1000,
    maxBuffer: 8 * 1024 * 1024, windowsHide: true });
  if (log) writeFileSync(log, (execution.stdout || "") + (execution.stderr || ""), { mode: 0o600 });
  assert.equal(execution.status, 0, "Child failed or exceeded a finite execution budget");
  return execution.stdout;
}
function lock() {
  const pkg = json("package.json");
  const sealed = json("package-lock.json");
  assert.equal(pkg.type, "module");
  assert.equal(pkg.private, true);
  assert.equal(sealed.lockfileVersion, 3);
  assert.deepEqual(pkg.devDependencies, approvedVersions);
  assert.deepEqual(Object.keys(sealed.packages).sort(), ["", "node_modules/playwright-core", "node_modules/typescript"]);
  const baseline = sealed.packages[""];
  assert.equal(baseline.name, pkg.name);
  assert.equal(baseline.version, pkg.version);
  assert.deepEqual(baseline.devDependencies, approvedVersions);
  for (const manifest of [pkg, baseline, ...Object.keys(approvedPackages).map(name => sealed.packages["node_modules/" + name])])
    for (const key of ["dependencies", "peerDependencies", "optionalDependencies", "bundleDependencies",
      "bundledDependencies", "overrides", "resolutions", "workspaces"]) assert(!Object.hasOwn(manifest, key), "Unexpected package resolution configuration");
  assert(!sealed.dependencies, "Unexpected duplicate lock dependency map");
  for (const [name, pin] of Object.entries(approvedPackages)) {
    const found = sealed.packages["node_modules/" + name];
    assert.equal(found.version, pin.version);
    assert.equal(found.integrity, pin.integrity);
    assert.equal(found.resolved, `https://registry.npmjs.org/${name}/-/${name}-${pin.version}.tgz`);
    assert.equal(found.dev, true);
    assert(!found.link && !found.hasInstallScript && !found.inBundle, "Unexpected package execution or link");
  }
}
function disclosure(files) {
  const secretForms = [
    /-----BEGIN [A-Z0-9 -]*(?:PRIVATE KEY|CERTIFICATE|PGP MESSAGE)(?: BLOCK)?-----/,
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_\w{50,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}|xox[baprs]-[\w-]{16,}|sk-(?:proj-)?[\w-]{25,}|sk_(?:live|test)_\w{12,})\b/,
    /\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}\b/,
    /\b(?:password|passwd|client[_-]?secret|api[_-]?key|service[_-]?role[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?token)\b["']?\s*[:=]\s*["']?[A-Za-z0-9+/=_-]{12,}/i,
    /\b(?:Bearer|Basic)\s+[A-Za-z0-9+/.=_-]{16,}/i,
    /\b(?:https?|postgres(?:ql)?|mongodb(?:\+srv)?):\/\/[^\s/@'":]+:[^\s/@'"]+@/i,
    /[?&](?:X-Amz-(?:Credential|Signature|Security-Token)|X-Goog-(?:Credential|Signature)|sig|access_token)=[\w/%+.-]{8,}/i,
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i,
    /(?:[a-z]:[\\/](?:Users|Documents and Settings)[\\/]|\/(?:home|Users)\/[\w.-]+|S-1-5-21-(?:\d+-){2,}\d+|\b(?:GPSLatitude|GPSLongitude)\b)/i,
    /(?:\.codex-attachments|\.r\d+-[0-9a-f]{3,}|SFN-Lite-Experiment-\d+|run-\d{8}T\d{6}Z[-_]|PRIVATE_R\d+_HANDOFF_COMPLETE)/i,
    /(?:^PASS-B1\s+\S+\s+requests\s+\d+\s+rejected\s+\d+|^Traffic classes \{)/im,
    /(?:data:(?:application\/(?:octet-stream|zip)|image\/\w+|text\/plain);base64,)[A-Za-z0-9+/_-]{24,}/i
  ];
  for (const file of files) {
    if (fixtureNames.some(name => file === fixturePath(name))) continue;
    const text = new TextDecoder("utf-8", { fatal: true }).decode(read(file));
    assert(!text.includes("\0"), "Unknown binary in candidate");
    const rule = secretForms.findIndex(regex => regex.test(text));
    assert(rule < 0, `Sensitive content signature ${rule + 1}`);
  }
}
function compiler() {
  const cli = realpathSync(process.env.B1_TYPESCRIPT_CLI || join(work, "node_modules/typescript/bin/tsc"));
  const directory = dirname(dirname(cli));
  const metadata = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  assert.equal(metadata.name, "typescript");
  assert.equal(metadata.version, compilerVersion);
  return { cli, ts: require(join(directory, "lib/typescript.js")) };
}
function lint(ts, file, input) {
  const source = ts.createSourceFile(file, input, ts.ScriptTarget.ES2022, true);
  const diagnostics = source.parseDiagnostics.map(item => ["parser", item.start || 0]);
  if (/@ts-(?:ignore|nocheck|expect-error)\b/.test(input)) diagnostics.push(["type-suppression", 0]);
  const mark = (name, node) => diagnostics.push([name, node.getStart(source)]);
  function scan(node) {
    if (ts.isDebuggerStatement(node)) mark("debugger", node);
    if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isIdentifier(node.expression) &&
        ["eval", "Function"].includes(node.expression.text)) mark("dynamic-code", node);
    if (ts.isBinaryExpression(node) &&
        [ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken].includes(node.operatorToken.kind))
      mark("strict-equality", node);
    if ((ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node)) &&
        ts.isBinaryExpression(node.expression) && node.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken)
      mark("assignment-in-condition", node);
    if (ts.isObjectLiteralExpression(node)) {
      const keys = new Set();
      for (const property of node.properties) {
        const key = property.name;
        if (!key || ts.isGetAccessorDeclaration(property) || ts.isSetAccessorDeclaration(property) ||
            !(ts.isIdentifier(key) || ts.isStringLiteral(key) || ts.isNumericLiteral(key))) continue;
        if (keys.has(key.text)) mark("duplicate-property", property);
        keys.add(key.text);
      }
    }
    ts.forEachChild(node, scan);
  }
  scan(source);
  return diagnostics.map(([name, at]) => `${file}:${source.getLineAndCharacterOfPosition(at).line + 1}:${name}`);
}
function typeConfiguration(ts, sourceFiles) {
  const configured = ts.readConfigFile(join(work, "tsconfig.json"), ts.sys.readFile);
  assert(!configured.error && !configured.config.extends && !configured.config.references, "Unexpected external TypeScript configuration");
  const data = ts.parseJsonConfigFileContent(configured.config, ts.sys, work);
  assert.equal(data.errors.length, 0);
  assert.equal(data.options.strict, true);
  assert(!data.options.noCheck && !data.options.noResolve, "Unchecked TypeScript configuration");
  assert.deepEqual(data.fileNames.map(path => resolve(path)).sort(),
    sourceFiles.filter(path => path.endsWith(".ts")).map(path => resolve(work, path)).sort());
  return data.options;
}
const once = (text, from, to) => {
  assert.equal(text.split(from).length, 2, "Expected one structural generation marker");
  return text.replace(from, to);
};
function staticOutputs(ts, options) {
  assert.deepEqual(readdirSync(join(work, "dist-basic")).sort(), generatedNames);
  const originBefore = "127.0.0.1:58632";
  const origin = "127.0.0.1:58633";
  const compile = name => {
    const filename = "app/" + name + ".ts";
    const result = ts.transpileModule(read(filename).toString("utf8"), {
      compilerOptions: options, fileName: join(work, filename), reportDiagnostics: true
    });
    assert.equal(result.diagnostics?.length, 0);
    return result.outputText;
  };
  const device = compile("device");
  assert.match(device, /const syntheticRemoval = false;/);
  const built = new Map([
    ["/", Buffer.from(once(read("app/device.html").toString("utf8"),
      '<button id="vault">原本整理</button>', '<template id="vault"></template>'))],
    ["/style.css", read("app/style.css")],
    ["/manifest.webmanifest", read("app/manifest.webmanifest")],
    ["/leaf.svg", read("app/leaf.svg")],
    ["/device.js", Buffer.from(once(once(device, "const basicOnly = false;", "const basicOnly = true;"), originBefore, origin))],
    ["/vault.js", Buffer.from(compile("vault"))]
  ]);
  const template = once(read("app/device-sw.js").toString("utf8"), originBefore, origin);
  const hashes = Object.fromEntries([...built].map(([path, bytes]) => [path, sha(bytes)]));
  const revision = sha(JSON.stringify(hashes) + template).slice(0, 24);
  built.set("/sw.js", Buffer.from(once(once(template, "REVISION", revision), "ASSET_DIGESTS", JSON.stringify(hashes))));
  for (const [path, expected] of built) {
    const name = path === "/" ? "index.html" : path.slice(1);
    assert(read("dist-basic/" + name).equals(expected), "Generated asset differs from checked inputs: " + name);
  }
}

lock();
pass("lock");
if (mode === "light") {
  const files = staticInputs.flatMap(list);
  disclosure(files);
  child([join(regression, "fixtures.mjs"), work]);
  const snapshot = new Map(files.map(path => [path, sha(read(path))]));
  const { cli, ts } = compiler();
  const sourceFiles = files.filter(path => /\.(?:m?js|ts)$/.test(path));
  const options = typeConfiguration(ts, sourceFiles);
  child([cli, "--noEmit", "--strict"]);
  pass("types");
  const violations = sourceFiles.flatMap(path => lint(ts, path, read(path).toString("utf8")));
  assert.equal(lint(ts, "control.ts", "const x = { a: 1, a: 2 }; if (x == null) debugger; eval('1');").length, 4);
  assert.equal(violations.length, 0, violations.join(", "));
  pass("lint");
  child(["build.mjs"], work, { ...retainedEnvironment, B1_TYPESCRIPT_CLI: cli });
  pass("build");
  staticOutputs(ts, options);
  pass("static");
  disclosure(generatedNames.map(name => "dist-basic/" + name));
  assert.deepEqual(staticInputs.flatMap(list), files);
  for (const [path, digest] of snapshot) assert.equal(sha(read(path)), digest, "An input changed during quality execution");
  pass("disclosure");
  const results = child(["--test-reporter=tap", join(regression, "unit.mjs"), join(work, "dist-basic")]);
  assert.match(results, /^# pass 6$/m);
  assert.match(results, /^# fail 0$/m);
  pass("unit");
} else if (mode === "e2e") {
  assert(results, "Use a separate writeable evidence directory");
  const parent = resolve(results);
  mkdirSync(parent, { recursive: true });
  const scratch = mkdtempSync(join(parent, "b1-regression-"));
  const profileBase = resolve(profiles || parent);
  mkdirSync(profileBase, { recursive: true });
  const browserResults = mkdtempSync(join(realpathSync(profileBase), "br-"));
  const paths = [
    ...["tests/browser.mjs", "tests/purge.mjs", "loopback.mjs"].map(name => [join(regression, name), name]),
    ...fixtureNames.map(name => [join(work, fixturePath(name)), fixturePath(name)]),
    ...generatedNames.map(name => [join(work, "dist-basic", name), "dist-basic/" + name])
  ];
  for (const [from, to] of paths) {
    assert(lstatSync(from).isFile());
    const destination = join(scratch, to);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(from, destination);
  }
  const packageRoot = realpathSync(process.env.B1_PLAYWRIGHT_CORE || join(work, "node_modules/playwright-core"));
  const env = { ...retainedEnvironment, B1_PLAYWRIGHT_CORE: packageRoot };
  for (const name of ["nojs", "basic", "faults", "purge-r8", "update", "csp"]) {
    const out = child(["tests/browser.mjs", name], scratch,
      { ...env, B1_REGRESSION_RESULTS: browserResults }, join(scratch, name + ".log"));
    const markers = out.split(/\r?\n/).filter(line => line.startsWith("PASS-B1 "));
    assert.equal(markers.length, 1);
    assert(new RegExp(`^PASS-B1 ${name} requests [1-9][0-9]* rejected 0$`).test(markers[0]));
    console.log(`B1-REGRESSION ${name} PASS`);
  }
  const features = join(work, "tests/features.mjs");
  if (existsSync(features)) {
    assert(lstatSync(features).isFile());
    const out = child(["tests/features.mjs"], work,
      { ...env, B1_REGRESSION_RESULTS: browserResults }, join(scratch, "features.log"));
    assert.equal(out.split(/\r?\n/).filter(line => line === "PASS-B1-FEATURES").length, 1);
    console.log("B1-FEATURES PASS");
  }
  pass("e2e");
}
