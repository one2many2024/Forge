# Forge

**One command that ships a feature end to end — with the discipline baked in.**

**How Forge differs** from six official Anthropic plugins, checked against their files at a pinned
commit (what each does and does not do, with a citation for every cell:
[docs/COMPARISON.md](docs/COMPARISON.md)):

| Capability | Forge | code-review | pr-review-toolkit | feature-dev | claude-security | security-guidance | ralph-loop |
|---|---|---|---|---|---|---|---|
| Plan gate (approve the plan before code) | ✅ build | — | — | ✅ | partial (scope only) | — | — |
| TDD (tests written first) | ✅ | — | — | — | — | — | partial (prompt advice) |
| Review battery | ✅ eight reviewers + optional cross-model lens | ✅ | ✅ | partial | ✅ | partial | — |
| Proven findings (a failing test per bug) | ✅ | — | — | — | partial | — | — |
| Full gate (lint, typecheck, tests, build) | ✅ | — | — | — | partial | — | — |
| Evidence per requirement | ✅ | — | — | — | — | — | — |
| Do-not-merge PR | ✅ | — (comments) | — | — | — | — | — |
| Preview QA | ✅ opt-in | — | — | — | — | — | — |
| Gap audit | ✅ | — | — | — | — | — | — |
| Run summary (+ Value, with the benchmark) | ✅ tokens and time; Value block (no numbers until the benchmark is published) | — | — | partial | — | partial | — |

