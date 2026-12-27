import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const WORKTREE_DIR = ".worktrees";
export const LEGACY_WORKTREE_DIRS = [".claude/worktrees"];
const REPO = ".github";

function findUpstream(cwd, repo) {
  const r = spawnSync("git", ["config", "--get-regexp", "^remote\\..+\\.url$"], {
    cwd,
    encoding: "utf8",
  });
  if (r.status !== 0) return null;
  const seen = new Map();
  for (const line of r.stdout.split("\n")) {
    const m = /^remote\.(.+)\.url (.+)$/.exec(line.trim());
    if (m?.[1] && m[2] && !seen.has(m[1])) seen.set(m[1], { name: m[1], url: m[2] });
  }
  const escaped = repo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `^(?:https://(?:[^@/]+@)?github\\.com/|git@github\\.com:|ssh://git@github\\.com/)capybara-hq/${escaped}(?:\\.git)?/?$`,
    "i",
  );
  const matches = [...seen.values()].filter((x) => re.test(x.url));
  const hit = matches.find((x) => x.name === "origin") ?? matches[0];
  return hit === undefined ? null : { remote: hit.name, fork: hit.name !== "origin" };
}

function git(args, cwd, maxBuffer = 16 * 1024 * 1024) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer,
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function mainRoot(cwd) {
  const first = git(["worktree", "list", "--porcelain"], cwd).split("\n")[0] ?? "";
  const root = first.replace(/^worktree /, "");
  if (!root) throw new Error("Could not locate main worktree (`git worktree list` returned empty)");
  return root;
}

export function dirNameForBranch(branch) {
  return branch.replace(/[^A-Za-z0-9._-]/g, "-");
}

function managedDirs(root) {
  return [WORKTREE_DIR, ...LEGACY_WORKTREE_DIRS].map((d) => resolve(root, d));
}

function isManagedPath(wtPath, dirs) {
  return dirs.some((dir) => wtPath.startsWith(`${dir}/`));
}

function listWorktrees(root) {
  const raw = git(["worktree", "list", "--porcelain"], root);
  if (!raw) return [];
  return raw
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      let path = "";
      let head = "";
      let branch = null;
      let locked = false;
      for (const line of block.split("\n")) {
        if (line.startsWith("worktree ")) path = line.slice("worktree ".length);
        else if (line.startsWith("HEAD ")) head = line.slice("HEAD ".length);
        else if (line.startsWith("branch ")) branch = line.slice("branch ".length);
        else if (line === "locked" || line.startsWith("locked ")) locked = true;
      }
      return { path, head, branch, locked };
    });
}

const NEW_USAGE = [
  "Usage: pnpm wt:new <branch> [--from <ref>] [--no-install]",
  "       The branch name must be the first argument; options come after it.",
].join("\n");

export function parseNewArgs(argv, remotes, defaultFrom) {
  const first = argv[0];
  if (first === undefined) throw new Error(`Missing branch name.\n${NEW_USAGE}`);
  if (first.startsWith("-")) {
    throw new Error(
      `The first argument must be the branch name, got option \`${first}\`.\n${NEW_USAGE}`,
    );
  }
  const positionals = [];
  let from = defaultFrom;
  let install = true;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--from") {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("-"))
        throw new Error(`Missing value after --from.\n${NEW_USAGE}`);
      from = v;
      i++;
    } else if (a.startsWith("--from=")) {
      const v = a.slice("--from=".length);
      if (!v) throw new Error(`Missing value after --from=.\n${NEW_USAGE}`);
      from = v;
    } else if (a === "--no-install") {
      install = false;
    } else if (a.startsWith("-")) {
      throw new Error(`Unknown option \`${a}\`.\n${NEW_USAGE}`);
    } else {
      positionals.push(a);
    }
  }
  if (positionals.length > 1) throw new Error(`Expected one branch name.\n${NEW_USAGE}`);
  const branch = positionals[0];
  const hitRemote = remotes.find((r) => branch === r || branch.startsWith(`${r}/`));
  if (hitRemote)
    throw new Error(`Branch \`${branch}\` starts with remote \`${hitRemote}\`.\n${NEW_USAGE}`);
  return { branch, from, install };
}

