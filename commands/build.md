---
description: "Interactive feature arc — babysitter PLAN then EXECUTE with human breakpoints, full review battery + gate, do-NOT-merge PR, and a closing gap-audit."
argument-hint: "\"<the full task / instructions prompt>\""
---

# /forge:build — the interactive two-step orchestration arc

You are running the **FORGE arc** (interactive / guided mode) on the task in the arguments
below. `build` wraps our standard two phases — `/babysitter:plan` then `/babysitter:call` —
applies the arc in BOTH, **pauses at human breakpoints**, and finishes by telling the user what
(if anything) was left out. For the hands-off variant that runs start-to-finish to a PR with no
pauses, see `/forge:ship`. For usage help, see `/forge:help`.

**THE TASK / INSTRUCTIONS PROMPT:**

> $ARGUMENTS

If the arguments are empty, ask the user for the task prompt and stop.

**Preflight (do this first).** Confirm the **babysitter** skill is available (it powers both
phases). If `babysitter:babysit` is not installed, tell the user to install it and stop:
`claude plugin marketplace add a5c-ai/babysitter` then
`claude plugin install --scope user babysitter@a5c.ai` (restart, then re-run `/forge:build`).
Then run the agent-name check from this plugin's `scripts/` and show its output verbatim:
`node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-agents-check.mjs`. It prints one ⚠️ line per user or project
agent that has the same name as a bundled Forge agent (Forge calls `forge:<name>`, so that agent
is not used by Forge), or `forge: no agent name clashes`. It always exits 0 and never blocks.

---

## Non-negotiables (apply throughout both phases)

- **Use the babysitter SDK/run lifecycle** for orchestration — create a process + run and
  drive `run:iterate → perform effects → task:post` in-turn to the completion proof. Do not
  hand-roll the work outside the run journal.
- **Branch from `main`** (rebased/up to date), named per the task or `feat/…`/`fix/…`;
  never `git push --all` — push only the named branch. Commit per logical step.
- **Never merge the PR.** Open it marked "do NOT merge … without review". Eli merges.
- **Migration comment standard:** after opening the PR, post either the ⚠️ **Supabase
  Migration Required** comment (each filename + one-line description + "safe to run"
  confirmation) or **"No Supabase action needed for this branch."**
- **A skip is not a pass.** Run every gate for real where creds exist; otherwise record it
  in `SKIPPED.md` with the exact command, why it's blocked, and how to unblock — last resort,
  not an exit ramp. Put genuinely-open / owner-action items under a **`## Open items`** heading
  as `- [ ]` checkboxes (flip to `- [x]` when resolved) so the closing run-summary can parse
  and flag them (newly-added ones get a 🆕).
- **Windows/PowerShell host:** prefer PowerShell for system ops; never write inline compound
  shell chains (`&`, `;`, `$(...)`) — put multi-step shell work in a `scripts/` file.
- **Never fabricate a breakpoint approval.** In interactive mode, always ask the user and
  pass through their actual selection.
- **Token-conscious fan-out.** The review battery and gates are the token-heavy stretch, and
  forge multiplies any waste across every agent — so close it at the source, not with an
  after-the-fact compressor: (1) scope every reviewer to the **changed-file set**, never "audit
  the repo"; (2) summarise gate output to **pass / failing-excerpt only**, never dump green
  logs; (3) fan out **domain** specialists only when their trigger files changed — but ALWAYS
  run `code` / `security` / `typescript` reviewers (trouble can come from anywhere); (4) have
  each reviewer return **compact structured findings** (severity · file:line · one-line), not
  prose. Encode these as the process's own tasks, not as afterthoughts.
- **Evidence-backed PR: the agent declares where proof is, the script computes status.**
  Requirements are frozen at plan approval (`.a5c/forge/requirements.json`); agents only ever
  record *where* each proof lives (`.a5c/forge/evidence.json`), and `forge-evidence.mjs`
  re-runs every proof and computes ✅ / ❌ / ⚠️ / ⏭. Never type a status yourself, never edit a
  test or `requirements.json` to change a result.
- This command is user-global: if the repo lacks a given gate (Supabase checks, RALPH,
  tsconfig.ci), degrade gracefully — run what exists, note what doesn't.

---

## PHASE A — PLAN (plan-only; do NOT create the run yet)

