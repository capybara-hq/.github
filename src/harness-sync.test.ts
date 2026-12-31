import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { CANONICAL_HOOKS, checkHarnessSync, REQUIRED_BIOME_RULES } from "./harness-sync.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "capybara-harness-sync-"));
  tempDirs.push(dir);
  return dir;
}

function makeValidBiome(): string {
  const rules: Record<string, Record<string, string>> = {};
  for (const [group, rule] of REQUIRED_BIOME_RULES) {
    rules[group] ??= {};
    rules[group][rule] = "error";
  }
  return JSON.stringify(
    {
      formatter: { indentStyle: "space", indentWidth: 2, lineWidth: 100 },
      javascript: { formatter: { quoteStyle: "double" } },
      linter: { enabled: true, rules },
    },
    null,
    2,
  );
}

function seedRepo(root: string): void {
  mkdirSync(join(root, ".githooks"), { recursive: true });
  mkdirSync(join(root, ".agents/skills"), { recursive: true });
  mkdirSync(join(root, ".claude"), { recursive: true });
  for (const hook of CANONICAL_HOOKS) {
    writeFileSync(join(root, ".githooks", hook), `#!/usr/bin/env bash\n# ${hook}\n`, "utf8");
  }
  writeFileSync(join(root, "biome.json"), makeValidBiome(), "utf8");
  writeFileSync(join(root, "AGENTS.md"), "# AGENTS\n", "utf8");
  writeFileSync(join(root, "CLAUDE.md"), "@AGENTS.md\n", "utf8");
  symlinkSync("../.agents/skills", join(root, ".claude/skills"));
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("checkHarnessSync", () => {
  it("passes when canonical and sibling repos match", () => {
    const base = makeTempDir();
    const canonical = join(base, "github");
    const sibling = join(base, "core");
    seedRepo(canonical);
    seedRepo(sibling);

    assert.deepEqual(checkHarnessSync(canonical, [{ name: "core", root: sibling }]), []);
  });

  it("reports hook drift, missing biome rules, and broken agent entrypoints", () => {
    const base = makeTempDir();
    const canonical = join(base, "github");
    const sibling = join(base, "core");
    seedRepo(canonical);
    seedRepo(sibling);

    writeFileSync(join(sibling, ".githooks/pre-commit"), "# modified\n", "utf8");
    writeFileSync(
      join(sibling, "biome.json"),
      JSON.stringify({ formatter: { indentStyle: "tab", indentWidth: 2, lineWidth: 80 } }),
      "utf8",
    );
    writeFileSync(join(sibling, "CLAUDE.md"), "no pointer\n", "utf8");

    const findings = checkHarnessSync(canonical, [{ name: "core", root: sibling }]);
    const rules = new Set(findings.map((f) => f.rule));
    assert.ok(rules.has("harness-hook-drift"));
    assert.ok(rules.has("harness-biome-format-drift"));
    assert.ok(rules.has("harness-biome-rule-drift"));
    assert.ok(rules.has("harness-claude-md-drift"));
  });
});
