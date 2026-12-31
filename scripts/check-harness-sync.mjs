import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkHarnessSync, DEFAULT_SIBLING_REPOS } from "../src/harness-sync.ts";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]+$/, "");
const strict = process.argv.includes("--strict");
const rawParent = dirname(root);
const parentDir = basename(rawParent) === ".worktrees" ? dirname(dirname(rawParent)) : rawParent;

const siblings = [];
const missing = [];
for (const name of DEFAULT_SIBLING_REPOS) {
  const candidate = join(parentDir, name);
  if (existsSync(join(candidate, ".git"))) {
    siblings.push({ name, root: candidate });
  } else {
    missing.push(name);
  }
}

if (strict && missing.length > 0) {
  console.error(`Missing sibling checkouts under ${parentDir}: ${missing.join(", ")}`);
  process.exit(1);
}

const findings = checkHarnessSync(root, siblings);
if (findings.length > 0) {
  for (const f of findings) {
    console.error(`[${f.repo}] ${f.file} (${f.rule}): ${f.message}`);
  }
  console.error(`\nHarness sync check failed: ${findings.length} finding(s)`);
  process.exit(1);
}

const checked = [".github", ...siblings.map((s) => s.name)].join(", ");
console.log(`Harness sync check passed (${checked})`);