Invoke the **babysitter:babysit** skill (Skill tool) in plan-only mode for this task, and:

1. **Phase 0 — REUSE-AUDIT (mandatory, before authoring anything).** Extract the keyword
   nouns/verbs from the prompt and scan for pre-existing infrastructure to reuse or extend:
   migrations, API routes, env vars, SDK deps, and imports (honor `.a5c/reuse-audit.json`
   if present). Render a **"Reuse-audit findings (REVIEW BEFORE PROCEEDING)"** block, and
   explicitly flag any place where the prompt's stated ground truth is wrong (e.g. "these
   files are already on main"). If the audit changes the plan, say so.
2. **Pick the process shape and classify the task:** flat phase-list when the first phase is
   "implement X" and the work is well-defined; a HYPOTHESES tree when the first phase is
   "investigate" (unknown bug class, competing causal models). State
   `taskKind: feature | fix | refactor | docs | chore` with a one-line reason. If `taskKind` is
   `feature`, also list the **new user-facing surfaces** it adds (route, page, table, agent,
   command, setting), or `none`.
3. **Author the process** (`.a5c/processes/<name>.js` + `.process.md` + `.mermaid.md` +
   `.inputs.json`) using the repo's process idioms. Encode the verified ground truth as
   constants. Use **drift-resistant prompts**: read spec/artifact bytes at run time via a
   shell `cat` and interpolate verbatim — never paraphrase a spec into a prompt literal.
   Order any test-authoring phase BEFORE its implementation phase so tests are frozen inputs.
   Use `kind: 'shell'` for deterministic gates (tsc/lint/tests/grep) and `kind: 'agent'`/
   `'skill'` for reasoning/review; never `kind: 'node'`.
4. **Bake the arc into the process:** read-before-write; TDD-first where a spec exists; a
   **`forge-scope.sh` precompute** task (changed-file set + `TOUCHES_*` flags) feeding
   a **token-conscious parallel pre-commit review battery** (diff-scoped reviewers, compact
   structured findings, always-on `code`/`security`/`typescript` + flag-gated domain
   specialists); a human design-gate breakpoint after the core design; the full gate **run
   through `gate-summary.sh`** (pass / failing-excerpt only); a final sign-off
   breakpoint; commit/push/PR-never-merge + migration comment. Forge's helpers run from this
   plugin, with the repo as the working directory:
   `node "${CLAUDE_PLUGIN_ROOT}"/scripts/<helper>.mjs` or `bash "${CLAUDE_PLUGIN_ROOT}"/scripts/<helper>.sh`
   — `forge-scope.sh` + `gate-summary.sh` for the process's own tasks, `forge-codex-review.mjs` (its two schema files sit next to it) for the optional
   cross-model lens, `forge-evidence.mjs` for the frozen requirements and the PR's Evidence
   section, `forge-prove.mjs`, `forge-qa.mjs`, and `forge-summary.mjs` for the closing
   run-summary (Phase D). They are never put in the repo, and a copy the repo already holds is
   never run: the process tasks name the plugin's path. The fast gate fails if the branch adds one.
5. **Cross-model plan challenge (optional, fail-open).** Unless `FORGE_CODEX=off`, write the plan
   to a temp file and run `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-codex-review.mjs --mode plan --plan-file <file>`. It
   picks the backend itself (Codex CLI if installed and logged in, else the OpenAI API if
   `OPENAI_API_KEY` is set), always exits 0 and prints one JSON envelope. With `status: "ok"`,
   show a **"Cross-model objections (<backend>)"** block next to the reuse-audit block, one line
   per objection with its severity, and fold any you accept into the plan. Otherwise show one
   line: `Cross-model plan challenge skipped: <reason>`. Never let it block or auto-approve.
5b. **Product challenge (optional, never blocks).** Run it only when `taskKind` is `feature`,
   at least one new surface is listed, and `FORGE_PRODUCT_CHALLENGE` is not `off`. Spawn a
   **fresh subagent that did not write the plan**, and give it only the task prompt and the plan.
   It answers three questions: *is this the right problem*, *is there a simpler version with the
   same user value*, *what is the riskiest assumption*. It returns **at most 5 points**, each with
   the claim, why it matters to the user, and what would change in the plan. Show a
   **"Product challenge"** block next to the cross-model block, then, **before step 6**, ask the
   user to accept or reject each point (**AskUserQuestion**, one option per point). Accepted points
   become plan additions and go into the `--plan-file` list, so they are frozen in step 6; rejected
   points stay in the block marked rejected. When it does not run, show one line:
   `Product challenge skipped: <reason>` (`taskKind is <kind>`, `no new user-facing surface`, or
   `FORGE_PRODUCT_CHALLENGE=off`). It never blocks and never auto-approves.
