/**
 * Enforces a maximum line count for source and script files (`src/`, `scripts/`).
 * Excludes `*.test.ts` files.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const MAX_FILE_LINES = 800;

const SCAN_DIRS = ["src", "scripts"];
const SOURCE_EXTS = new Set([".ts", ".js", ".mjs"]);

function parseRootArg(argv) {
  const idx = argv.indexOf("--root");
  if (idx !== -1 && argv[idx + 1]) {
    return argv[idx + 1];
  }
  return fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]+$/, "");
}

function collectFiles(dir, files) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      collectFiles(full, files);
      continue;
    }
    if (!entry.isFile()) continue;
    if (entry.name.endsWith(".test.ts")) continue;
    if (SOURCE_EXTS.has(extname(entry.name))) {
      files.push(full);
    }
  }
}

function countLines(content) {
  if (content.length === 0) return 0;
  const lines = content.split("\n");
  return content.endsWith("\n") ? lines.length - 1 : lines.length;
}

const root = parseRootArg(process.argv.slice(2));
const files = [];
for (const relDir of SCAN_DIRS) {
  collectFiles(join(root, relDir), files);
}
files.sort();

const violations = [];
let maxSeen = 0;
for (const file of files) {
  const lines = countLines(readFileSync(file, "utf8"));
  if (lines > maxSeen) maxSeen = lines;
  if (lines > MAX_FILE_LINES) {
    violations.push({ path: relative(root, file), lines });
  }
}

if (violations.length > 0) {
  console.error(`Code-size guardrail failed (limit: ${MAX_FILE_LINES} lines):`);
  for (const v of violations) {
    console.error(`  ${v.path}: ${v.lines} lines (exceeds ${MAX_FILE_LINES})`);
  }
  process.exitCode = 1;
} else {
  console.log(
    `check:code-size: ok (${files.length} files checked, max ${maxSeen} lines <= ${MAX_FILE_LINES})`,
  );
}
