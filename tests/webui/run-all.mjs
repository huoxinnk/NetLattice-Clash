/*
 * run-all.mjs — run every dependency-free WebUI test in one go.
 *
 *   node tests/webui/run-all.mjs
 *
 * Uses spawnSync(..., {stdio:'inherit'}) (no pipes) so it also works in
 * sandboxes that forbid anonymous pipes, like the one this was authored in.
 * Note: `node --test` is intentionally not used by this runner because its
 * file runner spawns child processes with pipes; unit.test.mjs runs fine when
 * invoked directly, with node:test executing in-process.
 */

import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(here, "../..");
const node = process.execPath;
const dom = path.join(here, "dom-e2e.mjs");

const runs = [
  { name: "unit: bytes / format / bridge / upload / mock", args: [path.join(here, "unit.test.mjs")] },
  { name: "static: CSP, remote resources, XSS sinks, syntax", args: [path.join(here, "static-check.mjs")] },
  { name: "dom: full running flow", args: [dom, "--mode=full"] },
  { name: "dom: polling pause/resume + status errors", args: [dom, "--mode=polling"] },
  { name: "dom: preview mode (?demo=1)", args: [dom, "--mode=demo"] },
  { name: "dom: missing bridge empty state", args: [dom, "--mode=unsupported"] },
  { name: "dom: first status command fails", args: [dom, "--mode=boot-error"] },
  { name: "dom: stored dark theme at boot", args: [dom, "--mode=scenario", "--scenario=running", "--theme=dark"] },
  ...["daemon-down", "unconfigured", "no-apps", "error", "starting", "waiting", "long"].map((scenario) => ({
    name: `dom: scenario ${scenario}`,
    args: [dom, "--mode=scenario", `--scenario=${scenario}`],
  })),
];

let failures = 0;
const startedAll = Date.now();
for (const run of runs) {
  console.log(`\n########## ${run.name} ##########`);
  const started = Date.now();
  const result = spawnSync(node, run.args, { cwd: projectRoot, stdio: "inherit" });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (result.error || result.status !== 0) {
    failures += 1;
    console.error(`FAILED (${result.error ? result.error.code || result.error.message : `exit ${result.status}`}) in ${seconds}s: ${run.name}`);
  } else {
    console.log(`ok (${seconds}s)`);
  }
}

console.log(`\n==============================================`);
console.log(`run-all: ${runs.length - failures}/${runs.length} groups passed in ${((Date.now() - startedAll) / 1000).toFixed(1)}s`);
if (failures) {
  console.error(`run-all: ${failures} group(s) FAILED`);
  process.exitCode = 1;
}
