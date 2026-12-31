import { existsSync, lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";

export const CANONICAL_HOOKS = ["install.mjs", "pre-commit", "pre-push", "post-checkout"] as const;

export const DEFAULT_SIBLING_REPOS = ["core", "plugins", "clients", "website"] as const;

export const REQUIRED_BIOME_RULES: ReadonlyArray<readonly [string, string]> = [
  ["correctness", "noUnusedImports"],
  ["correctness", "noUnusedVariables"],
  ["correctness", "noUnusedFunctionParameters"],
  ["correctness", "noUnusedPrivateClassMembers"],
  ["suspicious", "noExplicitAny"],
  ["suspicious", "noConfusingVoidType"],
  ["style", "noNonNullAssertion"],
  ["style", "useTemplate"],
  ["complexity", "useOptionalChain"],
  ["complexity", "noCommaOperator"],
  ["complexity", "noStaticOnlyClass"],
  ["complexity", "useLiteralKeys"],
];

export interface HarnessFinding {
  repo: string;
  file: string;
  rule: string;
  message: string;
}

interface BiomeConfig {
  formatter?: { enabled?: boolean; indentStyle?: string; indentWidth?: number; lineWidth?: number };
  javascript?: { formatter?: { quoteStyle?: string } };
  linter?: { enabled?: boolean; rules?: Record<string, Record<string, unknown>> };
}

function readJsonSafe(path: string): { value: BiomeConfig | null; error?: string } {
  try {
    return { value: JSON.parse(readFileSync(path, "utf8")) as BiomeConfig };
  } catch (err) {
    return { value: null, error: (err as Error).message };
  }
}

function isRuleEnabled(value: unknown): boolean {
  if (value === "error") return true;
  if (typeof value === "object" && value !== null) {
    return (value as { level?: unknown }).level === "error";
  }
  return false;
}

function checkHooks(
  canonicalRoot: string,
  targetRoot: string,
  repoName: string,
  out: HarnessFinding[],
): void {
  for (const hook of CANONICAL_HOOKS) {
    const rel = `.githooks/${hook}`;
    const canonicalPath = join(canonicalRoot, rel);
    const targetPath = join(targetRoot, rel);
    if (!existsSync(canonicalPath)) {
      if (canonicalRoot === targetRoot) {
        out.push({
          repo: ".github",
          file: rel,
          rule: "harness-canonical-missing",
          message: `Canonical hook ${rel} is missing from .github`,
        });
      }
      continue;
    }
    if (!existsSync(targetPath)) {
      out.push({
        repo: repoName,
        file: rel,
        rule: "harness-hook-missing",
        message: `Missing hook ${rel}`,
      });
      continue;
    }
    if (canonicalRoot === targetRoot) continue;
    const expected = readFileSync(canonicalPath);
    const actual = readFileSync(targetPath);
    if (!expected.equals(actual)) {
      out.push({
        repo: repoName,
        file: rel,
        rule: "harness-hook-drift",
        message: `${rel} drifted from .github/${rel}`,
      });
    }
  }
}

function checkBiome(targetRoot: string, repoName: string, out: HarnessFinding[]): void {
  const path = join(targetRoot, "biome.json");
  if (!existsSync(path)) {
    out.push({
      repo: repoName,
      file: "biome.json",
      rule: "harness-biome-missing",
      message: "Missing biome.json",
    });
    return;
  }
  const { value: cfg, error } = readJsonSafe(path);
  if (!cfg) {
    out.push({
      repo: repoName,
      file: "biome.json",
      rule: "harness-biome-invalid",
      message: `Invalid biome.json: ${error ?? "unknown error"}`,
    });
    return;
  }
  if (
    cfg.formatter?.enabled === false ||
    cfg.formatter?.indentStyle !== "space" ||
    cfg.formatter?.indentWidth !== 2 ||
    cfg.formatter?.lineWidth !== 100 ||
    cfg.javascript?.formatter?.quoteStyle !== "double"
  ) {
    out.push({
      repo: repoName,
      file: "biome.json",
      rule: "harness-biome-format-drift",
      message: "Formatter must be enabled and use 2 spaces, lineWidth 100, and double quotes",
    });
  }
  if (cfg.linter?.enabled === false) {
    out.push({
      repo: repoName,
      file: "biome.json",
      rule: "harness-biome-rule-drift",
      message: "Biome linter must not be disabled",
    });
    return;
  }
  const rules = cfg.linter?.rules;
  for (const [group, rule] of REQUIRED_BIOME_RULES) {
    if (!isRuleEnabled(rules?.[group]?.[rule])) {
      out.push({
        repo: repoName,
        file: "biome.json",
        rule: "harness-biome-rule-drift",
        message: `Required Biome rule ${group}.${rule} is not set to "error"`,
      });
    }
  }
}

function checkAgentEntrypoints(targetRoot: string, repoName: string, out: HarnessFinding[]): void {
  if (!existsSync(join(targetRoot, "AGENTS.md"))) {
    out.push({
      repo: repoName,
      file: "AGENTS.md",
      rule: "harness-agents-md-missing",
      message: "Missing AGENTS.md",
    });
  }
  const claudeMd = join(targetRoot, "CLAUDE.md");
  if (!existsSync(claudeMd) || !readFileSync(claudeMd, "utf8").includes("AGENTS.md")) {
    out.push({
      repo: repoName,
      file: "CLAUDE.md",
      rule: "harness-claude-md-drift",
      message: "CLAUDE.md must reference AGENTS.md",
    });
  }
  const skillsLink = join(targetRoot, ".claude/skills");
  try {
    const stat = lstatSync(skillsLink);
    if (
      !stat.isSymbolicLink() ||
      readlinkSync(skillsLink) !== "../.agents/skills" ||
      !existsSync(skillsLink)
    ) {
      out.push({
        repo: repoName,
        file: ".claude/skills",
        rule: "harness-skills-link-drift",
        message: ".claude/skills must be a valid symlink to ../.agents/skills",
      });
    }
  } catch {
    out.push({
      repo: repoName,
      file: ".claude/skills",
      rule: "harness-skills-link-drift",
      message: "Missing .claude/skills symlink to ../.agents/skills",
    });
  }
}

/** Validates one repository's harness files against the canonical `.github` repository. */
export function checkRepoHarness(
  canonicalRoot: string,
  targetRoot: string,
  repoName: string,
): HarnessFinding[] {
  const findings: HarnessFinding[] = [];
  checkHooks(canonicalRoot, targetRoot, repoName, findings);
  checkBiome(targetRoot, repoName, findings);
  checkAgentEntrypoints(targetRoot, repoName, findings);
  return findings;
}

/** Validates `.github` itself plus every provided sibling repository checkout. */
export function checkHarnessSync(
  canonicalRoot: string,
  siblings: ReadonlyArray<{ name: string; root: string }>,
): HarnessFinding[] {
  const findings = checkRepoHarness(canonicalRoot, canonicalRoot, ".github");
  for (const sibling of siblings) {
    findings.push(...checkRepoHarness(canonicalRoot, sibling.root, sibling.name));
  }
  return findings;
}
