# Skipped gates — feat/0.7-gstack-gaps (Forge 0.7.0)

Forge is a Claude Code plugin: Markdown commands, a Workflow script, a `PreToolUse` hook and
dependency-free Node and Bash helpers. It has no Next.js app, no database, no browser UI and no
build step. The one suite that exists, `npm test` (`node --test`, 569 tests), was run in full at
the end of every item on Linux (WSL Ubuntu), and passes in full on Windows too since the
`forge-codex-review` harness fix in this branch (see Open items). A skip is not a pass; each
entry below says why the suite cannot run here and what would change that.

| Suite | Command | Why it is skipped | How to unblock |
|---|---|---|---|
| Build | — (no `build` script) | Nothing is compiled or bundled; the plugin ships its sources as-is. | Add a `build` script if Forge ever gains a compile step. |
| Lint | — (no `lint` script, no ESLint config) | The repo has no linter configured. | Add ESLint (or Biome) and a `lint` script. |
| TypeCheck | — (no `tsconfig.json`) | Plain JavaScript, no TypeScript. | Add `// @ts-check` + a `tsconfig.json` with `checkJs` and a `typecheck` script. |
| RALPH loop | — (no RALPH spec-lock suite) | Forge has no AI-router surface or RALPH specs. | Not applicable unless such specs are added. |
| Supabase | — (`check:schema-drift` / `check:rls-predicates` / `check:anon-write-grants` absent) | No database, no migrations. The guard's SQL and `supabase db reset` rules are covered by `tests/forge-guard*.test.mjs` as text classification; nothing is executed against a database. | Not applicable. |
| Playwright | — (no `playwright.config.ts`, no `@playwright/test`) | No browser UI. `ui-reviewer` is a static code reviewer and is tested as text (`tests/ui-reviewer.test.mjs`); the evidence script's Playwright path is tested against a stand-in runner package. | Add fixture repos with the real runner installed if its output format needs end-to-end coverage. |
| E2E | — (no E2E suite) | No running app to drive. The guard's end-to-end path (a spawned `node scripts/forge-guard.mjs` reading hook JSON on stdin in a temp git repo) is covered inside `npm test`; a live Claude Code session loading `hooks/hooks.json` is not. | Exercise the hook in a real session after install (`rm -rf ~` should be denied, `ls` should prompt as usual). |

## Open items
- [ ] CI is not configured on this repository (no `.github/workflows/`), so no check runs exist for the PR head commit and the Evidence section reports ⛔. Add a workflow that runs `npm test` on pull requests.
- [x] `tests/forge-codex-review.test.mjs` failed 22 of 28 tests on Windows. Fixed in this branch (51ce104, 312c1f5): the harness now passes `SystemRoot`/`ComSpec`/`PATHEXT`/`windir` and puts git and System32 on `PATH`, and the script reports git failures as unavailable. Owner decision, superseding D1.
- [ ] `forge-guard.mjs --mark-unattended` outside a git repo prints `forge-guard: not a git repo; unattended marker not set` to stderr and exits 0, not 1. A frozen test pins that exit code (R12), so it stays; `commands/ship.md` compensates by stopping, without invoking the Workflow, when no `FORGE_UNATTENDED_RUN_ID` is printed. Decide in a later release whether it should exit non-zero.
