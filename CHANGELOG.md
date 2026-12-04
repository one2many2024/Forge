# Changelog

## 0.7.0

- **New: `ui-reviewer`, an eighth bundled Claude reviewer.** A static code reviewer for UI
  changes: accessibility (WCAG 2.2 AA at code level), responsive/mobile, and loading/empty/error
  states, always; RTL (logical properties, `dir`, mirrored icons, bidi isolation) only when
  `HAS_RTL=1`; hard-coded user-facing strings only when `HAS_I18N=1`. It cannot see rendered
  pixels, so it flags code-level causes only. It runs when `TOUCHES_UI=1` on a non-trivial diff,
  in both build and ship.
  - **Scope signals:** `scripts/forge-scope.sh` now computes `TOUCHES_UI` from the changed files
    (components, app page/layout/loading/error/not-found files, `*.css`/`*.scss`, `tailwind.config.*`,
    any `*.tsx`/`*.jsx` outside an `api/` path), so the scope agent copies it instead of judging
    it. It also prints two repo signals, `HAS_RTL` and `HAS_I18N`, detected from tracked files
    only (never `node_modules`, docs, tests, fixtures or stories). `.a5c/forge.json` →
    `"ui": { "rtl": true|false, "i18n": true|false }` overrides detection. `TOUCHES_UI` still
    gates the slow gate.
- **Bundled agents are called as `forge:<name>`.** `workflows/forge-auto.js` passes
  `agentType: 'forge:<name>'` for every bundled reviewer, and build PHASE B launches them the same
  way, so a user or project agent with the same name no longer replaces Forge's. If the namespaced
  call fails for any reason (an unavailable agent type is one case), the run logs the cause and
  retries it once as the default subagent with the same prompt; a review is never skipped. New `scripts/forge-agents-check.mjs` runs at the start of every
  build and ship and prints one ⚠️ line, with the path, per same-named user or project agent. It
  always exits 0.
