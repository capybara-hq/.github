/**
 * Checks a contributor's environment (`pnpm doctor:env`; plain `pnpm doctor` is pnpm's own command).
 *
 *   node scripts/doctor.mjs [--json] [--fix]
 *
 * Runs before `pnpm install`, so it imports only Node built-ins.
 * `--fix` runs `pnpm install` when `deps` fails and installs `.githooks` when `git-hooks` fails.
 */
import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync, readlinkSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]+$/, "");
const REMOTE_RE =
  /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)capybara-hq\/\.github(?:\.git)?\/?$/i;

function exec(cmd, args) {
  const r = spawnSync(cmd, args, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return { status: r.status ?? 1, stdout: r.stdout ?? "" };
}

function readText(relPath) {
  try {
    return readFileSync(join(root, relPath), "utf8");
  } catch {
    return null;
  }
}

function isSymlinkTo(relPath, target) {
  try {
    const p = join(root, relPath);
    return lstatSync(p).isSymbolicLink() && readlinkSync(p).replaceAll("\\", "/") === target;
  } catch {
    return false;
  }
}

function parseSemver(version) {
  const match = version.trim().replace(/^v/, "").match(/^(\d+)\.(\d+)/);
  if (!match) return { major: 0, minor: 0 };
  return { major: Number.parseInt(match[1], 10), minor: Number.parseInt(match[2], 10) };
}

function findUpstream(raw) {
  const remotes = [];
  for (const line of raw.split("\n")) {
    const match = line.match(/^remote\.(.+)\.url\s+(.+)$/);
    if (match) remotes.push({ name: match[1], url: match[2].trim() });
  }
  const matches = remotes.filter((r) => REMOTE_RE.test(r.url));
  const hit = matches.find((r) => r.name === "origin") ?? matches[0];
  if (!hit) return null;
  return { remote: hit.name, fork: hit.name !== "origin" };
}

function runDoctor() {
  const checks = [];

  const node = parseSemver(process.version);
  const nodeOk = node.major > 24 || (node.major === 24 && node.minor >= 2);
  checks.push({
    id: "node",
    title: "Node.js >= 24.2",
    status: nodeOk ? "pass" : "fail",
    detail: `found ${process.version}`,
    ...(nodeOk ? {} : { fix: "Install Node.js 24.2+ (for example with nvm, fnm or mise)." }),
  });

  const pnpm = exec("pnpm", ["--version"]);
  const pnpmOk = pnpm.status === 0 && parseSemver(pnpm.stdout).major === 10;
  checks.push({
    id: "pnpm",
    title: "pnpm 10",
    status: pnpmOk ? "pass" : "fail",
    detail: pnpm.status === 0 ? `found ${pnpm.stdout.trim()}` : "pnpm not found",
    ...(pnpmOk
      ? {}
      : { fix: "Install pnpm 10: corepack enable && corepack prepare pnpm@10 --activate" }),
  });

  const installed = readText("node_modules/.pnpm/lock.yaml");
  const lock = readText("pnpm-lock.yaml");
  const depsOk = installed !== null && lock !== null && installed === lock;
  checks.push({
    id: "deps",
    title: "Dependencies match the lockfile",
    status: depsOk ? "pass" : "fail",
    detail: depsOk
      ? "node_modules matches pnpm-lock.yaml"
      : installed === null
        ? "dependencies are not installed"
        : "node_modules differs from pnpm-lock.yaml",
    ...(depsOk ? {} : { fix: "pnpm install" }),
  });

  const agentsLinkOk = isSymlinkTo(".agents/skills", "../skills");
  const claudeLinkOk = isSymlinkTo(".claude/skills", "../.agents/skills");
  const linksOk = agentsLinkOk && claudeLinkOk;
  checks.push({
    id: "skills-link",
    title: "Skill symlinks (.agents/skills & .claude/skills)",
    status: linksOk ? "pass" : "fail",
    detail: linksOk
      ? ".agents/skills -> ../skills, .claude/skills -> ../.agents/skills"
      : "skill symlinks are missing or point to unexpected targets",
    ...(linksOk
      ? {}
      : {
          fix: "Run `git config core.symlinks true` and re-checkout: rm -rf .agents/skills .claude/skills && git checkout -- .agents/skills .claude/skills",
        }),
  });

  const hooksPath = exec("git", ["config", "--get", "core.hooksPath"]);
  const hooksVal = hooksPath.stdout.trim();
  const hooksOk = hooksPath.status === 0 && hooksVal === ".githooks";
  checks.push({
    id: "git-hooks",
    title: "Git branch-safety hooks",
    status: hooksOk ? "pass" : "fail",
    detail: hooksOk
      ? "core.hooksPath is .githooks"
      : hooksPath.status === 0 && hooksVal !== ""
        ? `core.hooksPath is "${hooksVal}", expected ".githooks"`
        : "core.hooksPath is not set (.githooks are inactive)",
    ...(hooksOk ? {} : { fix: "node .githooks/install.mjs --force" }),
  });

  const remotes = exec("git", ["config", "--get-regexp", "^remote\\..*\\.url$"]);
  const upstream = findUpstream(remotes.stdout);
  checks.push({
    id: "remotes",
    title: "Upstream remote",
    status: upstream !== null ? "pass" : "fail",
    detail:
      upstream === null
        ? "no remote points to github.com/capybara-hq/.github"
        : upstream.fork
          ? `fork clone; upstream is "${upstream.remote}"`
          : 'main repository; upstream is "origin"',
    ...(upstream === null
      ? { fix: "git remote add upstream https://github.com/capybara-hq/.github.git" }
      : {}),
  });

  const name = exec("git", ["config", "user.name"]);
  const email = exec("git", ["config", "user.email"]);
  const identityOk =
    name.status === 0 &&
    name.stdout.trim() !== "" &&
    email.status === 0 &&
    email.stdout.trim() !== "";
  checks.push({
    id: "git-identity",
    title: "Git identity",
    status: identityOk ? "pass" : "fail",
    detail: identityOk
      ? `${name.stdout.trim()} <${email.stdout.trim()}>`
      : "git user.name or user.email is not set",
    ...(identityOk
      ? {}
      : {
          fix: 'git config --global user.name "Your Name" && git config --global user.email "you@example.com"',
        }),
  });

  const ghVersion = exec("gh", ["--version"]);
  const ghAuth = ghVersion.status === 0 ? exec("gh", ["auth", "status"]) : null;
  const ghOk = ghAuth !== null && ghAuth.status === 0;
  checks.push({
    id: "gh",
    title: "GitHub CLI logged in",
    status: ghOk ? "pass" : "warn",
    detail:
      ghAuth === null ? "gh not installed" : ghOk ? "gh is authenticated" : "gh is not logged in",
    ...(ghOk
      ? {}
      : {
          fix:
            ghAuth === null
              ? "Install the GitHub CLI (https://cli.github.com), then run `gh auth login`."
              : "gh auth login",
        }),
  });

  return checks;
}

function printReport(checks, json) {
  const ok = checks.every((c) => c.status !== "fail");
  if (json) {
    console.log(JSON.stringify({ ok, checks }, null, 2));
    return ok ? 0 : 1;
  }
  for (const c of checks) {
    console.log(`${c.status.toUpperCase().padEnd(4)} ${c.title}: ${c.detail}`);
    if (c.fix !== undefined) console.log(`     fix: ${c.fix}`);
  }
  const count = (s) => checks.filter((c) => c.status === s).length;
  console.log(
    `\n${ok ? "OK" : "NOT OK"}: ${count("pass")} passed, ${count("fail")} failed, ${count("warn")} warnings, ${count("skip")} skipped`,
  );
  return ok ? 0 : 1;
}

const args = process.argv.slice(2);
const json = args.includes("--json");
let checks = runDoctor();
if (args.includes("--fix")) {
  let fixed = false;
  if (
    checks.some((c) => c.id === "pnpm" && c.status === "pass") &&
    checks.some((c) => c.id === "deps" && c.status === "fail")
  ) {
    console.error("Running pnpm install ...");
    spawnSync("pnpm", ["install"], { cwd: root, stdio: ["ignore", json ? 2 : 1, 2] });
    fixed = true;
  }
  if (checks.some((c) => c.id === "git-hooks" && c.status === "fail")) {
    console.error("Installing Git hooks (.githooks) ...");
    spawnSync(process.execPath, [".githooks/install.mjs", "--force"], {
      cwd: root,
      stdio: ["ignore", json ? 2 : 1, 2],
    });
    fixed = true;
  }
  if (fixed) checks = runDoctor();
}
process.exitCode = printReport(checks, json);
