import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const run = join(root, "ci/b1-quality.mjs");
const results = process.env.B1_REGRESSION_RESULTS
  ? resolve(process.env.B1_REGRESSION_RESULTS)
  : join(root, ".test-results");
for (const args of [["light", root], ["e2e", root, results]]) {
  const test = spawnSync(process.execPath, [run, ...args], { cwd: root, stdio: "inherit" });
  if (test.error) throw test.error;
  assert.equal(test.status, 0, "B1 quality stage failed: " + args[0]);
}