export function cmdNew(argv, opts = {}) {
  const log = opts.log ?? console.log;
  const root = mainRoot(opts.cwd ?? process.cwd());
  const upstream = findUpstream(root, REPO);
  const upstreamRemote = upstream?.remote ?? "origin";
  const remotes = git(["remote"], root)
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
  const { branch, from, install } = parseNewArgs(
    argv,
    remotes.length ? remotes : ["origin"],
    `${upstreamRemote}/main`,
  );
  if (spawnSync("git", ["check-ref-format", "--branch", branch], { cwd: root }).status !== 0) {
    throw new Error(`\`${branch}\` is not a valid git branch name`);
  }
  if (
    spawnSync("git", ["check-ignore", "-q", `${WORKTREE_DIR}/probe`], { cwd: root }).status !== 0
  ) {
    throw new Error(`${WORKTREE_DIR}/ is not ignored by .gitignore`);
  }
  const dirName = dirNameForBranch(branch);
  for (const baseDir of managedDirs(root)) {
    const existing = resolve(baseDir, dirName);
    if (existsSync(existing)) throw new Error(`Worktree directory already exists: ${existing}`);
  }
  const target = resolve(root, WORKTREE_DIR, dirName);
  for (const remote of new Set([upstreamRemote, "origin"])) {
    execFileSync("git", ["fetch", remote], { cwd: root, stdio: "inherit" });
  }
  const hasRef = (ref) =>
    spawnSync("git", ["show-ref", "--verify", "--quiet", ref], { cwd: root }).status === 0;
  let mode;
  if (hasRef(`refs/heads/${branch}`)) {
    execFileSync("git", ["worktree", "add", target, branch], { cwd: root, stdio: "inherit" });
    mode = "checked out existing local branch";
  } else if (hasRef(`refs/remotes/origin/${branch}`)) {
    execFileSync("git", ["worktree", "add", "--track", "-b", branch, target, `origin/${branch}`], {
      cwd: root,
      stdio: "inherit",
    });
    mode = "checked out remote branch";
  } else {
    execFileSync("git", ["worktree", "add", "--no-track", "-b", branch, target, from], {
      cwd: root,
      stdio: "inherit",
    });
    mode = `Created from ${from}, not pushed yet`;
  }
  if (install)
    execFileSync("pnpm", ["install", "--prefer-offline"], { cwd: target, stdio: "inherit" });
  log(
    JSON.stringify(
      { path: target, branch, mode, installed: install, next: `cd ${target}` },
      null,
      2,
    ),
  );
  return target;
}

export function cmdRm(argv, opts = {}) {
  const log = opts.log ?? console.log;
  const usage = "Usage: pnpm wt:rm <branch|dir> [--force]";
  const positionals = [];
  let force = false;
  for (const a of argv) {
    if (a === "--force") force = true;
    else if (a.startsWith("-")) throw new Error(`Unknown option \`${a}\`.\n${usage}`);
    else positionals.push(a);
  }
  if (positionals.length !== 1) throw new Error(usage);
  const name = positionals[0];
  const root = mainRoot(opts.cwd ?? process.cwd());
  const dirs = managedDirs(root);
  const slug = dirNameForBranch(name);
  let candidate = null;
  for (const dir of dirs) {
    const byExact = resolve(dir, name);
    if (isManagedPath(byExact, dirs) && existsSync(byExact)) {
      candidate = byExact;
      break;
    }
    const bySlug = resolve(dir, slug);
    if (isManagedPath(bySlug, dirs) && existsSync(bySlug)) {
      candidate = bySlug;
      break;
    }
  }
  if (!candidate) {
    for (const e of listWorktrees(root).slice(1)) {
      if (isManagedPath(e.path, dirs) && e.branch === `refs/heads/${name}` && existsSync(e.path)) {
        candidate = e.path;
        break;
      }
    }
  }
  if (!candidate) throw new Error(`Worktree not found under ${WORKTREE_DIR}/: ${name}`);
  const args = ["worktree", "remove", candidate];
  if (force) args.push("--force");
  execFileSync("git", args, { cwd: root, stdio: "inherit" });
  execFileSync("git", ["worktree", "prune"], { cwd: root, stdio: "inherit" });
  log(`Removed ${candidate}`);
  return candidate;
}

function parsePruneArgs(argv) {
  const usage = "Usage: pnpm wt:prune [--dry-run] [--no-fetch]";
  let dryRun = false;
  let fetch = true;
  for (const a of argv) {
    if (a === "--dry-run") dryRun = true;
    else if (a === "--no-fetch") fetch = false;
    else throw new Error(`Unexpected option \`${a}\`.\n${usage}`);
  }
  return { dryRun, fetch };
}

function safeRealpath(targetPath) {
  try {
    return realpathSync(targetPath);
  } catch {
    return targetPath;
  }
}

function isInsideWorktree(callerCwd, entryPath) {
  const entryReal = safeRealpath(entryPath);
  return (
    callerCwd === entryPath ||
    callerCwd.startsWith(`${entryPath}/`) ||
    callerCwd === entryReal ||
    callerCwd.startsWith(`${entryReal}/`)
  );
}

