# Skipped gates — feat/0.8-preview-qa (Forge 0.8.0)

Forge is a Claude Code plugin: Markdown commands, a Workflow script, a `PreToolUse` hook and
dependency-free Node and Bash helpers. It has no Next.js app, no database, no browser UI and no
build step. The one suite that exists, `npm test` (`node --test`, 896 tests: 889 pass, 7 skipped,
0 fail), was run in full on Windows at the end of this branch; the authoritative run is on Linux
(WSL Ubuntu). The 7 skips are the two Playwright integration files (see Open items). A skip is
not a pass; each entry below says why the suite cannot run here and what would change that.

| Suite | Command | Why it is skipped | How to unblock |
|---|---|---|---|
| Build | — (no `build` script) | Nothing is compiled or bundled; the plugin ships its sources as-is. | Add a `build` script if Forge ever gains a compile step. |
| Lint | — (no `lint` script, no ESLint config) | The repo has no linter configured. | Add ESLint (or Biome) and a `lint` script. |
| TypeCheck | — (no `tsconfig.json`) | Plain JavaScript, no TypeScript. | Add `// @ts-check` + a `tsconfig.json` with `checkJs` and a `typecheck` script. |
| RALPH loop | — (no RALPH spec-lock suite) | Forge has no AI-router surface or RALPH specs. | Not applicable unless such specs are added. |
| Supabase | — (`check:schema-drift` / `check:rls-predicates` / `check:anon-write-grants` absent) | No database, no migrations. The guard's SQL and `supabase db reset` rules are covered by `tests/forge-guard*.test.mjs` as text classification; nothing is executed against a database. | Not applicable. |
| Playwright | `node --test tests/forge-qa-integration.test.mjs tests/forge-qa-integration-lna.test.mjs` (no `playwright.config.ts`, no `@playwright/test` dependency) | Forge has zero runtime dependencies and must not add Playwright, so neither integration file can resolve it and both skip as a whole (7 tests). Preview QA's browser path is covered by unit tests with a fake Playwright module (`tests/forge-qa-run*.test.mjs`). | Run the two files with `NODE_PATH` pointing at a `node_modules` that has `playwright` and its Chromium (`npx playwright install chromium`). |
| E2E | — (no E2E suite) | No running app to drive. The guard's hook path and every `forge-qa.mjs` subcommand are spawned end-to-end inside `npm test` in temp git repos; a live Claude Code session and a real Vercel preview are not. | Run `/forge:ship` with `qa.enabled` against a repo with a Vercel preview and check the draft → QA → ready sequence on the PR. |

## Open items
- [ ] CI is not configured on this repository (no `.github/workflows/`), so no check runs exist for the PR head commit and the Evidence section reports ⛔, and there is no CI with Playwright installed to run the browser integration tests. Add a workflow that runs `npm test` on pull requests, with a job that installs `playwright` + Chromium and runs the two integration files.
- [ ] The Playwright integration tests skip in Forge: `tests/forge-qa-integration.test.mjs` and `tests/forge-qa-integration-lna.test.mjs` skip as a whole because Playwright is not resolvable from the Forge repo (zero runtime dependencies, X5). The origin-scoped bypass is therefore proven in a real browser only by a manual run with Playwright installed.
- [ ] With a real Playwright, the frozen `tests/forge-qa-integration.test.mjs` fails under Chromium Local Network Access: with the bypass secret set, the preview document is answered through `route.fulfill` and lands in the public address space, so Chromium blocks the third-party requests to the second `127.0.0.1` origin before they leave the browser and the "requested on the other origin" assertion fails. Production previews and their third parties are public, so they are not affected. `tests/forge-qa-integration-lna.test.mjs` launches the test browser with Local Network Access checks off (a test-only `launchArgs` seam) and passes 3/3 live with Playwright 1.58.2. The frozen test is not edited; decide whether to change it in a later release.
- [ ] Agent-driven interactive flows (clicking through forms, signing in) are not tested by Preview QA: it loads each route and records what the page does on its own. Out of scope for 0.8.0.
- [x] `tests/forge-codex-review.test.mjs` failed 22 of 28 tests on Windows. Fixed in 0.7.0 (PR #5, 51ce104, 312c1f5), which this branch builds on, so it is fixed in this branch's history: the harness now passes `SystemRoot`/`ComSpec`/`PATHEXT`/`windir` and puts git and System32 on `PATH`, and the script reports git failures as unavailable. Owner decision, superseding D1.
- [ ] `forge-guard.mjs --mark-unattended` outside a git repo prints `forge-guard: not a git repo; unattended marker not set` to stderr and exits 0, not 1. A frozen test pins that exit code (R12), so it stays; `commands/ship.md` compensates by stopping, without invoking the Workflow, when no `FORGE_UNATTENDED_RUN_ID` is printed. Decide in a later release whether it should exit non-zero.