6. **Freeze the requirements (before the approval pause).** The agent that does the work must
   not pick what it is graded against. Write the task prompt verbatim to a temp file and the
   PLAN's own additions (if any) as a list to another, then run:
   ```
   node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-evidence.mjs freeze --base <base> --prompt-file <task file> [--plan-file <plan additions>]
   ```
   Source priority is built in: the repo's acceptance spec when one applies
   (`acceptance/*.acceptance.json`, or `.a5c/forge.json` → `acceptanceGlob`; pass
   `--spec-name <name>` for the spec the task names) with its ids and text verbatim; otherwise
   the prompt's Definition of Done / requirements list, verbatim (the same list Phase C re-reads;
   `--section <regex>` names a differently titled heading). Plan additions are frozen with
   `origin: "plan"` and appear in the PR as *agent-added*. Print the frozen list it outputs in
   the approval block, and record any ADR / decision ids the plan relies on as a `decisions`
   array in `requirements.json`. After approval, commit `requirements.json` as the first commit on
   the branch. Changing it later needs a **new human breakpoint** and `--force`; the report flags
   any edit after that first commit as drift at the top of the Evidence section.
7. **Present** the plan at a high level with the reuse-audit and cross-model blocks, the
   Product challenge block (or its skip line) with each point's accepted/rejected answer, the
   `taskKind` classification, which the user can override at approval, and the frozen
   requirements. If an override changes whether step 5b applies (for example `feature` ↔ `fix`),
   rerun 5b and re-freeze with `--force` before approving. Then use **AskUserQuestion**
   for any genuine decisions (design choices, scope, the daily-cap/threshold-style constants).
   **Then PAUSE and ask the user to approve the plan before executing.** Do not create the run.

---

## PHASE B — EXECUTE (only after the user approves the plan)

Create the run (`run:create … --harness claude-code`) and drive the loop in-turn to the
completion proof, applying the arc at every phase:

- **Read before write; trace the runtime call path** for brownfield changes and scope edits
  to files actually on the live path (grep the whole `src/`, not just entry dirs).
- **TDD-first** where a spec exists: author tests from the contract (not the impl), confirm
  RED, then implement to GREEN. Commit the tests before the implementation, so the evidence
  script can label them `frozen before impl`.
- **Declare evidence locations, never statuses.** Every test-authoring task appends, for each
  requirement it covers, where the proof is to `.a5c/forge/evidence.json`:
  `{ "R1": { "type": "test", "file": "…", "name": "…", "mocked": false } }`, or `e2e` (plus an
  `artifact` http(s) URL or committed file), `command` (`run` as an argv array, `expectExit`,
  `expectStdout`), `manual` or `skip` (each with a `reason`; a skip must also be in
  `SKIPPED.md`). If you mutation-verified a test, add an `@mutation-verified` comment block naming
  it in the test file.