function isWorktreeMerged(root, baseRef, mainTree, mainCommits, head) {
  if (mainCommits.has(head)) return true;
  const mt = spawnSync("git", ["merge-tree", "--write-tree", baseRef, head], {
    cwd: root,
    encoding: "utf8",
  });
  return mt.status === 0 && (mt.stdout ?? "").trim() === mainTree;
}

function classifyWorktreeForPrune(entry, ctx) {
  const branch = entry.branch ? entry.branch.replace(/^refs\/heads\//, "") : "(detached)";
  if (isInsideWorktree(ctx.callerCwd, entry.path)) {
    return { kind: "skip", item: { path: entry.path, branch, reason: "current" } };
  }
  if (entry.locked) {
    return { kind: "skip", item: { path: entry.path, branch, reason: "locked" } };
  }
  const st = spawnSync("git", ["--no-optional-locks", "status", "--porcelain"], {
    cwd: entry.path,
    encoding: "utf8",
  });
  if (st.status !== 0 || (st.stdout ?? "").trim() !== "") {
    return { kind: "skip", item: { path: entry.path, branch, reason: "dirty" } };
  }
  if (!isWorktreeMerged(ctx.root, ctx.baseRef, ctx.mainTree, ctx.mainCommits, entry.head)) {
    return { kind: "skip", item: { path: entry.path, branch, reason: "unmerged" } };
  }
  return { kind: "prune", item: { path: entry.path, branch, head: entry.head.slice(0, 9) } };
}

function removePrunedWorktrees(root, pruned, backgroundRm) {
  let trashDir = null;
  pruned.forEach((item, idx) => {
    if (backgroundRm && existsSync(join(item.path, "node_modules"))) {
      if (!trashDir) {
        trashDir = resolve(root, WORKTREE_DIR, `.trash-${process.pid}-${Date.now()}`);
        mkdirSync(trashDir, { recursive: true });
      }
      renameSync(item.path, join(trashDir, `${idx}-${basename(item.path)}`));
    } else {
      rmSync(item.path, { recursive: true, force: true });
    }
  });
  execFileSync("git", ["worktree", "prune"], { cwd: root, stdio: "inherit" });
  if (!trashDir) return;
  const child = existsSync("/bin/rm")
    ? spawn("/bin/rm", ["-rf", trashDir], { detached: true, stdio: "ignore" })
    : spawn(
        process.execPath,
        ["-e", "require('node:fs').rmSync(process.argv[1],{recursive:true,force:true})", trashDir],
        { detached: true, stdio: "ignore" },
      );
  child.unref();
}

export function cmdPrune(argv, opts = {}) {
  const log = opts.log ?? console.log;
  const { dryRun, fetch } = parsePruneArgs(argv);
  const root = mainRoot(opts.cwd ?? process.cwd());
  const upstream = findUpstream(root, REPO);
  const upstreamRemote = upstream?.remote ?? "origin";
  const baseRef = `${upstreamRemote}/main`;
  if (fetch) {
    execFileSync("git", ["fetch", upstreamRemote, "main"], { cwd: root, stdio: "inherit" });
  }
  const mainTree = git(["rev-parse", `${baseRef}^{tree}`], root);
  const mainCommits = new Set(
    git(["rev-list", baseRef], root, 64 * 1024 * 1024)
      .split("\n")
      .filter(Boolean),
  );
  const dirs = managedDirs(root);
  const callerCwd = safeRealpath(resolve(opts.cwd ?? process.cwd()));
  const ctx = { root, baseRef, mainTree, mainCommits, callerCwd };
  const pruned = [];
  const skipped = [];
  for (const entry of listWorktrees(root).slice(1)) {
    if (!isManagedPath(entry.path, dirs) || !existsSync(entry.path)) continue;
    const verdict = classifyWorktreeForPrune(entry, ctx);
    if (verdict.kind === "prune") pruned.push(verdict.item);
    else skipped.push(verdict.item);
  }
  if (!dryRun) {
    removePrunedWorktrees(root, pruned, opts.backgroundRm !== false);
  }
  const result = { base: baseRef, dryRun, pruned, skipped };
  log(JSON.stringify(result, null, 2));
  return result;
}

export function cmdLs(opts = {}) {
  execFileSync("git", ["worktree", "list"], {
    cwd: mainRoot(opts.cwd ?? process.cwd()),
    stdio: "inherit",
  });
}

export function main(argv) {
  const [sub, ...rest] = argv;
  try {
    if (sub === "new") cmdNew(rest);
    else if (sub === "rm") cmdRm(rest);
    else if (sub === "prune") cmdPrune(rest);
    else if (sub === "ls" || sub === undefined) cmdLs();
    else throw new Error(`Unknown subcommand \`${sub}\`; expected: new / rm / prune / ls`);
    return 0;
  } catch (err) {
    console.error(`[worktree] ${err.message}`);
    return 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
