# AGENTS.md

`capybara-hq/.github`: organization-wide governance, shared GitHub Actions workflows (`@v2`),
repository ruleset verification, organization profile, and the canonical source of the shared agent
skills (`onboarding`, `contributing`, `reviewing-prs`) for [Capybara](https://github.com/capybara-hq).
TypeScript (Node 24 native type stripping + `node --test`), pnpm, Apache-2.0.

## Repository map

| Path                                                        | What it is                                                                                                                                                  |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/workflows/gate.yml`, `cla.yml`                     | Reusable workflows consumed across `capybara-hq/*` at `@v2` (`issue-linked` gate, `/claim`, issue form checks, CLA bot); neither uses `pull_request_target` |
| `.github/workflows/pr-event.yml`, `community.yml`           | Reference two-stage `pull_request` -> `workflow_run` caller workflows copied by consuming repositories                                                      |
| `.github/workflows/ci.yml`, `release.yml`                   | This repository's own CI (`ci-ok`) and tag release workflow                                                                                                 |
| `src/gate/`, `src/cla/`, `src/pr-event.ts`, `src/github.ts` | Gate, `/claim`, CLA and untrusted `pr-event` artifact validation logic + `*.test.ts`                                                                        |
| `src/settings/`                                             | Organization repository ruleset, label and `CODEOWNERS` drift checker / applier                                                                             |
| `src/sync/`                                                 | Skill stamper and sync CLI (`node src/sync/cli.ts --to <repo-path> --version <tag>`)                                                                        |
| `src/release.ts`                                            | Reads `package.json` `version` on `main` and emits `v<version>` + moving `v<major>` tags when untagged                                                      |
| `skills/{onboarding,contributing,reviewing-prs}/`           | Source of truth for shared skills synced to `.agents/skills/` across `capybara-hq` repositories                                                             |
| `profile/README.md`                                         | Organization profile displayed on `github.com/capybara-hq`                                                                                                  |
| `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`      | Organization-wide contributor, conduct and vulnerability reporting policies                                                                                 |
| `scripts/`                                                  | SVG helper (`logo-svg.ts`) and dev tooling (`worktree.mjs`, `doctor.mjs`, `verify.mjs`, `check-code-size.mjs`)                                              |

## Rules

- **Security boundary (`pr-event` + `workflow_run`):** never introduce `pull_request_target` on
  untrusted PR code. Privileged `workflow_run` jobs check out only trusted default-branch tooling,
  validate the uploaded `pr-event` integer PR number and `workflow_run.head_sha` via
  `src/pr-event.ts`, and pass untrusted data to scripts only through environment variables, never
  interpolated into `run:` shell lines.
- **Releases and `package.json` `version`:** merging a bump to `version` in `package.json` causes
  `release.yml` to create an immutable `v<version>` tag and force-move the moving `@v<major>` tag
  (`@v2`) that every `capybara-hq` repository's workflows call. Bump `version` **only** when
  releasing workflow or shared-skill changes, never on routine docs or internal edits.
- **Shared skills (`skills/*`):** `src/skills.test.ts` enforces valid YAML frontmatter (`name`
  matching directory, English `description` ≤ 1024 chars) and restricts mentioned `pnpm` commands to
  the cross-repo set (`pnpm doctor:env`, `pnpm verify`, `pnpm wt:new`). After releasing a new tag
  `v2.x.y`, sync updated skills to consumer repositories with
  `node src/sync/cli.ts --to <repo-path> --version v2.x.y`.
- **Zero runtime npm dependencies:** `src/` runs on plain Node 24 built-ins so workflows execute
  without `pnpm install` at call time.
- **Language:** English for docs (except intentional bilingual profile terms), code, comments,
  identifiers and commit messages.
- **Formatting, linting and readability:** `biome.json` enforces strict formatting (2-space indent,
  100-char line width, double quotes, sorted imports) and lint rules (`noExplicitAny`,
  `noNonNullAssertion`, `noNestedTernary`, `noUnused*`, `useTemplate`, `useOptionalChain`, and
  `noExcessiveCognitiveComplexity` ≤ 25) with zero warnings (`pnpm lint`). Source and script files
  under `src/` and `scripts/` (excluding `*.test.ts`) are capped at 800 lines
  (`pnpm check:code-size`).

## Commands

```bash
pnpm install
pnpm lint            # biome check --error-on-warnings .
pnpm format          # biome check --write .
pnpm check:code-size # enforce <= 800 lines per non-test file in src/ and scripts/
pnpm typecheck       # tsc --noEmit
pnpm test            # node --test "src/**/*.test.ts"
pnpm doctor:env      # check environment (--json, --fix; use pnpm -s for clean JSON)
pnpm verify          # local check: lint + code-size + typecheck + node --test (--fast / --json)
pnpm wt:new <branch> # start a task worktree under .worktrees/ (`pnpm wt:prune` cleans merged ones)
```

## Branches, CI and commits

- The main checkout stays on `main`, enforced for all agents and terminals by `.githooks/`
  (`core.hooksPath`). Do all task work in a worktree: `pnpm wt:new <branch>`; after merge,
  `pnpm wt:rm <branch>` or `pnpm wt:prune`.
- Changes reach `main` only through pull requests; required statuses are `ci-ok` and `issue-linked`.
  Open WIP PRs as drafts (drafts run no CI).
- Conventional Commits, body lines ≤ 100 characters.
