import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/check-code-size.mjs", import.meta.url));

function runCheck(root: string) {
  return spawnSync(process.execPath, [SCRIPT, "--root", root], { encoding: "utf8" });
}

function makeLines(count: number): string {
  return `${Array.from({ length: count }, (_, i) => `export const line${i} = ${i};`).join("\n")}\n`;
}

describe("check-code-size", () => {
  it("passes when source files are at or below 800 lines and ignores *.test.ts", () => {
    const dir = mkdtempSync(join(tmpdir(), "code-size-pass-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      mkdirSync(join(dir, "scripts"), { recursive: true });
      writeFileSync(join(dir, "src/at-limit.ts"), makeLines(800));
      writeFileSync(join(dir, "scripts/helper.mjs"), makeLines(50));
      writeFileSync(join(dir, "src/large.test.ts"), makeLines(1200));

      const res = runCheck(dir);
      assert.equal(res.status, 0, res.stderr);
      assert.match(res.stdout, /2 files checked/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails when a source file exceeds 800 lines", () => {
    const dir = mkdtempSync(join(tmpdir(), "code-size-fail-"));
    try {
      mkdirSync(join(dir, "src"), { recursive: true });
      writeFileSync(join(dir, "src/too-big.ts"), makeLines(801));

      const res = runCheck(dir);
      assert.equal(res.status, 1);
      assert.match(res.stderr, /too-big\.ts: 801 lines/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
