---
description: "Explains the forge commands — build (interactive) and ship (autonomous): what they do, arguments, and when to use each."
argument-hint: "(no arguments)"
---

# /forge:help — how to use forge

First check the prerequisite: the babysitter plugin is installed when a `babysitter:` skill or
`/babysitter:` command is available in this session (or `claude plugin list` shows
`babysitter@a5c.ai`). If it is not installed, start your reply with this warning, then print the guide:

> ⚠️ babysitter is not installed, and `/forge:build` needs it. Install it with
> `claude plugin marketplace add a5c-ai/babysitter` and
> `claude plugin install --scope user babysitter@a5c.ai`, then restart Claude Code.

Print the guide below to the user verbatim (fill in nothing — it is static help). Do not run
any task; if the user included a task prompt, tell them to pass it to `/forge:build` or
`/forge:ship` instead.

---

**Forge** runs our full feature arc — reuse-audit → plan → freeze requirements → TDD → implement
→ parallel review battery → gate → evidence → do-NOT-merge PR → gap-audit — in one command. It ships in two modes:

## `/forge:build "<task>"` — interactive (guided)
- **What:** the arc on **babysitter's run lifecycle**, pausing at **two human breakpoints** —
  a design-gate after the core design, and a final sign-off before commit/PR.
- **Use when:** the task is non-trivial, ambiguous, or you want to steer the design before it
  builds. This is the default for most work.
- **Args:** `"<the full task / instructions prompt>"` (quoted). No budget flag.
- **You will be asked:** to approve the plan, then to sign off before the PR is opened.

## `/forge:ship "<task>" [+<budget>]` — autonomous (hands-off)
- **What:** the same arc with **no pauses**, driven by a deterministic **Workflow engine**.
  Runs start-to-finish and opens a do-NOT-merge PR on its own, then reports back.
- **Use when:** the task is well-scoped and you want to walk away and review the PR.
- **Args:**
  - `"<task prompt>"` (quoted) — required.
  - `+<budget>` (optional, e.g. `+800k`) — a token target that lets ship look **harder**
    (more finder rounds, deeper adversarial verify, wider fan-out). Omit it for a
    **baseline** run — ship still completes the whole arc, just at default depth.
- **Self-cap:** ship stops at **750k output tokens** regardless of budget; on the cap it opens
  the PR with what it has and says so.

## Evidence-backed PRs
Every Forge PR has an **Evidence** section pairing each requirement with proof you can check
without re-running the work, so review asks "is the proof convincing?" rather than "does it work?".

- **Frozen first.** At plan approval the requirements are frozen to `.a5c/forge/requirements.json`:
  from the repo's acceptance spec when there is one, else the task's Definition of Done, verbatim.
  Plan additions are marked *agent-added*. Any later edit is flagged as drift.