- **New: destructive-command guard.** `hooks/hooks.json` registers a `PreToolUse` hook on the Bash
  tool that runs `scripts/forge-guard.mjs`. **It runs in every Claude Code session where Forge is
  installed, not just Forge runs.**
  - **allow prints nothing** and exits 0, so the user's normal permission prompt still applies: the
    guard never auto-approves a command. ask and deny print the documented `hookSpecificOutput`
    JSON with the rule id in the reason.
  - **Off switches:** `FORGE_GUARD=off` in the environment, or `"guard": false` in
    `.a5c/forge.json`. A `FORGE_GUARD=off` written inside a command never disables it.
  - **Fail-open:** any error in the hook allows the command and prints one stderr line,
    `forge-guard: error, allowed: <message>`.
  - **Rules:** the spec's table (recursive `rm` inside/at/outside the repo, force push to
    `main`/`master`, `git reset --hard`, `git clean -f`, destructive SQL through a SQL executor,
    `supabase db reset`, `vercel --prod`/`promote`/`rm`/`remove`), plus hardening rows: a force
    push with no target is judged by the current branch (ask when it can't be read); `--mirror`
    is denied; `--all` is denied with force; deleting `main`/`master` is denied;
    `vercel --target production` is denied; `npx`, `bunx`, `pnpm dlx`, `pnpm exec`, `yarn dlx`
    and `npm exec` prefixes are stripped. Recursive `rm` without `-f` follows the same rules as
    `rm -rf`; `git-discard-worktree` (`git checkout -- <paths>`, `git checkout .`, worktree
    `git restore`), `find-delete-outside` and `xargs-rm` ask. A shell reading its script from a
    pipe whose source is not a literal `echo`/`printf` asks (`shell-stdin`). Windows paths
    (`C:\…`, `/c/…`, `%USERPROFILE%`, case-only differences) are handled.
  - **Unattended runs:** `commands/ship.md` owns the marker. Before the Workflow it runs
    `forge-guard.mjs --mark-unattended`, which writes `.a5c/forge/unattended` (git-ignored); after
    the Workflow, on every outcome, it runs `--clear-unattended <run id>`, which removes only its
    own run's marker. While the marker's mtime is under 6 hours old every ask becomes a deny.
    `forge-auto.js` has no marker step.
  - **Limits, documented in the README:** it is a net for common destructive commands, not a
    sandbox. It sees the Bash tool only, fails open, can be switched off, and does not see shell
    functions, aliases, other runners or SQL read from files.
  - The guard is split into `forge-guard.mjs` (hook runner and marker CLI) and three modules it
    imports: `forge-guard-lex.mjs` (lexer and keyword prefilter), `forge-guard-paths.mjs` (prefix
    stripping and path resolution) and `forge-guard-rules.mjs` (per-command rules).
- **New: product challenge (build only).** Build PHASE A now classifies the task as
  `taskKind: feature | fix | refactor | docs | chore` and lists a feature's new user-facing
  surfaces. For a feature with at least one, step 5b runs a fresh subagent that did not write the
  plan; it returns at most 5 points (right problem, simpler version, riskiest assumption) before
  the requirements freeze. It never blocks, and when it doesn't run it prints
  `Product challenge skipped: <reason>`. It is never part of `/forge:ship`. gstack's own
  evaluations found no measured gain from plan reviews; this ships as an unmeasured aid that is
  easy to turn off (`FORGE_PRODUCT_CHALLENGE=off`).
- **Docs:** README gains `## Configuration` (the `.a5c/forge.json` keys `acceptanceGlob`, `ui.rtl`,
  `ui.i18n`, `guard`; the env vars `FORGE_CODEX`, `FORGE_GUARD`, `FORGE_PRODUCT_CHALLENGE`; the
  scope flags and signals) and `## Destructive-command guard`; `/forge:help` gains the guard,
  product challenge and configuration sections.
- **Fix: the codex review no longer reports a review it could not read as clean.** When git
  could not run, or the run was outside a git repository, `forge-codex-review.mjs` saw an empty
  diff and answered `ok` ("empty diff against main"). Review mode now answers `unavailable` with
  `git could not run: <cause>` or `not inside a git repository`; plan mode still needs no repo.
  A `--base` that names no commit, locally or on `origin`, is likewise `unavailable` with
  `base ref "<base>" not found` instead of an empty diff.
- **Fix: `tests/forge-codex-review.test.mjs` runs on Windows.** Its child env lacked
  `SystemRoot`/`ComSpec`/`PATHEXT` and git, so 22 of 28 tests failed there; on win32 the harness
  now passes those through and appends git's and System32's directories after the codex stub.
- **Tests:** 605 in all (78 in 0.6.0). New: `forge-scope`, `ui-reviewer`, `forge-agents-check`,
  `forge-auto-fallback`, the guard suites (`forge-guard`, `-parse`, `-bypasses`, `-arc`),
  `product-challenge` and `version-docs`.

## 0.6.0

- **New: evidence-backed PRs.** Every Forge PR now has an Evidence section that pairs each
  requirement with proof a reviewer can check without re-running the work.
  - **Frozen requirements:** at plan approval, `forge-evidence.mjs freeze` writes
    `.a5c/forge/requirements.json` from the repo's acceptance spec (ids verbatim) or the task's
    Definition of Done. Plan additions are marked agent-added; ship never adds any. Edits after
    the first commit are flagged as drift.
  - **Agent declares location, script computes status:** agents write only where each proof is
    (`.a5c/forge/evidence.json`). The script re-runs every proof itself, with `shell: false`,
    through the repo's own test runner, and ignores any status an agent wrote. A requirement
    with no proof stays listed as ⚠️ open.
  - **Strength labels:** `mocked` / `mocked?`, `frozen before impl`, `new test`, `pre-existing`,
    `mutation-verified`. Local-only artifacts are flagged as unreachable; a PR head with no CI
    gets a ⛔ line and an open item.
  - **Your PR template stays:** the section is inserted into `.github/PULL_REQUEST_TEMPLATE.md`
    (an existing Evidence/Test section is filled), never replacing it.
- **Wired through the arc:** build freezes in PHASE A, grades after the gate in PHASE B, and drives
  the PHASE C gap-audit from the result (✅ only for a ✅ row). Ship does the same with an Evidence
  phase pinned to the working branch like the gate; a branch mismatch forces every row open. The
  run summary gains an `Evidence: n✅ n❌ n⚠️ n⏭` line.
- **New file:** `scripts/forge-evidence.mjs`. New tests: `tests/forge-evidence.test.mjs` and
  `tests/evidence-arc.test.mjs`, plus a check that the README lists every shipped helper.

## 0.5.0

- **New: optional cross-model review lens.** An OpenAI model now gives a second opinion
  next to the seven Claude reviewers.
  - **Plan challenge:** one adversarial pass over the plan, shown at approval in `build`
    and handed to the implementer in `ship`.
  - **Review lens:** `codex-reviewer` joins the battery for non-trivial diffs. Its findings
    go through the same Claude skeptic verification as every other finding.
- **Backend setting:** `FORGE_CODEX=auto|cli|api|off`. `auto` uses the Codex CLI if it is
  installed and logged in, else the OpenAI API if `OPENAI_API_KEY` is set, else skips. It
  falls back only when the CLI can't run, never after a CLI error. Every run names its
  backend.
- **Fail-open:** the lens never blocks a run and is never reported as passed when skipped.
  Usage bills the user's own OpenAI/ChatGPT account, and the run summary marks it as
  external.
- **Tests:** `selectReviewers()` is now a pure function. With `FORGE_CODEX=off`, the
  engine's prompts and result are identical to 0.4.3 apart from the new `codexLens` field.
  The bundled-agents test now reads reviewer names from `selectReviewers()`.
- **New files:** `scripts/forge-codex-review.mjs` with its two schemas, and
  `agents/codex-reviewer.md`. 53 tests in all.

## 0.4.3

- **Fix: bundle `database-reviewer`.** The DB/API/auth lens previously fell back to a
  general-purpose agent on fresh installs: `workflows/forge-auto.js` and
  `commands/build.md` (PHASE B) both named `database-reviewer`, but `agents/` never
  shipped it. Added a test (`tests/agents-bundled.test.mjs`, `npm test`) that every
  reviewer the arc names is bundled, that every agent honours the verdict contract,
  and that the README's bundled-agents list matches `agents/`.

## 0.4.2

Three defects surfaced by the 2026-08-03 branch-C ship run. All three are
`/forge:ship`-only — `/forge:build` runs in-session on the live checkout and hits
none of them.

- **Fix: `/forge:ship` could not launch at all on a Windows checkout.** The
  Workflow tool's permission validator rejects a script containing control
  characters (*"script contains control characters that would be hidden in the
  approval dialog"*), and with `core.autocrlf=true` every line of
  `workflows/forge-auto.js` ends in `\r`. Ship was unlaunchable from the installed
  plugin path; the workaround was running an LF-stripped copy. `.gitattributes`
  now pins `*.js`/`*.mjs`/`*.md`/`*.json` to `eol=lf`.

  Note the error names `script`, not `args`, even when the caller passed only
  `scriptPath` — rewriting the task prompt does not help. Diagnose with Node, not
  grep: git-bash `grep -c $'\r'` reported 0 CRs on a file that had 284.

- **Fix: the gate could measure a different branch than the one under review.**
  All agents share ONE working tree, so a checkout by any of them relocates every
  later step. On the branch-C run the fast gate reported PASS for
  `docs/linkedin-export-verified` — not the feature branch — and the run then
  reported that as this branch's gate result. `scope` now returns the working
  branch, every downstream prompt (review, verify, resolve, gate, repair, slow,
  ship) is pinned to it, `GATE_SCHEMA` requires the branch each gate MEASURED, and
  a mismatch is logged and forced to red rather than inherited as green.

- **Fix: the summary meter reported `~0 agents` for every ship run.** Workflow
  agents never write `subagent_tokens` notifications into the session transcript —
  they write `agent-<id>.jsonl` under
  `<projectDir>/<sessionId>/subagents/workflows/wf_<runId>/`. A 26-agent run
  metered as 0 agents / 28K, understating it by an order of magnitude and feeding
  a meaningless verdict. The meter now falls back to the newest Workflow run dir
  when the session read finds no agents (never both, so a build run is not
  double-counted), names each agent from its own first prompt line, and prints the
  `agent source:` it used. `--workflow <dir>` pins a specific run.

## 0.4.1

- **Fix: the `## Open items` list never parsed on a CRLF checkout.**
  `scripts/forge-summary.mjs` split `SKIPPED.md` on a bare line-feed, which leaves a
  trailing carriage return on every line under Windows/CRLF. JavaScript treats CR as a
  regex LINE TERMINATOR, so the dot in the checkbox pattern could not match it and
  EVERY item failed to parse. The section was found, zero items were collected, and
  Phase D printed **"Open items: none — all boxes checked ✅"** regardless of what the
  file actually contained.

  A silent false negative on the one section whose entire job is surfacing unfinished
  work — the summary was most confident exactly where it was blindest. It now splits on
  a CRLF-tolerant pattern.

  Two things worth knowing when auditing whether past runs were affected: the parser
  takes the **FIRST** `## Open items` heading in the file, so historical per-PR sections
  sitting above the live list will shadow it; and only `##` matches, not `###`.

## 0.4.0

- **Closing run-summary + token meter (`scripts/forge-summary.mjs`).** Every run (build and
  ship) now ends with a compact, fixed-format summary instead of a hand-tallied prose recap:
  - A **per-phase / per-step token table** (Recon / Design / Tests / Implementation / Review
    battery / Resolve / …), one row per agent, plus an **Orchestration (main-loop)** row and a
    measured **TOTAL**. Numbers are read from the authoritative on-disk meter — the Claude Code
    session transcript, which records per-turn `usage` (orchestration loop) and every subagent's
    `subagent_tokens` — so totals are **measured, not estimated**. Output tokens are the headline
    (matches the statusline `↓ tokens` + the Workflow `budget.spent()`).
  - A **rule-based defensibility verdict** (🟢 defensible / 🟡 heavy-justify / 🔴 runaway) from
    agent-count ÷ changed-files (and the budget for ship), so the 5M-on-a-one-line pattern is
    flagged automatically, not by vibe.
  - The **`## Open items`** list parsed from `SKIPPED.md`, with a 🆕 marker on items added this
    run (detected via `git diff <base> -- SKIPPED.md`).
- **`SKIPPED.md` convention:** genuinely-open / owner-action items go under a `## Open items`
  heading as `- [ ]` checkboxes (flip to `- [x]` when resolved) so the meter can parse them.
- build.md gains **Phase D — RUN SUMMARY** (always runs); ship.md prints the same block after the
  Workflow returns. The meter is journal-independent (reads only the session transcript), so it
  works identically for babysitter (build) and Workflow (ship).

## 0.1.0

- Initial release.
- `/forge:forge "<task>"` — the two-step orchestration arc: babysitter **PLAN** (Phase 0
  reuse-audit → author process → present → pause for approval) then **EXECUTE** (drive the
  run with the review battery, TDD-first, full gate, human breakpoints, do-NOT-merge PR),
  closing with an **"anything left out?"** gap-audit.
- Bundles six repo-agnostic review agents: `code-reviewer`, `security-reviewer`,
  `typescript-reviewer`, `performance-optimizer`, `refactor-cleaner`, `silent-failure-hunter`.
- Preflight checks for the required **babysitter** plugin and degrades gracefully when an
  optional gate or named agent is absent.