- **Mandatory parallel pre-commit review battery** the moment implementation is complete.
  First compute the scope **once** by running the forge helper
  `bash "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-scope.sh <base>` (it runs from this plugin, never
  from the repo). It emits the changed-file set plus five diff
  flags, `TOUCHES_DB` / `TOUCHES_API` / `TOUCHES_AUTH` / `TOUCHES_PERF` / `TOUCHES_UI`, and two
  repo signals, `HAS_RTL` / `HAS_I18N`. The signals describe the repo, not the diff
  (`.a5c/forge.json` → `ui.rtl` / `ui.i18n` overrides their detection). Pass the file set to
  every reviewer as explicit scope — reviewers read the diff and those files, never "audit the
  repo" — and use the flags to gate the conditional lenses. Launch simultaneously, each
  returning **compact structured findings** (severity · file:line · one-line summary, capped —
  not prose). Launch every bundled reviewer by its plugin-namespaced name `forge:<name>` (the
  Agent tool's `subagent_type`, e.g. `forge:code-reviewer`), so a same-named user agent never
  stands in for it:
  - **Always, every run** (trouble can come from anywhere — do NOT gate these on the flags):
    `code-reviewer`, `security-reviewer`, `typescript-reviewer`, `silent-failure-hunter`,
    `refactor-cleaner`.
  - **Conditional, gated on the `forge-scope.sh` flags** (skip when the flag is 0, to avoid
    burning tokens on an irrelevant lens): `performance-optimizer` when `TOUCHES_PERF=1`; and
    `database-reviewer` + the RLS / API-security audit checklists when `TOUCHES_DB=1`,
    `TOUCHES_API=1`, or `TOUCHES_AUTH=1`; and `ui-reviewer` when `TOUCHES_UI=1` and the diff is
    non-trivial — pass `HAS_RTL` and `HAS_I18N` into its prompt, since it raises RTL findings
    only when `HAS_RTL=1` and i18n findings only when `HAS_I18N=1`; and the cross-model lens
    `codex-reviewer` when the diff is non-trivial and `FORGE_CODEX` is not `off`. It is optional and fail-open: a non-ok status
    means empty findings plus its reason, never a blocked run and never a pass. Its findings are
    adversarially verified by Claude skeptics like everyone else's; it gets no bypass. Run it
    once per review, not once per finder round.
  Resolve **every CRITICAL / HIGH / MEDIUM** (fix it, or justify in a code comment) before
  committing. **Adversarially verify** findings and refute false positives with evidence
  (cite file:line) rather than "fixing" non-bugs. If a `forge:<name>` agent type isn't
  installed, fall back to `general-purpose` with the same review lens — never skip the review.
<!-- forge-prove:start -->
- **Proven findings (0.9.0): Review → Prove → Verify → Resolve.** Run `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-prove.mjs config --reset`
  (from this plugin, like every Forge helper). It
  reads `.a5c/forge.json` → `prove`. With `prove.enabled` set to false the 0.8.0 order is unchanged
  (verify every finding with skeptics, then resolve): ignore this block. Otherwise, before the
  skeptics vote:
  1. **Which findings.** CRITICAL / HIGH / MEDIUM findings from `code-reviewer`, `security-reviewer`,
     `typescript-reviewer`, `silent-failure-hunter`, `database-reviewer` and `ui-reviewer`
     (functional only) are proved: the top `prove.max` (default 8) by severity, the rest listed as
     `not proved (over cap)` and voted. Performance, cleanup, design and cross-model findings keep
     the skeptic vote and are labelled voted, never proven. Number every finding `F1`, `F2`, ….
  2. **Prove.** A verifier (a fresh subagent, not the reviewer) writes ONE test, in one new file
     named for the id, in the repo's own framework that fails on this branch because of the
     finding; its failing assertion's message (not the test name) contains `FORGE-PROOF:<id>`. For
     code that is new on the branch (a file, function or method) it adds a sanity case that passes now. It writes `{id, finding, test: {file, name}, cmd, sanityCmd, score, scoreReason}`
     to `.a5c/forge/prove/<id>.input.json` with the file-write tool, then runs
     `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-prove.mjs run --input .a5c/forge/prove/<id>.input.json --base <base>`. The
     script runs the test twice on the head (both must be assertion failures on the marker, not
     import or setup errors), then the control: the test at the base commit must pass, or, for new
     code, the sanity case must pass. It records `proven`, `not reproduced` or `invalid test`, runs
     the test without secret-named environment variables, and parks a test that will not be fixed
     under `.a5c/forge/prove/<id>.parked/`. Anything not proven goes to the vote.
  3. **Worth fixing.** The verifier scores each proven finding 1–5 with a reason; below
     `prove.minScore` (default 3) it is `set aside (proven, low value)` and listed, not fixed.
  4. **Verify** the rest with skeptics exactly as above; a proven finding is not voted on.
  5. **Resolve.** For each proven finding, fix the cause (never edit the proof test), commit, and
     run `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-prove.mjs check-fix --id <id>`: the unchanged proof test must pass.
     Then a **fix-breaker** subagent asks: does it fix the class, what did it break nearby, does the
     test still test the bug? It may add one failing test. Allow one repair round, then
     `proven, fix failed` is an open item. Passing proof tests stay in the PR as regression tests
     (keep one per bug). Finally write every finding's path and votes to a JSON file with the
     file-write tool and run `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-prove.mjs record --input <file>`; the Evidence
     section then shows a row per proven finding and the run summary its `Findings:` line.
<!-- forge-prove:end -->
- **Human breakpoints** (never auto-approve; SendUserFile any composites/artifacts to review):
  a **design gate** after the core design/migration, and a **final sign-off** before commit/PR.
- **Full gate — fix failures (including pre-existing) before proceeding, never weaken a test:**
  unit → build → lint → typecheck (`tsc --noEmit -p tsconfig.ci.json` if present) → E2E →
  Supabase checks (`check:schema-drift` / `check:rls-predicates` / `check:anon-write-grants`
  if present) → RALPH spec-lock suite (runs inside the unit run). Register any new Playwright
  spec in `playwright.config.ts` or it silently never runs. Root-cause pre-existing failures
  (verify with `git log <base>..<head>` before blaming your change); a `page.route()` mock
  never intercepts a server component's direct DB read — control the DB row instead. Run each
  gate through the forge helper `bash "${CLAUDE_PLUGIN_ROOT}"/scripts/gate-summary.sh "<label>" "<command>"`
  (from this plugin) which emits only `PASS` or
  the exit code + grep'd failing lines, so kilobytes of green log never enter context — full
  output surfaces only for a gate that actually fails. The fast gate also runs
  `bash "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-scope.sh --check-helpers <base>`, which fails when
  the branch adds Forge's own helper scripts to the repo: delete them, never commit them.
- **Migrations:** additive / `IF NOT EXISTS` / no downtime; verify RLS deny-by-default,
  least-privilege grants, and atomicity; apply to prod only when the user directs it or repo
  convention requires; then `gen:types`, remove any temporary `.rpc` cast, and run the
  env-gated live-boundary tests (local `supabase start`, never the prod project for
  write-bearing specs).
- **Evidence task (`kind: 'shell'`)** after the full gate and before the final sign-off:
  `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-evidence.mjs --base <base> --branch <working branch>`. It re-runs every
  declared proof (named tests through the repo's own runner, commands with no shell), computes
  the status, labels proof strength, checks CI on the PR head and writes
  `.a5c/forge/evidence.md`, `.a5c/forge/pr-body.md` and `.a5c/forge/evidence.result.json`. It
  always exits 0 — it reports, it doesn't block. Show its table at the final sign-off breakpoint.
<!-- forge-qa:start -->
- **Preview QA (opt-in).** Run `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-qa.mjs config`; only `"enabled": true` turns
  it on. When QA is disabled, ignore this block: the 0.7.0 order is unchanged. When it is
  enabled, this order replaces the sign-off-before-push order above (no preview exists before the
  push). `forge-qa.mjs` runs from this plugin like every Forge helper; nothing is added to the repo.
  1. Push the named branch and open the **draft PR** right after the evidence task.
  2. `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-qa.mjs resolve --sha <full HEAD sha>`. It writes the local
     `.a5c/forge/qa.resolve.json`, which is never committed. On a skip, run
     `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-qa.mjs open-items`, commit `SKIPPED.md` and `.a5c/forge/qa.result.json`,
     push, and go to step 6. A skip is ⚠️ with its reason, never a pass.
  3. `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-qa.mjs routes --base <base> --out .a5c/forge/qa.routes.json`, then
     `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-qa.mjs run --url <url> --routes-file .a5c/forge/qa.routes.json --sha <resolve's sha>`
     (run requires `--sha`; both refuse a path outside `--cwd`). `.a5c/forge/qa.routes.json` is
     local and never committed, like `qa.resolve.json`.
  4. Verify QA findings with skeptics like reviewer findings: the top 8 by severity, LOW included,
     at least one vote each. Findings beyond the top 8 count as failing, unverified, and still go
     to Resolve. A majority "not real" with evidence (file:line | URL | screenshot) is recorded
     with `forge-qa.mjs refute` only from the Verify step: write `{id, reason, evidence, votes}`
     to a JSON file under `.a5c/` with the file-write tool, then run `--phase verify --input <file>`
     (reason and evidence never go on a command line; refute deletes the file). Resolve the real
     ones (route, viewport and screenshot cited; never edit tests), commit and push. QA then gets
     at most one re-run (resolve → run → Verify), and there is no second Resolve.
  5. Commit only the QA artifacts (`docs/pr/<slug>/qa/*.png`, `.a5c/forge/qa.result.json`), push,
     then `node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-qa.mjs verify-head --tested <testedSha>`. If it is not ok and the
     re-run is unused, re-run once and check again.
  6. Re-run the evidence script after the QA push and update the PR body from `pr-body.md`.
  7. At the final sign-off breakpoint show the evidence table and `forge-qa.mjs table` together.
  8. After the sign-off, run `gh pr ready` only with a green gate, verify-head ok and no failing
     QA row; otherwise leave the draft PR with a comment giving the reason. A QA skip does not
     block ready on its own, but a re-run that skips after a failing pass or a not-ok
     verify-head never clears that failure: the PR stays draft.
<!-- forge-qa:end -->
- **Commit per step, push the named branch only, open the do-NOT-merge PR.** Build the body from
  `.a5c/forge/pr-body.md`: the repo's own `.github/PULL_REQUEST_TEMPLATE.md` with the Evidence
  section inserted (every repo section kept, an existing Evidence/Test section filled), plus a
  substantive body (inventory/rationale tables, decisions, gate results) + the migration
  comment. After the push, re-run the evidence script so the **CI on PR head** line reflects the
  pushed commit, and update the PR body from the fresh `pr-body.md`.
- If the run dead-ends or an effect keeps failing for a bad reason, **repair the process
  file / journal** and continue — don't replay a broken iteration.

---

## PHASE C — CLOSING GAP-AUDIT ("anything left out?")

Before declaring done, re-read the original task prompt's **Definition of Done / requirements
list** and go through it item by item, **driven by `.a5c/forge/evidence.result.json`**. Report
back to the user, honestly labeling each:

- ✅ **Done & verified** — only if that requirement's evidence row is ✅ (the script's status, not
  yours); cite the proof and PR #.
- ⚠️ **Consciously omitted** — with the justification (e.g. "RALPH plugin wrapper not run as a
  separate step; the RALPH spec-lock suite ran inside `npm test` and a static change touches no
  AI-router surface").
- ⛔ **Genuinely open** — anything blocked (in `SKIPPED.md`), owner-action (billing toggles), or
  any ❌ / ⚠️ evidence row, with the row's note. Copy these ⚠️ / ⛔ items verbatim into
  `.a5c/forge/gaps.md` and re-run the evidence script, so the PR's "Not covered by this PR"
  matches this audit.
- **Cross-model lens** — ✅ ran via `cli`/`api` (raw → confirmed findings, plan objections and
  how each was handled), or ⚠️ skipped (reason). Never ✅ for a skipped or disabled lens.
- 🧹 **Housekeeping** — branch state, untracked run/process artifacts, running dev servers,
  local stacks — and offer to clean them up.

Keep this to the point — the compact table below (Phase D) is the closer, not a prose essay.
Only claim completion for work that actually passed its gate; if something failed or was
skipped, say so plainly.

---

## PHASE D — RUN SUMMARY (always; the closing block for every run)

Run the shipped meter and print its output **verbatim** as the final block — do NOT re-tally
tokens by hand or rewrite it as prose:

```
node "${CLAUDE_PLUGIN_ROOT}"/scripts/forge-summary.mjs --base <baseBranch>
```

(It runs from this plugin, like every Forge helper. Pass the same `--base` used for the diff.) It reads
the authoritative on-disk meter — the Claude Code session transcript, which records per-turn
`usage` for the orchestration loop and every subagent's `subagent_tokens` — and prints:

- a **per-phase / per-step token table** (Recon / Design / Tests / Implementation / Review
  battery / Resolve / …), each step = one agent, plus an **Orchestration (main-loop)** row and
  a measured **TOTAL** (output tokens are the headline; no estimation);
- a **rule-based verdict** — 🟢 defensible / 🟡 heavy-justify / 🔴 runaway — computed from
  agent-count ÷ changed-files (and the budget for ship), so it flags the 5M-on-a-one-line
  pattern automatically rather than by vibe;
- the **`## Open items`** from `SKIPPED.md`, with a 🆕 on any added this run;
- one **`Evidence: n✅ n❌ n⚠️ n⏭`** line, copied from `.a5c/forge/evidence.result.json`.

Print the block, then end with the PR link + one-line status. This section is mandatory and
runs even if an earlier phase was skipped or failed.