- **The agent declares where the proof is; the script computes the status.** Agents only write
  proof locations to `.a5c/forge/evidence.json`. `scripts/forge-evidence.mjs` re-runs every proof
  itself (the named test through the repo's runner, or a command with no shell) and sets ✅ pass ·
  ❌ fail · ⚠️ open (no proof, unrunnable or unreachable) · ⏭ skipped (with a reason, also in
  `SKIPPED.md`). A requirement with no proof stays in the table as ⚠️ open.
- **Strength labels:** `mocked` / `mocked?` (mocks found but not declared), `frozen before impl`
  (test committed before any implementation), `new test`, `pre-existing`, `mutation-verified`
  (the test file has an `@mutation-verified` block naming it).
- **CI on PR head:** read from GitHub; when no CI ran on the PR's head commit it says ⛔ and adds
  an open item.
- **Your template stays.** The section is inserted into the repo's own
  `.github/PULL_REQUEST_TEMPLATE.md` (an existing Evidence/Test section is filled), never replacing it.

## Proven findings
Since 0.9.0 the order is **Review → Prove → Verify → Resolve** in build and ship. CRITICAL / HIGH /
MEDIUM findings from the code, security, typescript, silent-failure, database and ui reviewers get
a verifier's failing test (its assertion message carries `FORGE-PROOF:<id>`), which
`scripts/forge-prove.mjs run` runs twice on the head plus a control (passes at the base commit, or a
sanity case for new code): proven / not reproduced / invalid test. The top `prove.max` (default 8)
are proved; the rest, and performance / cleanup / design findings, keep the skeptic vote. A proven
finding scored below `prove.minScore` (default 3) is set aside; the others are fixed at the cause,
checked with `forge-prove.mjs check-fix`, reviewed by a fix-breaker, with one repair round. The
Evidence section gets a row per proven finding (proof type `finding`); the run summary prints
`Findings: N raised · P proven · F fixed · S set aside · V voted (R refuted)`. Off:
`prove.enabled` false (`"prove": { "enabled": false }` in `.a5c/forge.json`), or `/forge:ship "<task>" --no-prove`.

## Preview QA (opt-in)
Off unless `.a5c/forge.json` → `"qa": { "enabled": true, … }`. After the push, Forge opens the PR's
Vercel preview in a real browser (Playwright from the target repo, library API only) and records
console/page errors, failed requests, overflow and RTL contradictions per route × viewport. With
QA off both flows keep the 0.7.0 order.
- **Keys:** `enabled`, `previewUrl` (`{branch}` template), `fromGithubDeployments`, `environment`,
  `deploymentCreators` (default `["vercel[bot]"]`), `shaProbe`, `waitSeconds`, `runTimeoutSeconds`,
  `routes`, `viewports`, `ignoreRequests`, `ignore`, `strictThirdParty`, `maxScreenshots`.
- **Draft, then ready:** the PR opens as a draft; QA → Verify → Resolve → at most one re-run →
  `verify-head` → evidence re-run; `gh pr ready` only with a green gate, no failing QA finding
  and `verify-head` ok. A QA skip does not block ready on its own (it is ⚠️ with an open item,
  never a pass), but a skip on the re-run after a failing pass keeps the draft.
  Workflow-decided skips (`branch unknown`, `agent/budget ceiling`) count like an agent failure
  and keep the PR draft.
  An agent failure is not a skip: `QA agent <label> failed` keeps the PR draft.
- **SHA binding:** the GitHub deployment's own URL for the head SHA wins; the `previewUrl` template
  only when `shaProbe` returns the head SHA. Vercel truncates branch aliases over 63 chars, so
  prefer the deployment URL for long branch names.
  Only `deploymentCreators` deployments count: that creator filter, not the `https://` rule, keeps
  a hostile deployment URL from getting the bypass secret, so `deploymentCreators: []` is safe only
  with no `VERCEL_AUTOMATION_BYPASS_SECRET` set.
- **`VERCEL_AUTOMATION_BYPASS_SECRET`:** environment only (never argv, never on disk), sent only
  to the exact preview origin, scrubbed from all output; tracing, video and HAR stay off.
- **Refutations:** only the Verify step can refute a finding (`forge-qa.mjs refute`, evidence +
  majority votes); a refuted row shows `✅ pass · n refuted`. A refutation carries over a re-run
  only for the same type, origin, message, route and viewport. Third-party findings are LOW and do
  not fail a row unless `strictThirdParty`.
- **Screenshots** are committed under `docs/pr/<branch-slug>/qa/` and can show app data; the
  scrubber does not touch images.
- **Tip, Vercel Ignored Build Step** (exit `0` skips the build, `1` builds): skip previews whose
  changes since the last deployed commit touch only `docs/pr/**` and `.a5c/**`, and never skip
  production (a rebase or fast-forward merge can end in an artifact-only commit):
  `[ "$VERCEL_ENV" != production ] && git diff --quiet "${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}" HEAD -- . ':(exclude)docs/pr/**' ':(exclude).a5c/**'`.
  It runs in the project's Root Directory: as written it is for a repo-root Root Directory; in a
  monorepo use `':(top)' ':(top,exclude)docs/pr/**' ':(top,exclude).a5c/**'` as the pathspecs.
- **Skip reasons** (each ⚠️ with an open item, never a pass). From `forge-qa.mjs`:
  - `head SHA unknown (need a full 40-hex --sha)`
  - `enabled but no preview URL source`
  - `URL never ready within <n>s`
  - `only stale deployments (for <sha7>), none for <sha7>`
  - `preview deployment for <sha7> failed (<state>)`
  - `cannot confirm preview is built from <sha7>`
  - `branch has no usable slug for the previewUrl template`
  - `previewUrl is not a valid URL after substitution`
  - `branch alias label exceeds 63 chars; Vercel truncates it — rely on fromGithubDeployments`
  - `preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET`
  - `preview is protected (probe redirected to <origin>); …`
  - `preview rejected the bypass secret (<status>)`
  - `tested SHA unknown; pass --sha <40-hex head SHA> from resolve`
  - `run needs --url <https preview URL, or http on localhost / 127.0.0.1>`
  - `--url origin <origin> is not the resolved preview origin <origin> in .a5c/forge/qa.resolve.json`
  - `--sha <sha7> is not the sha resolve confirmed (<sha7>)`
  - `could not record the resolved preview in .a5c/forge/qa.resolve.json (<code>)`
  - `branch "<branch>" gives no usable screenshots folder (docs/pr/<slug>/qa)`
  - `run needs --routes-file <file>`
  - `routes file <file> is outside --cwd`
  - `routes file <file> is missing or not { "routes": [...] }`
  - `no routes to visit`
  - `Playwright not installed in target repo`
  - `Playwright browsers not installed; run npx playwright install chromium`
  - `browser launch failed: <first line of the error>`
  - `run timed out after <n>s`
  - `preview redirected off-origin (likely protection/SSO)`
  - `forge-qa <subcommand> failed: <message>` (an unexpected error; never blocks)
  - `<reason>; result file not written: <why>`
  - `result file not written: <why>` (run, when qa.result.json could not be written)
  Also, with no usable result for the branch, the evidence table, summary and `table` show `QA did not run (qa.result.json missing)`, `QA did not run (qa.result.json unreadable)`, `qa.result.json is from branch <branch>`, `QA is enabled but did not run on this branch`, `QA ran but recorded no rows` or `no reason recorded`. An evidence row for a skipped result reads `QA skipped — <reason>`; QA off is `not configured`, which
  adds no open item.
- **Workflow-decided reasons** (ship):
  - `qa:resolve returned no url`, `qa:resolve returned a url without a 40-hex sha`, `qa:resolve returned an unusable url or source`, `qa:run reported status <status>` (skips, like the script's)
  - `branch unknown`, `agent/budget ceiling` (printed `Preview QA skipped: agent/budget ceiling`) and `QA did not run`: workflow-decided, they count like an agent failure and keep the PR draft
  - `QA re-run skipped after <n> failing finding(s): <reason>` (or `after verify-head not ok (<why>)`) and `the Preview QA skip was not recorded by qa:open-items (<reason>)` keep the PR draft
  - `QA agent <label> failed` / `Preview QA failed (<error>)`: an agent failure, not a skip

## What stays human in BOTH modes (never automated)
- **Merge to `main`** — always requires human review. Forge only ever opens a do-NOT-merge PR.
- **Applying a migration to prod** — forge writes the migration into the PR; a human applies it.
- **A red gate is never bypassed** — no weakened tests, no skips-as-pass. A failing gate stops
  the run (build asks you; ship opens a failing/draft PR with the diagnosis).

## The commands
| Command | Mode | Pauses? | Budget flag |
|---|---|---|---|
| `/forge:build "<task>"` | interactive | design-gate + sign-off | — |
| `/forge:ship "<task>" [+budget]` | autonomous | none | optional `+<budget>` |
| `/forge:help` | — | — | — |

## Optional: cross-model review (Codex CLI or OpenAI API)
A second opinion from a different model family. It challenges the plan once, and `codex-reviewer`
joins the review battery for non-trivial diffs. Its findings are verified by Claude skeptics like
every other finding, and it is **fail-open**: if it can't run, the run continues and reports it as
skipped (never as passed).

| `FORGE_CODEX` | Behaviour |
|---|---|
| `auto` (default) | Codex CLI if installed and logged in → else OpenAI API if `OPENAI_API_KEY` is set → else skipped |
| `cli` | Codex CLI only |
| `api` | OpenAI API only (`FORGE_OPENAI_MODEL` picks the model) |
| `off` | disabled |

It falls back to the API only when the CLI can't run (not installed / not logged in), never after
a CLI error or timeout, and every run says which backend it used. Prerequisites: the **Codex CLI**,
logged in with a ChatGPT plan (Free included) or an API key, **or** an `OPENAI_API_KEY` from an
OpenAI account with API billing. Usage bills **your own OpenAI/ChatGPT account**, not Claude.

## Review agents
Forge bundles eight Claude reviewers plus `codex-reviewer` (the cross-model forwarder) and calls
each one by its plugin-namespaced name, `forge:<name>`, so a user or project agent with the same
name never replaces Forge's. Every build and ship run starts with `forge-agents-check.mjs`, which
prints one ⚠️ line (with the path) per same-named agent. `ui-reviewer` joins the battery when
`TOUCHES_UI=1` on a non-trivial diff: accessibility, responsive/mobile and loading/empty/error
states always; RTL checks only when `HAS_RTL=1`; hard-coded strings only when `HAS_I18N=1`. It
reads code, not rendered pixels.

## Destructive-command guard (every session)
**The guard runs in every Claude Code session where Forge is installed, not just Forge runs.** A
`PreToolUse` hook on the Bash tool (`scripts/forge-guard.mjs`) classifies each command:
- **allow prints nothing**, so your normal permission prompt still applies; the guard never
  auto-approves.
- **ask** — `git reset --hard`, `git clean -f`, `supabase db reset` (local), recursive `rm` of the
  repo root or `.git`, `git-discard-worktree` (`git checkout -- <paths>`, `git checkout .`,
  worktree-touching `git restore`), `find-delete-outside` (`find … -delete` from outside the
  repo), `xargs-rm` (`xargs … rm`), a force push whose branch it cannot read, and a command it
  cannot parse safely, but only when that command contains a rule keyword (a command with none
  is allowed without parsing).
- **deny** — recursive `rm` (`-rf`, and `-r` / `--recursive` without `-f` too) of `/`, `~`,
  `$HOME`, `..` or anything outside the repo; force pushes to `main`/`master`; `--all` with
  force; `--mirror` to any target; deletes of `main`/`master`; destructive SQL through
  `psql`/`mysql`/`mariadb`/`sqlite3`/`supabase db execute`/`prisma db execute`;
  `supabase db reset --linked`/`--db-url`; `vercel --prod`, `--target production`, `promote`,
  `rm`, `remove`. Force pushes to other branches are allowed.
- **Off switches:** `FORGE_GUARD=off` in the environment, or `"guard": false` in `.a5c/forge.json`.
- **Unattended:** `commands/ship.md` owns the marker `.a5c/forge/unattended`: it writes it before
  the Workflow and clears it after, on every outcome. While the marker is under 6 hours old every
  ask becomes a deny.
- **Fail-open:** an error in the hook allows the command, with one stderr line.
- It is a net, not a sandbox: it sees the Bash tool only; it does not see shell functions or
  aliases, commands wrapped in other runners (`timeout`, `nice`, scripts on disk), or SQL read
  from files (`psql -f x.sql`); and it does not cover `git branch -D` or a remapped
  `push.default`. The full rules table is in the README.

## Product challenge (build only)
`/forge:build` classifies every task as `taskKind: feature | fix | refactor | docs | chore`. For a
`feature` that adds a new user-facing surface, a fresh subagent challenges the plan in at most 5
points (right problem? simpler version? riskiest assumption?) before the requirements freeze. It
never blocks; otherwise you see `Product challenge skipped: <reason>`. Turn it off with
`FORGE_PRODUCT_CHALLENGE=off`. It is never part of `/forge:ship`.

## Configuration
`.a5c/forge.json` (all keys optional):
| Key | Effect |
|---|---|
| `acceptanceGlob` | where the acceptance spec is read from at freeze |
| `ui.rtl` / `ui.i18n` | `true`/`false` forces the `HAS_RTL` / `HAS_I18N` repo signal |
| `guard` | `"guard": false` turns the guard off for this repo |
| `prove.enabled` / `prove.max` / `prove.minScore` | Prove on/off (default on), proofs per run (default 8), the worth-fixing threshold 1–5 (default 3) |

| Env var | Effect |
|---|---|
| `FORGE_CODEX` | cross-model lens backend (`auto`/`cli`/`api`/`off`) |
| `FORGE_GUARD` | `off` turns the guard off |
| `FORGE_PRODUCT_CHALLENGE` | `off` skips the product challenge |

`scripts/forge-scope.sh` prints the diff flags `TOUCHES_DB` / `TOUCHES_API` / `TOUCHES_AUTH` /
`TOUCHES_PERF` / `TOUCHES_UI` and the repo signals `HAS_RTL` / `HAS_I18N` (tracked files only,
never `node_modules`).

Forge's helper scripts run from the plugin's own `scripts/` (`${CLAUDE_PLUGIN_ROOT}/scripts/`),
with your repo as the working directory. Forge never adds them to your repo, and a copy your repo
already holds is never run. `forge-scope.sh --check-helpers <base>` runs in the fast gate and fails
when a branch adds one.

## Prerequisite
`build` needs the **babysitter** plugin (`claude plugin install --scope user
babysitter@a5c.ai`, then restart). `ship` needs the `Workflow` tool available in the session.

## After any repo change to forge itself
Bump `.claude-plugin/plugin.json` `version`, or `claude plugin update` silently no-ops
(it compares semver, not commit SHA). Then `claude plugin marketplace update forge` →
`claude plugin update forge@forge` → **restart**.
