---
description: "Autonomous feature arc — runs start-to-finish with NO human breakpoints, driving a Workflow engine, and opens a do-NOT-merge PR. Merge and prod-migration apply stay human."
argument-hint: "\"<the full task / instructions prompt>\"   [+<budget>]"
---

# /forge:ship — the autonomous, hands-off arc

You are running **FORGE ship** (full-auto mode) on the task in the arguments below. Unlike
`/forge:build`, ship has **no human breakpoints** — it runs the whole arc to a finished
do-NOT-merge PR without pausing. It does this by driving a deterministic **Workflow engine**
(`workflows/forge-auto.js`), not by improvising the arc turn-by-turn. For the guided variant
with design-gate + sign-off pauses, use `/forge:build`. For usage help, `/forge:help`.

**THE TASK / INSTRUCTIONS PROMPT (may end with a `+<budget>` token target, e.g. `+800k`):**

> $ARGUMENTS

If the task portion is empty, ask the user for the task prompt and stop.

---

## What ship does (and does NOT do)

- **Unattended marker (destructive-command guard).** No one is present to answer the guard's
  "ask" prompts during ship, so the guard turns every ask into a deny while a fresh marker exists.
  **Before you invoke the Workflow**, run
  `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-guard.mjs --mark-unattended` and keep the printed
  `FORGE_UNATTENDED_RUN_ID`. The marker is `.a5c/forge/unattended`. It is git-ignored, and the
  guard ignores it once its mtime is over 6 hours old, which covers a crashed session.
  If that step exits non-zero (it exits 1 outside a git repo), or prints
  no `FORGE_UNATTENDED_RUN_ID`, **stop**: tell the user the marker could not be set, show its
  stderr line, and do not invoke the Workflow, because an unattended run without the marker
  leaves the guard's asks with nobody to answer them.
  `forge-auto.js` never touches it; this command owns it.
- **Agent-name check first.** In the main loop (the Workflow has no fs), run
  `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-agents-check.mjs` and show its output verbatim. It prints
  one ⚠️ line per user or project agent that has the same name as a bundled Forge agent (the
  Workflow calls every bundled reviewer as `forge:<name>`, so that agent is not used by Forge),
  or `forge: no agent name clashes`. It always exits 0 and never blocks the run.