> **Prerequisite: the babysitter plugin.** `/forge:build` runs on the
> [babysitter](https://github.com/a5c-ai/babysitter) run engine, so install it before Forge:
>
> ```bash
> claude plugin marketplace add a5c-ai/babysitter
> claude plugin install --scope user babysitter@a5c.ai
> ```
>
> then restart Claude Code. `/forge:help` checks for it. `/forge:ship` needs the `Workflow` tool instead.

Forge runs a full feature arc — reuse-audit → plan → frozen requirements → test-driven
implementation → parallel review battery → proven findings → full quality gate → evidence → do-NOT-merge PR →
gap-audit → run-summary — on top of the
[babysitter](https://github.com/a5c-ai/babysitter) run engine. It comes in two modes:

- **`/forge:build "<task>"`** — *interactive*. Drives the arc on babysitter's run lifecycle and
  **pauses at two human breakpoints** (a design-gate, then a final sign-off). The default for
  most work.
- **`/forge:ship "<task>" [+budget]`** — *autonomous*. The same arc with **no pauses**, driven by
  a deterministic **Workflow engine**; runs start-to-finish, opens the PR, and reports back.

It's the difference between "write me a feature" and "plan it, build it test-first, review it
from every relevant angle, gate it, open a do-NOT-merge PR, and tell me what's still open and what it cost."

> **Command names:** Claude Code namespaces every plugin command by its plugin, so the commands
> are `/forge:build`, `/forge:ship`, and `/forge:help` (just as babysitter's is
> `/babysitter:plan`). A bare `/forge` does **not** resolve.

---

## The commands

| Command | Mode | Pauses? | Engine | Budget flag |
|---|---|---|---|---|
| `/forge:build "<task>"` | interactive | design-gate + sign-off | babysitter run lifecycle | — |
| `/forge:ship "<task>" [+budget]` | autonomous | none | Workflow engine (`workflows/forge-auto.js`) | optional `+<budget>` (e.g. `+800k`) |
| `/forge:help` | — | — | — | — |

Use **build** when the task is non-trivial, ambiguous, or you want to steer the design before it
builds. Use **ship** when it's well-scoped and you want to walk away and review the finished PR.

---

## What the arc does

### Phase A — PLAN
- **Phase 0 reuse-audit** — scans existing migrations, routes, env vars, dependencies, and
  imports so the plan *extends* what's there instead of duplicating it, and flags where the
  task's stated assumptions are wrong.
- Picks a **process shape** (flat phase-list for well-defined work; a hypotheses tree when the
  first step is "investigate") and classifies the task as `taskKind: feature | fix | refactor |
  docs | chore`, listing the new user-facing surfaces (route, page, table, agent, command,
  setting) of a feature.
- **Product challenge (build only, optional).** For a `taskKind: feature` that adds at least one
  new user-facing surface, a fresh subagent that did not write the plan asks: is this the right
  problem, is there a simpler version with the same user value, and what is the riskiest
  assumption. It returns at most 5 points, shown next to the cross-model plan challenge and
  before the requirements freeze, so accepted points become plan additions. It never blocks and
  never auto-approves; otherwise it prints `Product challenge skipped: <reason>`. Turn it off
  with `FORGE_PRODUCT_CHALLENGE=off`. It is never part of `/forge:ship`.
- Authors the work with **drift-resistant prompts** (specs read at run time, not paraphrased) and
  tests ordered *before* implementation.
- **Freezes the requirements** to `.a5c/forge/requirements.json` before any work starts (see
  [Evidence-backed PRs](#evidence-backed-prs)).
- **build** presents the plan and **stops for your go-ahead**; **ship** proceeds automatically.

### Phase B — EXECUTE
- Read-before-write; traces the runtime call path for brownfield changes.
- **Test-driven**: author from the contract, confirm RED, implement to GREEN.
- **Token-conscious parallel pre-commit review battery** — scoped to the changed-file set via
  `scripts/forge-scope.sh`. Always runs `code-reviewer`, `security-reviewer`, `typescript-reviewer`,
  `silent-failure-hunter`, `refactor-cleaner`; adds `performance-optimizer` + `database-reviewer` (DB / RLS / API-security)
  only when the touched files warrant it, `ui-reviewer` when `TOUCHES_UI=1` on a non-trivial diff
  (with the `HAS_RTL` / `HAS_I18N` repo signals in its prompt), plus the optional **cross-model
  lens** (`codex-reviewer`) on non-trivial diffs. That makes eight Claude reviewers plus an
  optional OpenAI second opinion. Every bundled reviewer is launched as `forge:<name>`.
  Every CRITICAL/HIGH/MEDIUM is resolved; false positives are refuted with evidence.
- **Proven findings** (0.9.0): bug-class findings are proved with a failing test before the vote,
  fixed at the cause and checked by a fix-breaker — see [Proven findings](#proven-findings).
- **build** pauses at the design-gate and final sign-off (never auto-approved); **ship** does not.
- **Full gate** (fix failures — including pre-existing — before proceeding): unit → build → lint →
  typecheck → E2E → any DB/security checks → spec-lock suites, each summarised to pass /
  failing-excerpt via `scripts/gate-summary.sh`. A skip is not a pass.
- **Grades the evidence**: `scripts/forge-evidence.mjs` re-runs every declared proof and writes the
  PR's Evidence section.
- Commits per step, pushes the named branch only, opens a **do-NOT-merge** PR with a substantive
  body and the appropriate migration comment.

### Phase C — GAP-AUDIT
Re-reads your task's definition of done and reports each item as ✅ done · ⚠️ consciously omitted
(with justification) · ⛔ genuinely open · 🧹 housekeeping — plus the PR link. An item is ✅ only
when its evidence row is ✅.

### Phase D — RUN SUMMARY
Closes every run (build *and* ship) with one compact, fixed-format block via
`scripts/forge-summary.mjs` — not a hand-written recap:
- a **per-phase / per-step token table** (Recon / Design / Tests / Implementation / Review
  battery / Resolve / …), one row per agent, plus an **Orchestration (main-loop)** row and a **TOTAL**;
- a **rule-based verdict** — 🟢 defensible / 🟡 heavy-justify / 🔴 runaway — from agent-count ÷
  changed-files (and the budget, for ship), so a runaway is flagged automatically, not by feel;
- the **`## Open items`** parsed from `SKIPPED.md`, with a 🆕 on anything added this run;
- an **`Evidence: n✅ n❌ n⚠️ n⏭`** line copied from the evidence result.

The numbers come from the Claude Code **session transcript** — the on-disk record of per-turn
`usage` for the orchestration loop and every subagent's reported `subagent_tokens`. Output tokens
are the headline. Record open/owner-action items under a `## Open items` heading with `- [ ]`
checkboxes so the meter can list them.

> **⚠️ Accuracy disclaimer — please read.** The run-summary's token counts, timing, totals, and
> verdict are derived from the session transcript on a **best-effort basis** and are provided
> **"as true and accurate as we could measure."** They are approximations that may be affected by
> transcript-format changes, un-instrumented or background work, retries, prompt caching, rounding,
> or measurement gaps, and are intended for **relative, informational guidance only** — *not* for
> billing, cost accounting, or any authoritative accounting of usage. Forge and its authors make
> **no warranty** as to their accuracy and accept **no liability** for any decision made in reliance
> on them. Your AI provider's own usage and billing records are the sole source of truth.

---

## Evidence-backed PRs

Every Forge PR pairs each requirement with proof a reviewer can check without re-running the work.
The review question moves from "does it work?" to "is the proof convincing?". Two rules shape it:

1. **The agent that did the work doesn't grade it.** Requirements are frozen before
   implementation, and pass/fail is computed by a deterministic script, never typed by an agent.
2. **Repo-agnostic.** Forge detects what a repo has, degrades gracefully, and never overwrites the
   repo's own PR template.

**Freeze (plan approval).** `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-evidence.mjs freeze` writes
`.a5c/forge/requirements.json`: from the repo's acceptance spec when one applies
(`acceptance/*.acceptance.json`, configurable via `.a5c/forge.json` → `acceptanceGlob`), ids and
text verbatim; otherwise the task prompt's Definition of Done list, verbatim. Plan additions get
`origin: "plan"` and show as *agent-added* (ship never adds them). Editing the file afterwards
needs a new human breakpoint; the report warns at the top of the section if it changed after its
first commit.

**Declare, don't grade.** The executing agent writes only *where* each proof is:

```json
{ "R1": { "type": "test",    "file": "tests/x.test.mjs", "name": "rejects expired token", "mocked": false },
  "R2": { "type": "e2e",     "file": "e2e/login.spec.ts", "name": "member is denied", "artifact": "<CI artifact URL>" },
  "R3": { "type": "command", "run": ["npm","run","check:rls"], "expectExit": 0, "expectStdout": "0 violations" },
  "R4": { "type": "manual",  "reason": "needs a production billing toggle" } }
```

**Report (after the gate).** `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-evidence.mjs --base main --branch <working branch>`
re-runs every runnable proof with `shell: false` (Jest `-t`, Vitest `-t`, Playwright `-g`,
`node --test --test-name-pattern`, detected from `package.json`; a repo's own
`npm run verify:acceptance` JSON report is used instead when it exists) and computes:

| Status | Meaning |
|---|---|
| ✅ pass | the proof re-ran and passed |
| ❌ fail | the proof re-ran and failed |
| ⚠️ open | no proof, unrunnable (e.g. runner not detected, name matched nothing), manual, or unreachable |
| ⏭ skipped | declared skip with a reason, also listed in `SKIPPED.md` |

| Strength label | Derived from |
|---|---|
| `mocked` / `mocked?` | declared, or found (`jest.mock`, `vi.mock`, `msw`, `page.route(`, `__mocks__`) but not declared |
| `frozen before impl` | the test was committed before the branch's first non-test commit (true TDD) |
| `new test` / `pre-existing` | added on this branch / already on the base |
| `mutation-verified` | the test file has an `@mutation-verified` block naming that test |

An artifact must be an `http(s)` URL or a file committed in the PR; a local path such as
`test-results/…` makes the row ⚠️ open. The **CI on PR head** line reads the head commit's check
runs with `gh`; if none ran it prints ⛔ and adds an open item. The script writes
`.a5c/forge/evidence.md`, `pr-body.md` (the section inside the repo's own
`.github/PULL_REQUEST_TEMPLATE.md`, every repo section kept) and `evidence.result.json`, and always
exits 0: it reports, it doesn't block. In ship, the evidence task is pinned to the working branch
like the gate, and a branch mismatch forces every row to ⚠️ open.

## Proven findings

A reviewer's finding is a claim. Since 0.9.0 Forge tries to turn each bug-class claim into a test
that fails because of it, before anyone votes on it or fixes it. The order is
**Review → Prove → Verify → Resolve**, in both `/forge:build` and `/forge:ship`.

**Which findings.** CRITICAL / HIGH / MEDIUM findings from `code-reviewer`, `security-reviewer`,
`typescript-reviewer`, `silent-failure-hunter`, `database-reviewer` and `ui-reviewer` (functional
findings) are proved: the top `prove.max` (default 8) by severity, in a stable order, and in ship
only as many as the agent headroom allows. The rest are listed as `not proved (over cap)` and go
to the skeptic vote. Performance, cleanup, design and cross-model findings keep the vote and are
labelled voted, never proven.

**Prove.** A verifier writes ONE test, in one new file named for the finding, in the repo's own
framework and conventions, that fails on the branch because of the finding. Its failing
assertion's message (not the test name) must contain `FORGE-PROOF:<id>` (`F1`, `F2`, …), which ties
the failure to the finding. `scripts/forge-prove.mjs run` then decides,
not the agent:

1. it runs the test twice on the head; both runs must be assertion failures on that marker, not a
   loader or runner error (a flaky pair is `not reproduced`, an import error an `invalid test`; a
   `SyntaxError` that carries the marker counts, because it can be the bug itself);
2. it runs a control: the test must pass at the base commit, or, when the code under test is new
   on the branch (a new file, function or method), a sanity case on ordinary input must pass on the
   head. A test that fails on the marker at the base too is a failing control, and a base run that
   cannot be set up is `control unavailable`: both are an `invalid test`;
3. it records `proven`, `not reproduced` or `invalid test` in `.a5c/forge/prove/<id>.json`, and moves a
   test that will not be fixed (not proven, or set aside) to `.a5c/forge/prove/<id>.parked/`, so it
   never turns the gate red.

The proof test runs with `shell: false`, a timeout and without secret-named environment variables
(keys, tokens, passwords, certificates); the base run happens in a throwaway git worktree. That is
not an OS sandbox: the head runs can still read files in the repo. Each run that proves something starts with
`forge-prove.mjs config --reset`, and the ledger only counts this branch's records that match their
finding; a later run on the same branch that proves nothing leaves the earlier ledger in place, and
the Evidence section says when it was recorded. A proof test must be a new, regular, untracked and
not-ignored file outside `.git`, `node_modules` and the ledger dir, or it is neither run nor moved. Anything not proven goes to the vote.

**Worth fixing.** Each proven finding gets a 1–5 score with a reason. Below `prove.minScore`
(default 3) it is `set aside (proven, low value)` and listed, not fixed. A missing score never
sets a proven bug aside.

**Fix, then try to break the fix.** In Resolve, one proven finding at a time, a fixer fixes the
cause (never the proof test) and runs `forge-prove.mjs check-fix`, which re-runs the unchanged
proof test; an edited proof test is never "fixed". A fresh **fix-breaker** asks: does it fix the
class, what did it break nearby, does the test still test the bug? It may add one failing test.
One repair round, then `proven, fix failed` is an open item, and its failing proof test stays in
the tree, so the gate stays red until the bug is fixed. Passing proof tests stay in the PR as
regression tests, one per bug. A fix counts only when it is committed.

**Outputs.** The evidence proof type `finding` (`{ "type": "finding", "id": "F1" }`) is computed by
`forge-evidence.mjs`: ✅ proven and fixed, ❌ proven and not fixed, ⚠️ voted or not reproduced. Any
status an agent writes is ignored. The ledger lives in the working tree, so these checks catch a
changed test, a stale or foreign record and drift, not a deliberate forgery of a record (which
shows in the PR diff). The Evidence section adds a "Proven findings" table with a row
per proven finding (`file:line`, test name, fix commit, score), and the run summary prints:

```text
Findings: N raised · P proven · F fixed · S set aside · V voted (R refuted)
```

**Off switch.** `prove.enabled` false (`.a5c/forge.json` → `"prove": { "enabled": false }`) keeps the 0.8.0 flow
(every finding voted, then resolved), and `/forge:ship "<task>" --no-prove` does the same for one
run. `prove.max` (0–50) and `prove.minScore` (1–5) can be set there too.

**Credit.** The method is adapted, in our own words, from
[anthropics/claude-quickstarts](https://github.com/anthropics/claude-quickstarts)
`pr-review-crew/GUIDE.md` (MIT, commit `e8af19b80b483eb805b54e1559a3498a32006535`): the sections
"Prove each bug", "The skeptic", "Fix the code", "Review the fix" and "Repair a failed fix". No
prompt or code was copied.

---

## Preview QA

Opt-in, and off unless `qa.enabled` is `true`. Preview QA opens the PR's deployed Vercel preview in
a real browser after the branch is pushed, and checks each route × viewport for console errors,
uncaught page errors, failed requests (status ≥ 400 or a network failure), horizontal overflow
and, on `dir="rtl"` pages, direction contradictions. It checks the deployed preview, not your test
suite. With QA off, build and ship run in exactly the 0.7.0 order; ship spawns one extra
`qa:config` agent that reads the config and nothing else.

Turn it on in `.a5c/forge.json` (every key except `enabled` is optional; the values shown are the
defaults, apart from `enabled`, `previewUrl`, `routes` and `shaProbe`):

```json
"qa": {
  "enabled": true,
  "previewUrl": "https://myapp-git-{branch}-team.vercel.app",
  "fromGithubDeployments": true,
  "environment": "Preview",
  "deploymentCreators": ["vercel[bot]"],
  "shaProbe": { "path": "/api/version", "field": "sha" },
  "waitSeconds": 600,
  "runTimeoutSeconds": 300,
  "routes": ["/", "/settings"],
  "viewports": ["desktop", "mobile"],
  "ignoreRequests": ["/_vercel/insights"],
  "ignore": ["https://widget.example.com", "/ResizeObserver loop/i"],
  "strictThirdParty": false,
  "maxScreenshots": 12
}
```

| Key | Default | Effect |
|---|---|---|
| `enabled` | `false` | only the boolean `true` turns QA on; `"true"` warns and stays off |
| `previewUrl` | `null` | branch-alias template; `{branch}` becomes Vercel's branch slug. `https://` (or `http://localhost` / `http://127.0.0.1`) |
| `fromGithubDeployments` | `true` | read the GitHub deployment for the PR head SHA through `gh api` |
| `environment` | `"Preview"` | matches `Preview` exactly, or `Preview – <project>` / `Preview - <project>` |
| `deploymentCreators` | `["vercel[bot]"]` | GitHub logins whose deployments and statuses count; `[]` turns the check off and removes the only defence against a hostile deployment URL receiving the bypass secret, so use `[]` only with no `VERCEL_AUTOMATION_BYPASS_SECRET` set |
| `shaProbe` | `null` | `{ "path": "/api/version", "field": "sha" }` (a JSON dot path) or `{ "meta": "<name>", "path": "/" }`, served from `VERCEL_GIT_COMMIT_SHA` |
| `waitSeconds` | `600` | how long resolve polls GitHub and the probe (0–3600; `0` = one attempt) |
| `runTimeoutSeconds` | `300` | the whole browser run's deadline (30–3600) |
| `routes` | `["/"]` | always visited, before routes derived from changed `app/**/page.*` files |
| `viewports` | both | `desktop` (1280×800) and/or `mobile` (390×844, touch, DPR 2) |
| `ignoreRequests` | `[]` | substrings of request URLs whose failures are dropped |
| `ignore` | `[]` | an origin (exact match), a `/regex/flags` or plain text matched against the finding message |
| `strictThirdParty` | `false` | `true` makes third-party findings fail a row |
| `maxScreenshots` | `12` | caps screenshots of clean rows (0–100) |

An invalid value warns and takes the default; an unknown key warns.

**Draft, then ready.** With QA on, ship (and build, right after the evidence task) pushes the
branch and opens the PR as a **draft**, then runs resolve → run → skeptic Verify → Resolve → at
most one re-run → commit the QA artifacts → `verify-head` → evidence re-run, and only then marks
the draft ready with `gh pr ready`. Ready needs a green gate, a last QA pass that ran with no
failing finding, and `verify-head` ok. A QA skip does not block `gh pr ready` on its own: it shows
as ⚠️ with its reason and an open item, and is never a pass.
A QA skip on the re-run, after a failing pass (or after a not-ok `verify-head`), never clears
that failure, so the PR stays draft.
Skips the workflow decides itself (`branch unknown`, `agent/budget ceiling`, `QA did not run`)
count like an agent failure: QA never reached the preview, so they DO keep the PR draft.
An agent failure is not a skip: a QA agent that throws or returns nothing ends QA with
`QA agent <label> failed` and the PR stays draft, with a PR comment giving the reason. In build,
the evidence table and `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-qa.mjs table` are shown together at the final sign-off,
and `gh pr ready` runs after it.

**SHA binding.** QA only tests a preview built from the PR head SHA. A successful GitHub deployment
for exactly that SHA wins, and QA runs on that deployment's own `environment_url`, so the
deployment URL is preferred over the template whenever both exist. Only deployments and statuses
created by `qa.deploymentCreators` count. That creator filter is what stops any app with
`deployments:write` from pointing the bypass secret at its own host; the `https://` (or localhost)
rule only keeps the secret off plaintext HTTP, and an attacker's host can serve https too. So
`deploymentCreators: []` is safe only when no bypass secret is set. The `previewUrl`
template is used only when GitHub cannot confirm a deployment and `qa.shaProbe` returns the full
head SHA (a short SHA or prefix never matches). Resolve records what it confirmed in
`.a5c/forge/qa.resolve.json` (local, never committed), and `run` refuses any other origin or SHA.
If that record cannot be written, resolve skips. The routes list `run` reads is
`.a5c/forge/qa.routes.json`, also local and never committed.

> **Branch-alias warning.** A Vercel branch alias is one DNS label of at most 63 characters; for a
> long branch name Vercel truncates it and appends a hash Forge cannot reproduce. Forge skips
> rather than guess, so prefer the deployment URL (`fromGithubDeployments`) for long branch names.

**The bypass secret.** `VERCEL_AUTOMATION_BYPASS_SECRET` is read from the environment only: no flag
takes it, so it is never in argv, and it is never written to disk. `main` deletes it from
`process.env` after reading it, so spawned `git` / `gh` / the browser do not inherit it. It is
added in a `context.route` handler, and sent only to the exact preview origin (scheme + host +
port must all match), through `route.fetch` with `maxRedirects: 0`, so a redirect goes back to the
browser and its next hop is judged on its own origin; third-party requests never get it. No
context-wide header option is used. Tracing, video and HAR recording stay off, because they can
capture request headers. Every string the script prints or writes goes through a scrubber that
replaces the secret (raw and URL-encoded) with `[redacted]`.

**Findings, refutations and third parties.** Every finding records its source origin. A finding
from another origin is third-party: it is LOW and does not fail a row unless `strictThirdParty`
is `true`. QA findings go through the same skeptic Verify as reviewer findings (at least one vote
each, LOW included). Only the Verify step may refute one, with `forge-qa.mjs refute --phase verify
--input <file.json>` (reason, evidence as `file:line`, a URL or a screenshot path, and a majority
`--votes k/n`); the arc uses `refute --input` so skeptic text never reaches a shell. A refuted row
renders `✅ pass · n refuted: <reasons>`, never a plain pass, and the PR body lists every refuted
finding under "Refuted QA findings". A refuted finding that returns on the re-run with the same
signature (type + origin + message + route + viewport) stays refuted; refuting one occurrence
never clears the same error on another route or viewport.

**verify-head.** `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-qa.mjs verify-head --tested <sha>` gates ready: the tested SHA
must be an ancestor of HEAD, and the diff since it may touch only QA's own artifacts
(`docs/pr/<branch-slug>/qa/*.png`, `.a5c/forge/qa.result.json`, `evidence.md`,
`evidence.result.json`, `pr-body.md`, `gaps.md`). Anything else re-runs QA (still at most once)
or leaves the PR draft with the reason.

> **Tip: Vercel Ignored Build Step.** The QA artifact commit triggers a new preview build. Skip
> preview builds whose changes since the last deployed commit touch only `docs/pr/**` and `.a5c/**`:
>
> ```sh
> [ "$VERCEL_ENV" != production ] && git diff --quiet "${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}" HEAD -- . ':(exclude)docs/pr/**' ':(exclude).a5c/**'
> ```
>
> Vercel runs the command when the build starts: exit `0` skips the build (the deployment is
> `CANCELED`), exit `1` builds. In production `[` fails, so the command exits `1` and production
> always builds: it must never be skipped, because a rebase or a fast-forward merge can land on
> `main` ending in an artifact-only commit, and `HEAD^` would then skip the real changes under it.
> In a preview it diffs against `VERCEL_GIT_PREVIOUS_SHA` (the last successful deployment of the
> branch, set only when an Ignored Build Step is configured), not `HEAD^`, so a push of several
> commits is judged as a whole; `HEAD^` is the fallback for a branch's first deployment. Any other
> non-zero exit (for example `git` failing on a shallow clone) builds. The command runs in the
> project's **Root Directory** and its pathspecs are relative to it, so as written it is for a
> project whose Root Directory is the repo root. In a monorepo with a sub-directory Root
> Directory, `.` covers only that directory (a change to a shared package elsewhere would be
> skipped too) and the excludes never match the repo-root `docs/pr/` and `.a5c/`: use
> `':(top)' ':(top,exclude)docs/pr/**' ':(top,exclude).a5c/**'` instead of
> `. ':(exclude)docs/pr/**' ':(exclude).a5c/**'`.

**Screenshots are committed.** One full-page screenshot per row lands in
`docs/pr/<branch-slug>/qa/` and is committed, so it counts as committed-file evidence for the `qa`
proof type. Screenshots are CSS-scale and clipped to the first 8000 CSS px. A row with a failing
finding always gets one; `maxScreenshots` caps clean rows only. Committed screenshots can show app data,
including error pages that dump headers or environment details.
The scrubber does not touch images: review them before the PR leaves draft.

**Skip reasons.** Every skip is ⚠️ with its reason, adds `- [ ] Preview QA ⚠️ skipped — <reason> (<sha7>)`
to `SKIPPED.md` → `## Open items` and to the PR's "Not covered by this PR", and is never a pass.
"Not configured" (QA off) only prints `QA: not configured` in the run summary. This is the
complete list: `tests/version-docs-qa-review.test.mjs` extracts every reason literal from the
scripts and the workflow and fails when one is missing here. `forge-qa.mjs` (`resolve`, `run`)
prints these:

| Reason (as printed) | When |
|---|---|
| `head SHA unknown (need a full 40-hex --sha)` | `resolve` got no full 40-hex head SHA (no `--sha` and `git rev-parse HEAD` failed) |
| `enabled but no preview URL source` | no `previewUrl` and `fromGithubDeployments` is false |
| `URL never ready within <n>s` | GitHub never showed a ready deployment for the head SHA before the deadline, and no `previewUrl` + `shaProbe` pair is configured |
| `only stale deployments (for <sha7>), none for <sha7>` | the same timeout, when GitHub has deployments only for other SHAs |
| `preview deployment for <sha7> failed (<state>)` | the head SHA's deployment ended in `error` / `failure` |
| `cannot confirm preview is built from <sha7>` | GitHub was not queryable and there is no `previewUrl` + `shaProbe`, or the probe never returned the head SHA |
| `branch has no usable slug for the previewUrl template` | the template has `{branch}` and the branch name gives an empty Vercel slug (or the branch is unknown) |
| `previewUrl is not a valid URL after substitution` | the expanded `previewUrl` template does not parse as a URL |
| `branch alias label exceeds 63 chars; Vercel truncates it — rely on fromGithubDeployments` | the expanded template's first label is too long |
| `preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET` | 401/403 with no secret |
| `preview is protected (probe redirected to <origin>); …` | the `shaProbe` request was redirected to another origin |
| `preview rejected the bypass secret (<status>)` | 401/403 with the secret set |
| `tested SHA unknown; pass --sha <40-hex head SHA> from resolve` | `run` got no full 40-hex `--sha` |
| `run needs --url <https preview URL, or http on localhost / 127.0.0.1>` | `run`'s `--url` is missing or not a usable preview URL |
| `--url origin <origin> is not the resolved preview origin <origin> in .a5c/forge/qa.resolve.json` | `run` was pointed at an origin `resolve` did not confirm |
| `--sha <sha7> is not the sha resolve confirmed (<sha7>)` | `run` was given a SHA `resolve` did not confirm |
| `could not record the resolved preview in .a5c/forge/qa.resolve.json (<code>)` | `resolve` confirmed a preview but could not write the record `run` is bound to |
| `branch "<branch>" gives no usable screenshots folder (docs/pr/<slug>/qa)` | the branch name gives no usable `docs/pr/<slug>` folder |
| `run needs --routes-file <file>` | no `--routes-file` |
| `routes file <file> is outside --cwd` | the routes file is outside the target repo |
| `routes file <file> is missing or not { "routes": [...] }` | the routes file is missing, unreadable or the wrong shape |
| `no routes to visit` | zero routes after derivation |
| `Playwright not installed in target repo` | neither `@playwright/test` nor `playwright` resolves from the repo root |
| `Playwright browsers not installed; run npx playwright install chromium` | Chromium is missing |
| `browser launch failed: <first line of the error>` | Chromium is installed but did not launch |
| `run timed out after <n>s` | the run passed `runTimeoutSeconds`; partial rows are discarded |
| `preview redirected off-origin (likely protection/SSO)` | the first route ended on another origin (on later routes it is a HIGH finding) |
| `forge-qa <subcommand> failed: <message>` | an unexpected error inside `resolve` or `run`; it never blocks |
| `<reason>; result file not written: <why>` | any of the above, when the skipped `qa.result.json` could not be written |
| `result file not written: <why>` | `run` visited the preview but could not write `qa.result.json`; it is never reported as ran |

The evidence table, `forge-summary.mjs` and `forge-qa.mjs table` show these when there is no
usable result for the branch: `QA did not run (qa.result.json missing)`,
`QA did not run (qa.result.json unreadable)`, `qa.result.json is from branch <branch>`,
`QA is enabled but did not run on this branch`, `QA ran but recorded no rows`, and
`no reason recorded` for a skipped result without a reason; an evidence row for a skipped
result reads `QA skipped — <reason>`.

The workflow decides these itself (ship):

| Reason (as printed) | When | PR |
|---|---|---|
| `qa:resolve returned no url` / `qa:resolve returned a url without a 40-hex sha` / `qa:resolve returned an unusable url or source` | the `qa:resolve` agent's answer is unusable | a skip, like the script's |
| `qa:run reported status <status>` | the `qa:run` agent reported neither `ran` nor a reason | a skip, like the script's |
| `branch unknown` | the branch could not be determined, so QA never started | stays draft |
| `agent/budget ceiling` | the agent or budget ceiling was hit before or during QA (printed as `Preview QA skipped: agent/budget ceiling`) | stays draft |
| `QA did not run` | no QA pass happened at all | stays draft |
| `QA re-run skipped after <n> failing finding(s): <reason>` (or `after verify-head not ok (<why>)`) | the one re-run skipped after a failing pass | stays draft |
| `the Preview QA skip was not recorded by qa:open-items (<reason>)` | a skip that `open-items` did not add to `SKIPPED.md` | stays draft |
| `QA agent <label> failed` / `Preview QA failed (<error>)` | not a skip: an agent failure | stays draft |

Playwright comes from the target repo, library API only: Forge never adds it as a dependency,
never loads the repo's `playwright.config` and never runs its test runner. Agent-driven
interactive flows (clicking through forms) are out of scope in 0.8.0.

---

## What Forge costs and what you get

Forge spends more tokens than a plain session: a plan, tests first, a review battery, proofs, a
full gate. Whether that buys enough is a measurement, not a claim, so Forge ships a benchmark
harness and reports only what it measured. There is **no published run yet**:
[docs/BENCHMARK.md](docs/BENCHMARK.md) says so, and this README draws no comparison.
The comparison sentence and the directory listing wait for a full paired run, and on 2026-12-18 the
owner decided not to fund one, so both wait indefinitely
([docs/DIRECTORY-SUBMISSION.md](docs/DIRECTORY-SUBMISSION.md)).

- **Protocol v2:** pre-registered in [`bench/PROTOCOL.md`](bench/PROTOCOL.md) before any run under
  it; its SHA-256 is stamped on every result line and `bench/analyze.mjs` refuses lines with another
  hash. Two arms on the same tasks: a plain `claude -p` session ("implement this, make sure it builds
  and its tests pass, commit") and `/forge:ship` run to the end of its process, with the same model,
  effort and permission mode. A Forge run counts only when Forge's own Workflow state says it
  finished; an unfinished run is recorded and never scored. There is no per-run cost cap.
- **Primary metric:** proven defects remaining per task. A blinded grader from another model family
  reviews each normalised diff, and a defect counts only when its test fails on the result and passes
  on the task's reference solution, run in a container with no network. Also: hidden PR tests, frozen
  edge-case tests, security findings introduced, regressions, mutation score of the tests each arm
  added, unrelated files and diff size, cost and time; and, as a separate metric, the owner's own
  verdicts on blinded pairs.
- **Tasks:** real merged PRs from permissively licensed TypeScript/JavaScript repositories, reset to
  the PR's parent, with the PR's own tests kept hidden until grading; plus six tasks on a small
  Next.js + Supabase fixture app ([`bench/tasks/`](bench/tasks/), [`bench/fixtures/`](bench/fixtures/)).
- **Superseded:** protocol v1, its dated amendment and their results (a pilot and a preliminary run)
  are not a measure of Forge: no Forge run finished its process. See
  [`bench/SUPERSEDED.md`](bench/SUPERSEDED.md).

**Per run:** the run summary ends with a **Value** block in two separate parts: *Measured in this
run* (cost, time, findings proven and fixed, gate failures fixed before the push, regressions
caught) and *Expected compared to not using Forge* (the benchmark's numbers for this run's size
bucket, labelled as benchmark or estimate, never as a measurement of this run). Until the benchmark
has at least five tasks of that size it prints one line: `Value: No benchmark data for this task
size yet`, and no numbers; with no published benchmark, that is every run.

**Bench mode:** `FORGE_BENCH=1` in the environment makes `/forge:ship` commit locally and stop:
no push, no PR, no Preview QA, no CI wait. It is read from the environment only; `.a5c/forge.json`
cannot set it. `bench/run.mjs` sets it for the Forge arm and runs every task in a throwaway copy
with no git remote.

---

## What stays human — in both modes (never automated)

- **Merge to `main`** — always requires human review. Forge only ever opens a do-NOT-merge PR.
- **Applying a migration to prod** — forge writes the migration into the PR; a human applies it.
- **A red gate is never bypassed** — no weakened tests, no skips-as-pass. A failing gate stops the
  run (build asks you; ship opens a failing/draft PR with the diagnosis).

## Ship: budget, depth, and self-caps

Autonomy removes *pauses*, not *safeguards*. `/forge:ship`:
- takes an optional **`+<budget>`** token target (e.g. `+800k`) that lets it look harder — more
  finder rounds, deeper adversarial verify, wider fan-out. Omit it for a **baseline** run.
- enforces **hard ceilings before every agent spawn**: a **750k output-token cap** (`budget.spent()`)
  and a budget-scaled **agent-count cap**. On either it aborts to the PR step, opens the PR with
  what it has, and reports the cap reason — never a silent runaway.
- **scales depth to the diff**: a trivial (comment/doc/config) change uses a minimal reviewer set,
  skips build/e2e, and skips deep verify. The gate runs a FAST loop (lint/tsc/unit, source-only
  repairs that never edit tests) and a SLOW pass (build/e2e) **at most once, never in a loop**.

> Wall-clock isn't enforceable inside the engine (its runtime forbids `Date`). Watch `/workflows`
> and `TaskStop` a run that stalls.

---

## Bundled review agents

Forge ships its eight Claude review agents so the battery works on a fresh install: `code-reviewer`,
`security-reviewer`, `typescript-reviewer`, `performance-optimizer`, `refactor-cleaner`,
`silent-failure-hunter`, `database-reviewer`, `ui-reviewer` — plus `codex-reviewer`, the forwarder
for the optional cross-model lens (see below). Each returns a `{ satisfied, findings[], summary }`
verdict the arc consumes.

`ui-reviewer` runs only when `TOUCHES_UI=1` on a non-trivial diff. It is a static code reviewer
(it cannot see rendered pixels): accessibility (WCAG 2.2 AA at code level), responsive/mobile, and
loading/empty/error states, always; RTL (logical properties, `dir`, mirrored icons, bidi
isolation) only when the repo signal `HAS_RTL=1`; hard-coded strings only when `HAS_I18N=1`.

Forge calls its agents by their plugin-namespaced name, `forge:<name>` (for example
`forge:code-reviewer`), so a user or project agent with the same name no longer replaces Forge's.
Every build and ship run starts with `forge-agents-check.mjs`, which prints one ⚠️ line, with the
path, for each such same-named agent. If a `forge:<name>` agent type is unavailable, the arc logs it
and falls back to a general-purpose agent with the same review lens — it never skips a review.

## Cross-model review (optional)

Every bundled reviewer and every adversarial skeptic is Claude, so one model family would otherwise
grade its own work. The optional cross-model lens adds a second opinion from an OpenAI model:

- **Plan challenge:** after PLAN, the model attacks the plan once (up to 8 objections). `build` shows
  them at plan approval. `ship` hands them to the implementer, who must address or explicitly
  reject each one in the PR body.
- **Review lens:** `codex-reviewer` joins the battery for non-trivial diffs. Its findings go through
  the same dedup, cap and **Claude skeptic verification** as every other finding, with no bypass.
  It runs once per review.

| `FORGE_CODEX` | Behaviour |
|---|---|
| `auto` (default) | Codex CLI if installed and logged in → else the OpenAI API if `OPENAI_API_KEY` is set → else skipped |
| `cli` | Codex CLI only: Forge never touches an API key |
| `api` | OpenAI API only, even if Codex is installed (`FORGE_OPENAI_MODEL`, default `gpt-6.1-terra`) |
| `off` | disabled; the arc behaves exactly as without the lens |

- **Fallback:** happens only when the CLI *can't* run (not installed or not logged in). A CLI that
  runs and then times out or errors is reported as such, not retried via the API. Every run states
  which backend it used.
- **Two backends, different strengths:** the CLI runs read-only inside your repo and can open
  surrounding code. The API sees the diff plus the full changed files. Your key is read from the
  environment, sent only to OpenAI, never logged, and redacted from all output.
- **Fail-open:** missing, logged out, slow or garbled means the run continues, and the lens is
  reported as ⚠️ skipped with its reason, never as passed.
- **Cost and prerequisites:** usage is billed to **your own OpenAI/ChatGPT account**, not Claude, and
  isn't counted in Forge's token meter. You need either the Codex CLI, logged in with a ChatGPT plan
  (Free included) or an API key, or an `OPENAI_API_KEY` from an account with API billing.

Inspired by OpenAI's [codex-plugin-cc](https://github.com/openai/codex-plugin-cc) (Apache-2.0);
Forge calls the Codex CLI or the OpenAI API directly and does not bundle the plugin.

## Destructive-command guard

**The guard runs in every Claude Code session where Forge is installed, not just Forge runs.**
`hooks/hooks.json` registers a `PreToolUse` hook on the `Bash` tool that runs
`scripts/forge-guard.mjs` before every Bash call. It reads the command text and answers **allow**,
**ask** or **deny**:

- **allow prints nothing** and exits 0, so your normal permission prompt still applies. The guard
  never auto-approves a command; it only adds asks and denies.
- **ask / deny** print the documented `hookSpecificOutput` JSON (`hookEventName: "PreToolUse"`,
  `permissionDecision`, and a reason naming the rule, e.g. `forge-guard [rm-rf-outside]: …`).
- **Off switches:** `FORGE_GUARD=off` in the environment, or `"guard": false` in the repo's
  `.a5c/forge.json`. Either allows every command without classifying it. A `FORGE_GUARD=off`
  written *inside* a command never disables it.
- **Unattended runs:** `/forge:ship` has no one to answer an ask, so `commands/ship.md` writes
  `.a5c/forge/unattended` (`forge-guard.mjs --mark-unattended`) before the Workflow and removes it
  afterwards on every outcome (`--clear-unattended <run id>`, which removes only its own run's
  line; the marker holds one line per active run and is deleted when the last one clears).
  While that marker's mtime is under 6 hours old, every ask becomes a deny. An older marker
  (a crashed session) is ignored. The marker is git-ignored.
- **Fail-open:** any error inside the hook allows the command and prints one stderr line,
  `forge-guard: error, allowed: <message>`. A broken guard never blocks every Bash call.

Commands are split on `;`, `&&`, `||`, `|` and newlines, and the strictest decision wins, even when a
later part does not parse. `bash -c`, `sh -c`, `eval`, `$( … )`, backticks and heredocs fed to a
shell are unwrapped (up to 4 levels). A shell reading its script from a pipe is classified only
when the piped text is a literal `echo` / `printf`; any other source (`cat x.sh | sh`,
`curl … | bash`) asks (`shell-stdin`). Leading `VAR=value`, shell reserved words (`if`, `then`,
`do`, `else`, `elif`, `while`, `until`, `!`, `{`) and the prefixes `sudo`, `command`, `time`,
`nohup`, `exec`, `env`, `npx`, `bunx`, `pnpm dlx`, `pnpm exec`, `yarn dlx` and `npm exec` are
stripped, along with a package's `@version` (`npx vercel@latest`). A `cd` / `pushd` earlier in
the command is followed: later relative paths are checked against every directory it may have
moved to, and one the guard cannot follow (a variable, `cd -`, `popd`) makes them ask. Paths resolve against the repo root and
the session's cwd, including Windows forms (`C:\…`, `/c/…`, `%USERPROFILE%`; letter case is ignored).

| Rule | Decision | Matches |
|---|---|---|
| `rm-rf-inside` | allow | `rm` with `-r`/`-R`/`--recursive` (with or without `-f`) whose every target is strictly inside the repo and not `.git` (`rm -rf node_modules`, `rm -rf dist/*`) |
| `rm-rf-repo-root` | ask | the same, targeting the repo root (`.`, `./`, `$PWD`, `./*`, `*`) |
| `rm-rf-git-dir` | ask | the same, targeting `.git` or anything inside it |
| `rm-rf-outside` | deny | the same, targeting `/`, a drive root, `~`, `$HOME`, `%USERPROFILE%`, `..` or any path outside the repo |
| `rm-rf-unresolved` | ask | the same, with a variable, `$( … )`, `~user`, drive-relative `C:foo`, a `..` in or after a glob or brace (`src/{..,x}`), or a relative path after a `cd` the guard cannot follow |
| `rm-rf-no-repo` | ask | the same, outside any git repo (deny still applies to `/`, `~` and their ancestors) |
| `git-push-mirror` | deny | `git push --mirror`, with or without force |
| `git-push-all-force` | deny | `git push --all` with force |
| `git-push-delete-protected` | deny | deleting `main`/`master` (`git push origin :main`, `--delete main`, `-d main`) |
| `git-push-force-protected` | deny | force (`-f`, `--force`, `--force-with-lease`, `-fu`, `+refspec`) to `main`/`master`, including `HEAD:main`, `src:main`, `refs/heads/main`, and a bare `git push -f` while on `main`/`master` |
| `git-push-force-unknown-branch` | ask | a force push with no target while the current branch can't be read (detached HEAD, not a repo) |
| `git-push-force-other` | allow | a force push to any other branch |
| `git-reset-hard` | ask | `git reset --hard` |
| `git-clean-force` | ask | `git clean -f`, `--force`, `-fdx` |
| `git-discard-worktree` | ask | `git checkout -- <paths>`, `git checkout .`, and any `git restore` that touches the worktree (not `--staged` alone) |
| `find-delete-outside` | ask | `find … -delete` with a start path outside the repo or unresolved (inside the repo it is allowed) |
| `xargs-rm` | ask | `xargs … rm …` |
| `sql-destructive` | deny | `DROP TABLE/SCHEMA/DATABASE`, `TRUNCATE`, or `DELETE FROM` without `WHERE`, run through `psql`, `mysql`, `mariadb`, `sqlite3`, `supabase db execute` or `prisma db execute` (arguments, heredoc, here-string or piped-in text). SQL words elsewhere (`grep "DROP TABLE"`, `echo`, `git log -S`) are fine |
| `supabase-reset-remote` | deny | `supabase db reset --linked` or `--db-url` |
| `supabase-reset-local` | ask | `supabase db reset` (local) |
| `vercel-prod` | deny | `vercel --prod`, `vercel deploy --prod`, `--target production`, `vercel promote`, `vercel rm`, `vercel remove` |
| `variable-command` | ask | the command name is itself a variable or substitution (`$X -rf /`) |
| `eval-variable` | ask | `eval` of only variables (`eval "$CMD"`) |
| `unwrap-depth` | ask | wrapping nested deeper than 4 levels |
| `unparsable` | ask | unbalanced quotes or an unterminated substitution, in a command that mentions a rule keyword |
| `unterminated-heredoc` | ask | a heredoc with no terminator, in a command that mentions a rule keyword |
| `shell-stdin` | ask | a shell reading its script from a pipe whose source is not a literal `echo` / `printf` (`cat x.sh | sh`, `curl … | bash`) |
| `none` | allow | nothing matched |

**It is a net for common destructive commands, not a sandbox.** Limits:
- it sees the **Bash tool only**, not other tools or commands you run yourself;
- it **fails open** on error, and the off switches turn it off;
- it does not see shell functions or aliases, or commands wrapped in other runners (`timeout`,
  `nice`, scripts on disk);
- it does not read files: SQL from a file (`psql -f x.sql`, `psql < x.sql`) is not inspected;
- it does not cover `git branch -D` or a remapped `push.default`.

Hook contract: [hooks](https://code.claude.com/docs/en/hooks) and
[plugins reference](https://code.claude.com/docs/en/plugins-reference)
(`https://code.claude.com/docs/en/hooks`, `https://code.claude.com/docs/en/plugins-reference`).

## Configuration

Per-repo settings live in `.a5c/forge.json` (optional; every key is optional):

| Key | Effect |
|---|---|
| `acceptanceGlob` | where `forge-evidence.mjs freeze` looks for the acceptance spec (default `acceptance/*.acceptance.json`) |
| `ui.rtl` | `true` / `false` forces the `HAS_RTL` repo signal; absent or non-boolean means detection |
| `ui.i18n` | `true` / `false` forces the `HAS_I18N` repo signal; absent or non-boolean means detection |
| `guard` | `"guard": false` turns the destructive-command guard off for this repo (strict boolean) |
| `qa` | Preview QA, off unless `qa.enabled` is `true`; every key is in [Preview QA](#preview-qa) |
| `prove.enabled` | `false` keeps the 0.8.0 flow (no Prove phase); default `true` — see [Proven findings](#proven-findings) |
| `prove.max` | how many findings are proved per run, 0–50 (default 8, by severity) |
| `prove.minScore` | 1–5; a proven finding scored below it is set aside, not fixed (default 3) |

Example: `{ "ui": { "rtl": true, "i18n": false }, "guard": false }`.

| Environment variable | Effect |
|---|---|
| `FORGE_CODEX` | `auto` (default) / `cli` / `api` / `off` — the cross-model lens backend |
| `FORGE_GUARD` | `FORGE_GUARD=off` turns the guard off in every session that inherits it |
| `FORGE_PRODUCT_CHALLENGE` | `FORGE_PRODUCT_CHALLENGE=off` skips the build-only product challenge |
| `VERCEL_AUTOMATION_BYPASS_SECRET` | Preview QA sends it only to the exact preview origin; read from the environment only |

Scope flags and signals printed by `scripts/forge-scope.sh`:

| Name | Kind | Set when | Gates |
|---|---|---|---|
| `TOUCHES_DB` | diff flag | `migrations/`, `*.sql` or `supabase/` changes | `database-reviewer` (and turns on `TOUCHES_PERF`) |
| `TOUCHES_API` | diff flag | API route handlers change (`/api/`, `routes/`, `route.ts`) | `database-reviewer`, the slow gate (and turns on `TOUCHES_PERF`) |
| `TOUCHES_AUTH` | diff flag | auth, RLS, middleware, proxy, RBAC or permission files change | `database-reviewer` |
| `TOUCHES_PERF` | diff flag | DB/API changes, `*.tsx`/`*.jsx`, or query/repository/worker/queue/batch/cron/cache files | `performance-optimizer` |
| `TOUCHES_UI` | diff flag | `components/`, `app/**` page/layout/loading/error/not-found, `*.css`/`*.scss`, `tailwind.config.*`, or any `*.tsx`/`*.jsx` outside an `api/` path | `ui-reviewer`, the slow gate (build/e2e) |
| `HAS_RTL` | repo signal | tracked source sets `dir` to rtl, configures an `he`/`ar`/`fa`/`ur` locale, uses Tailwind `rtl:` variants, or ships such a locale file; override `ui.rtl` | RTL checks in `ui-reviewer` |
| `HAS_I18N` | repo signal | a `package.json` depends on `next-intl`, `i18next`, `react-i18next`, `react-intl` or `@lingui/*`, or the repo has a `messages/` or `locales/` directory; override `ui.i18n` | i18n checks in `ui-reviewer` |

Repo signals describe the repo, not the diff. They read tracked files only (`git ls-files` /
`git grep`), never `node_modules`, docs, tests, fixtures or stories.

## Helper scripts

Portable, dependency-free scripts. In both arcs they run from the plugin's own directory,
`${CLAUDE_PLUGIN_ROOT}/scripts/` (Claude Code substitutes the plugin's install path into Forge's
command and agent text; `/forge:ship` passes it to the Workflow as `args.pluginRoot`), with the
target repo as the working directory. Each script finds its siblings (the codex schemas, the
modules it imports) next to itself, and reads and writes only the repo it runs in.

**Forge adds no files of its own to your repo, and your PR never contains them.** Until 0.10.0 the
prompts copied these scripts into the repo's `scripts/` "on first use", so they ended up in the
PR. Copies already committed in the target repo by an earlier Forge are left alone and never run:
every command names the plugin's path, so the plugin's version wins and behaviour matches the
installed plugin. Delete those copies whenever you like. As a safety net, the fast gate of both
arcs runs `bash "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-scope.sh --check-helpers <base>`, which fails
when the branch adds `scripts/forge-*` or `scripts/gate-summary.sh` (committed, staged or
untracked) to a repo that is not Forge itself. The `.a5c/forge/` run artifacts are intentional
and stay.

- **`forge-scope.sh`** — computes the changed-file set + the `TOUCHES_DB/API/AUTH/PERF/UI` diff
  flags that scope the review battery and gate its conditional lenses, plus the `HAS_RTL` /
  `HAS_I18N` repo signals for `ui-reviewer` (detected from tracked files only, never
  `node_modules`; `.a5c/forge.json` → `"ui": { "rtl": true|false, "i18n": true|false }` overrides).
- **`forge-agents-check.mjs`** — run at the start of every build and ship: warns, with the path,
  about each user or project agent that has the same name as a bundled one. Always exits 0.
- **`gate-summary.sh`** — runs a gate and emits only `PASS` or the exit code + failing lines, so
  green logs never flood context.
- **`forge-codex-review.mjs`** (+ two `forge-codex-review.schema.*.json`) — the cross-model runner:
  picks the backend, calls the model, normalises the output into one fail-open JSON envelope.
- **`forge-evidence.mjs`** — freezes the requirements at plan approval, then re-runs every declared
  proof and renders the PR's Evidence section into the repo's own PR template.
- **`forge-prove.mjs`** — proven findings: `config` reads `prove.*`, `run` runs a proof test twice on
  the head plus a control and records proven / not reproduced / invalid, `check-fix` re-runs the
  unchanged proof test after the fix, `record` writes the findings ledger and `line` prints the run
  summary's `Findings:` line. One JSON line per call; always exits 0 (a usage error exits 2).
- **`forge-qa.mjs`** — Preview QA's deterministic half: `config` reads the `qa` block of
  `.a5c/forge.json` (off unless `qa.enabled` is `true`), and `resolve` picks the preview to test,
  bound to the PR head SHA — the GitHub deployment's own URL first, a `previewUrl` template only
  when `qa.shaProbe` confirms the SHA (also when GitHub never shows a ready deployment for it
  before `waitSeconds`), otherwise ⚠️ skipped with the reason and what GitHub and the probe last
  saw. A deployment URL must be `https://` (or `http://localhost` / `http://127.0.0.1`), and only
  deployments and statuses created by `qa.deploymentCreators` count (GitHub logins, default
  `["vercel[bot]"]`; `[]` turns the check off). The creator filter, not the `https://` rule, is the
  defence against a third party with `deployments:write` posting a status that points the bypass
  secret at its own host, so `[]` is safe only with no bypass secret set. Every skip
  of an enabled config writes a skipped `.a5c/forge/qa.result.json`, so a stale result never
  passes. Reads `VERCEL_AUTOMATION_BYPASS_SECRET` from the environment only and scrubs it from
  all output. config and resolve always exit 0; an unknown subcommand exits 2.
- **`forge-qa-config.mjs`**, **`forge-qa-resolve.mjs`** — `forge-qa.mjs`'s modules: the `qa`
  config reader, slugs, template and secret scrubber; and the GitHub-deployment / `shaProbe`
  preview resolution. `forge-qa.mjs` is the CLI and re-exports every module's public surface.
- **`forge-qa-run.mjs`**, **`forge-qa-collect.mjs`** — `forge-qa.mjs run`: visits each route ×
  viewport of the preview with Playwright resolved from the target repo (library API only; its
  `playwright.config` and test runner are never loaded), records console/page errors, failed
  requests, horizontal overflow and `dir="rtl"` contradictions with one full-page screenshot
  under `docs/pr/<branch-slug>/qa/`, and writes `.a5c/forge/qa.result.json`. Always exits 0. The
  bypass header is added only in a `context.route` handler, only for the exact preview origin,
  with redirects returned to the browser (`maxRedirects: 0`); tracing, video and HAR stay off.
  `--url` must be `https://` (or `http://localhost` / `http://127.0.0.1`), and when `resolve` has
  recorded the preview it confirmed (`.a5c/forge/qa.resolve.json`, local, never committed) run
  refuses any other origin or a `--sha` other than the resolved one. `--sha` is required: run
  never falls back to local HEAD. A route that ends on another origin is a HIGH finding, and on
  the first route it skips the run (`preview redirected off-origin (likely protection/SSO)`).
  Screenshots are CSS-scale and clipped to the first 8000 CSS px (the row says so when clipped).
  **G4 as applied:** a row with a *failing* finding (third-party ones only under
  `strictThirdParty`) always gets a screenshot; every other row, a third-party-only LOW row
  included, counts as clean against `maxScreenshots`. Committed screenshots can show app data,
  including error pages that dump request headers or environment details; the secret scrubber
  does not touch images, so review them before the PR leaves draft.
- **`forge-qa-routes.mjs`** — `forge-qa.mjs routes`: config routes plus routes derived from
  changed `app/**/page.*` files; dynamic segments become open items, and changed UI files that
  map to no visited route are listed as not covered by preview QA.
- **`forge-qa-findings.mjs`**, **`forge-qa-head.mjs`** — the `qa.result.json` contract (finding
  signatures, third-party rules, refutation carry-over by signature), `forge-qa.mjs refute`
  (Verify phase only, with `--evidence` and a majority `--votes k/n`; the arc passes reason and
  evidence in a JSON file via `--input <file>` — under the OS tmpdir or the repo's `.a5c/`,
  deleted once read — so skeptic text never reaches a shell) and `forge-qa.mjs
  verify-head --tested <sha>` (the tested SHA is an ancestor of HEAD and the diff since touches
  only QA's own artifacts).
- **`forge-qa-evidence.mjs`** — Preview QA as the PR sees it: grades the `qa` evidence proof
  type (`{ "type": "qa", "route", "viewport" }`) for `forge-evidence.mjs` from
  `qa.result.json` (✅ pass, `✅ pass · n refuted: <reasons>`, ❌ with findings, ⚠️ open when QA
  skipped, did not run on this branch, has no such row, or the row's screenshot is not a committed
  `docs/pr/<branch-slug>/qa/*.png`; the repo's `verify:acceptance` never replaces it), adds the
  skip / open / not-covered lines and the "Refuted QA findings" list to the PR body (only with
  `qa.enabled`), renders `forge-summary.mjs`'s `QA:` line, and backs `forge-qa.mjs open-items`,
  which adds a skipped run (only a skip) to `SKIPPED.md` → `## Open items`, idempotently, and
  `forge-qa.mjs table`, the Markdown QA table (route, viewport, status, failing findings,
  screenshot) shown with the evidence table at the build sign-off.
- **`forge-summary.mjs`** — the Phase D run-summary / token meter (Node; reads the session transcript). Ends with the Value block from **`forge-value.mjs`** (pure; reads `docs/benchmark-summary.json` when published).
- **`forge-guard.mjs`** — the destructive-command guard (see above). Runs from the plugin as the
  `PreToolUse` hook in every session and is never copied; `--mark-unattended` /
  `--clear-unattended <id>` is the marker CLI `commands/ship.md` calls.
- **`forge-guard-lex.mjs`**, **`forge-guard-paths.mjs`**, **`forge-guard-rules.mjs`** — the guard's
  shell lexer and keyword prefilter, its prefix stripping and path resolution, and its per-command
  rules. `forge-guard.mjs` imports them; like it, they run from the plugin and are never copied.

---

## Requirements

- **[Claude Code](https://claude.com/claude-code)**.
- **`/forge:build`** needs **[babysitter](https://github.com/a5c-ai/babysitter)** — the run engine
  it orchestrates (installed in step 1 below; Forge also preflights for it).
- **`/forge:ship`** needs the **`Workflow` tool** available in the session. If it isn't, ship tells
  you and offers `/forge:build` as the interactive fallback.

## Install

```bash
# 1. Prerequisite for /forge:build — the orchestration engine
claude plugin marketplace add a5c-ai/babysitter
claude plugin install --scope user babysitter@a5c.ai

# 2. Forge
claude plugin marketplace add one2many2024/Forge
claude plugin install --scope user forge@forge
```

Restart Claude Code, then:

```
/forge:build "Add a GET /api/health route returning { status: 'ok', ts }, with a unit test. Branch feat/health-endpoint."
```

Forge produces a plan, pauses for your approval (build), executes it through the gate, opens a
do-NOT-merge PR, and finishes with the gap-audit + run-summary.

## Usage notes

- The task prompt is free-form — include ground truth, constraints, branch name, and the definition
  of done; the richer the prompt, the tighter the arc.
- Forge **never merges** — it opens the PR for you to review and merge.
- `build` pauses twice (plan approval, final sign-off) plus at any design gate the process defines;
  you can approve in a word. `ship` runs unattended — watch `/workflows` if you want to observe it.
- `/forge:help` prints the mode guide any time.

## Updating forge itself

After any change to the Forge repo, **bump `.claude-plugin/plugin.json` `version`** — `claude plugin
update` compares semver, not commit SHA, so without a bump it silently no-ops on every machine.
Then: `claude plugin marketplace update forge` → `claude plugin update forge@forge` → **restart**.

## License

MIT © 2026 Eli Gur. See [LICENSE](./LICENSE).

Forge orchestrates, and depends on, the separate **babysitter** plugin, which has its own authors
and license.