- **Opt-in authorized.** This command's instructions explicitly authorize the `Workflow` tool.
  Invoke the `Workflow` tool with `{ scriptPath: "${CLAUDE_PLUGIN_ROOT}/workflows/forge-auto.js",
  args: { task: "<the task prompt>", baseBranch: "main", codex: "<FORGE_CODEX, default auto>", pluginRoot: "${CLAUDE_PLUGIN_ROOT}" } }`.
  `pluginRoot` is how the Workflow names Forge's helper scripts: every helper runs from
  `${CLAUDE_PLUGIN_ROOT}/scripts/` with the repo as its working directory; helpers are never copied
  into the repo (the fast gate fails if the branch adds one).
  If the arguments carry `--no-prove`, strip it from the task and add `prove: { enabled: false }`
  to `args` (args.prove may also carry `max` / `minScore`); otherwise the Workflow reads `prove.*`
  from `.a5c/forge.json` itself through its `prove:config` agent.
  The Workflow cannot read environment variables, so read `FORGE_CODEX` in the main loop and pass
  it in (`auto` if unset). **Bench mode:** only when the environment variable `FORGE_BENCH` is
  exactly `1`, add `bench: true` to `args` (as `args.bench`). The benchmark runner (`bench/run.mjs`)
  sets it; it is read from the environment only, never from `.a5c/forge.json`, and no other value
  turns it on. In bench mode the Workflow commits locally and stops: no push, no PR, no Preview QA,
  no CI wait. Parse a trailing `+<budget>`
  (e.g. `+800k`) off the arguments and surface it to the user as the turn's token target; the
  Workflow reads it via its `budget` global. If no `+budget` is given, ship runs at **baseline
  depth** (see the engine's defaults) — it still completes the full arc.
- **Runs unattended to a PR.** The Workflow performs: reuse-audit → plan → **freeze
  requirements** → TDD tests → implement → scope → parallel review battery → **prove** → adversarial
  verify → resolve → full gate → **evidence** → commit → push → **do-NOT-merge PR** →
  gap-audit, then returns a structured report. When `.a5c/forge.json` turns preview checks on,
  the PR opens as a draft, Preview QA then runs against the pushed preview (skeptic Verify,
  Resolve, at most one re-run, verify-head, evidence re-run), and the PR is marked ready only
  after QA, with a green gate. The Workflow reads that config itself; there are no new args.
- **Evidence-backed PR.** With no human present, the frozen requirements come from the repo's
  acceptance spec or the task prompt only (`node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-evidence.mjs freeze`, never
  `--plan-file`, never `--force`); any `plan`-origin row is shown as *agent-added*. The
  implementer records only *where* each proof is in `.a5c/forge/evidence.json`. After the gate,
  `forge-evidence.mjs` (run from the plugin, like every Forge helper) re-runs every proof, computes the status and renders the Evidence section into the
  repo's own PR template. The evidence task is **pinned to the working branch exactly like the
  gate** (`--branch <branch>`; the result reports the branch it measured); a mismatch forces
  every row to ⚠️ open. The gap-audit marks a requirement ✅ only if its evidence row is ✅.
- **Optional cross-model lens** (see `/forge:help`). Unless `FORGE_CODEX=off`, an OpenAI model
  challenges the plan once, and `codex-reviewer` joins the review battery for non-trivial diffs.
  It uses the Codex CLI if installed and logged in, else the OpenAI API if `OPENAI_API_KEY` is set,
  else it is skipped with a reason. It is fail-open, and its findings are verified by Claude
  skeptics like every other finding. The workflow result's `codexLens` reports status, backend,
  raw → confirmed findings and plan objections.
- **After it returns** — **first, on every outcome** (success, error, budget/agent-cap abort, or
  a user abort / `TaskStop`), run
  `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-guard.mjs --clear-unattended <FORGE_UNATTENDED_RUN_ID>`.
  It removes only this run's line from the marker (one line per active run), and deletes the
  file only when no other run is left in it, so a concurrent ship run keeps its protection.
  If the clear step exits non-zero, report that failure loudly to the user with its stderr line (code and path) and say
  the marker at `.a5c/forge/unattended` must be removed by hand; it would otherwise turn asks into
  denies for up to 6 hours. Then surface to the user: the **PR link**, the **gap-audit** table
  (done / consciously-omitted / open / housekeeping), the **gate status**, and whether it
  **hit the 750k cap**. Then print the **closing run-summary** by running the shipped meter
  from this plugin's `scripts/` (the Workflow can't do fs; the main loop runs it), passing the
  workflow's reported `budget.spent()` target for the verdict:
  ```
  node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-summary.mjs --base main --budget <the +budget, if any> --codex-lens '<the workflow result's codexLens as JSON>'
  ```
  Print its output **verbatim** — the per-phase/per-step token table (from the session
  transcript's per-agent `subagent_tokens` + main-loop `usage`), the rule-based
  🟢/🟡/🔴 verdict (cross-checked against the budget), and the `## Open items` from `SKIPPED.md`
  (🆕 on newly-added). Do NOT re-tally tokens by hand or restate it as prose. Record any
  genuinely-open / owner-action items under a `## Open items` heading with `- [ ]` checkboxes so
  the meter can parse them. The meter also prints one `Evidence: n✅ n❌ n⚠️ n⏭` line from
  `.a5c/forge/evidence.result.json`; surface the workflow result's `evidence` next to it.

## Hard rails (non-negotiable in auto mode — autonomy removes PAUSES, not SAFEGUARDS)

1. **Never merge.** The PR is opened marked "do NOT merge … without review". A human merges.
2. **Gate is a hard stop.** If the full gate cannot go green within the engine's repair budget,
   ship **stops and opens a draft / failing PR with the diagnosis** — it never weakens a test,
   never force-commits red, never marks a skip as a pass.
3. **Prod-migration apply stays human.** Ship *writes* migrations and includes them in the PR,
   but does **NOT** apply them to prod. Prod migration application is human-gated, like merge.
4. **Hard ceilings that actually fire mid-flight.** Before EVERY agent spawn the engine checks
   both a **budget cap** (`MAX_BUDGET = 750_000` output tokens via `budget.spent()`) and an
   **agent-count cap** (`MAX_AGENTS`, budget-scaled, default 60). On either, it aborts to the
   ship step, opens the PR with what it has, and reports the cap reason — never a silent
   truncation or a runaway. Depth is also **scaled to the diff**: a trivial (comment/doc/config)
   change uses a minimal reviewer set, skips build/e2e, and skips deep verify. The gate runs a
   FAST loop (lint/tsc/unit, source-only repairs that never edit tests) and a SLOW pass
   (build/e2e) **at most once, never in a loop**. Wall-clock is NOT enforceable in-script (the
   runtime forbids `Date`); watch `/workflows` and `TaskStop` if a run stalls.
5. **Same repo conventions as build** — branch from `main`, push only the named branch,
   migration comment on the PR, Windows/PowerShell host rules, graceful degradation when a
   repo gate (Supabase checks, RALPH, tsconfig.ci) is absent.

## If the Workflow tool is unavailable

If invoking the `Workflow` tool is not possible in this environment, tell the user ship
requires it and offer `/forge:build` (which runs on babysitter) as the interactive fallback.
Do NOT silently hand-roll the autonomous arc without the engine.
