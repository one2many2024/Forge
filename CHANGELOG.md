# Changelog

## 0.10.0

The value benchmark harness and the per-run Value block (finding #12). No benchmark results are
published in this release: `docs/BENCHMARK.md` says the protocol v1 material is superseded and that
protocol v2 is pre-registered, with no figures, and the Value block prints its no-data line.

- **Protocol v2 (pre-registered, `bench/PROTOCOL.md`).** The question is the quality of the result.
  Primary metric: proven defects remaining per task, from a blinded grader of another model family
  (OpenAI `gpt-6.3-astra`, pinned) whose every claimed defect must come with a test that fails on the
  result and passes on the reference solution, run in a container with no network; unproven claims
  are recorded and never scored. Secondary: hidden PR tests, frozen edge-case tests (authored before
  any run, hashed in the protocol), security findings introduced (pinned ESLint +
  eslint-plugin-security, base vs result), regressions, mutation score of the tests each arm added,
  unrelated files and diff size, cost and time. The owner's verdicts on blinded pairs are a separate
  metric, never pooled.
- **Runs finish or do not count.** Sessions keep running until `/forge:ship`'s background Workflow
  ends (`CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`); completion is read from Forge's own Workflow state,
  never from an exit code; unfinished runs are recorded and never scored. No per-run cost cap; a
  total ceiling is a runaway guard only.
- **Keys.** Only from `FORGE_BENCH_ANTHROPIC_API_KEY` (arms) and `FORGE_BENCH_OPENAI_API_KEY`
  (grader); the runner and grader refuse to start without them, and a test fails if bench code reads
  a local secrets file or a plain `ANTHROPIC_API_KEY` / `OPENAI_API_KEY`.
- **Blinding.** The grader and the human check see a normalised diff: no run state, tool copies,
  docs, lockfiles, commit metadata or tool names; tested on real diffs of both arms.
- **Containers.** Every run in its own container; the arms' network reaches only the npm registry and
  the Anthropic API, the grader's only the OpenAI API; grading, edge tests, static analysis, mutation
  and proofs run disconnected from every network. Egress is probed before anything is spent.
- **Tools.** `bench/run.mjs`, `bench/grade.mjs`, `bench/analyze.mjs` (publishes to `docs/` only with
  `--publish`, never for calibration, partial or ungraded results), `bench/human.mjs`,
  `bench/validate-edge.mjs`; the protocol v1 analyser is kept at `bench/v1/analyze.mjs`.
- **Superseded.** Protocol v1 (`bench/PROTOCOL-v1-superseded.md`), its 2026-12-17 amendment, the
  pilot and the preliminary run: no Forge run finished its process, and that run read its key from the
  wrong place (`bench/SUPERSEDED.md`). Their files are unchanged and not re-analysed.
- **Corpus.** `bench/tasks/`: real merged PRs from permissively licensed TypeScript/JavaScript
  repositories pinned by SHA (attribution in `bench/tasks/SOURCES.md`), statements in our own words,
  hidden tests read from the pinned clone only at grading time; plus six authored tasks on a small
  Next.js + Supabase fixture app (`bench/fixtures/`).
- **Bench mode.** `FORGE_BENCH=1` (environment only; `.a5c/forge.json` cannot set it) makes
  `/forge:ship` commit locally and stop: no push, no PR, no Preview QA, no CI wait.
- **Value block.** The run summary ends with *Measured in this run* and, separately, *Expected
  compared to not using Forge* (benchmark numbers for the run's size bucket, labelled). With no
  published benchmark, or fewer than five tasks in the bucket, it adds exactly one line,
  `Value: No benchmark data for this task size yet`, and the rest of the summary is unchanged.
- **Fixed: Forge no longer adds its own scripts to your repo or your PR.** Until now the prompts
  told both arcs to copy `scripts/forge-*.mjs`, `forge-scope.sh`, `gate-summary.sh` and the codex
  schemas into the target repo "on first use", so they landed in the PR (the 2026-12-18
  calibration diff carried ~2,040 lines of them, and the gate's lint failed on them). Every helper
  now runs from the plugin's own directory with the repo as the working directory:
  `"${CLAUDE_PLUGIN_ROOT}"/scripts/…` in commands and agents (Claude Code substitutes it there), and
  `args.pluginRoot`, passed by `/forge:ship`, in the Workflow (a value with a quote, `$`, a backtick
  or a newline is refused). Preview QA included: CI never runs `forge-qa*.mjs` (the agent does, and
  Playwright is resolved from the repo either way), so there is no exception. Copies an earlier
  Forge committed are left alone and never run; the plugin's copy wins. New safety net:
  `forge-scope.sh --check-helpers <base>` runs in the fast gate of both arcs and fails when the
  branch adds `scripts/forge-*` or `scripts/gate-summary.sh` to a repo that is not Forge itself.

## 0.9.1

Positioning and directory readiness, the parts that need no benchmark numbers (owner decision P5).
No code change.

- **How Forge differs.** A table right after the README tagline compares Forge with six official
  Anthropic plugins (code-review, pr-review-toolkit, feature-dev, claude-security,
  security-guidance, ralph-loop) on plan gate, TDD, review battery, proven findings, full gate,
  evidence, do-not-merge PR, Preview QA, gap audit and run summary. Every cell is backed by
  `docs/COMPARISON.md`, which cites `path@sha` in anthropics/claude-plugins-official at
  2495147df4e7bba2ecf3365c8ddd2a5e0e3bf7c5 (Apache-2.0); nothing from memory, nothing copied.
- **babysitter up front.** The README's first screen has the prerequisite block with its two
  install commands; `plugin.json` and the marketplace entry say the babysitter plugin is required;
  `/forge:help` checks for it before printing the guide.
- **`docs/DIRECTORY-SUBMISSION.md`.** The manifest and layout checked against the official
  example-plugin, the license (MIT), the slug search (`forge` is free in the official marketplace
  file; Atlassian's `forge-skills` is a near collision), and the form text. Forge is not submitted
  from here: the owner submits at claude.ai/directory/manage.
- **Not yet:** the README sentence with benchmark numbers and the directory listing wait for a
  full paired run, which the owner decided on 2026-12-18 not to fund, so both are deferred
  indefinitely; the How Forge differs table carries no numbers.

## 0.9.0

- **New: proven findings.** Review → Prove → Verify → Resolve, in build and ship. A finding is a
  claim until a test proves it. CRITICAL / HIGH / MEDIUM findings from the code, security,
  typescript, silent-failure, database and ui reviewers get one test, written by a verifier in the
  repo's own framework, whose failing assertion carries `FORGE-PROOF:<id>`. The new
  `scripts/forge-prove.mjs` (no new dependency, like every Forge script) runs it twice on the head
  (both must be assertion failures, not import or setup errors), then a control: the test passes at
  the base commit, or for code new on the branch a sanity case passes on the head. It records
  proven, not reproduced or invalid test; the agent never types the status. Proof tests run with
  `shell: false`, a timeout and without secret-named environment variables; the base run uses a
  throwaway worktree (not an OS sandbox: the head runs can read the repo's files).
- **Which findings.** The top `prove.max` (default 8) by severity, and in ship only within the
  agent headroom; the rest are `not proved (over cap)` and voted. Performance, cleanup, design and
  cross-model findings keep the skeptic vote, labelled voted, never proven.
- **Worth fixing, fix, fix-breaker.** A 1–5 score with a reason; below `prove.minScore` (default
  3) a proven finding is `set aside (proven, low value)`. The rest are fixed at the cause, one at a
  time; `forge-prove.mjs check-fix` re-runs the unchanged proof test (an edited one is never
  "fixed"). A fresh fix-breaker asks whether the fix covers the class, what it broke nearby and
  whether the test still tests the bug, and may add one failing test. One repair round, then
  `proven, fix failed` is an open item. Passing proof tests stay as regression tests.
- **Outputs.** Evidence proof type `finding`: ✅ proven and fixed, ❌ proven and not fixed, ⚠️ voted
  or not reproduced, computed by the script from its own run records (any agent-set status, in
  `evidence.json` or the ledger index, is ignored). A "Proven findings" table in the Evidence
  section, one row per proven finding (file:line, test name, fix commit, score). The run summary's
  new line: `Findings: N raised · P proven · F fixed · S set aside · V voted (R refuted)`.
- **Config and parity.** `.a5c/forge.json` → `prove.enabled` (default true), `prove.max`,
  `prove.minScore`, read by ship through a `prove:config` agent (only when a round has a finding
  that could be proved), plus `args.prove` (`/forge:ship --no-prove`). With `prove.enabled` false,
  ship's phases and every prompt equal 0.8.0's (tests compare them with 0d28224); build's Prove
  step sits in one marked block in `commands/build.md`.
- **Review battery fixes (before release).** Each run starts with `forge-prove.mjs config --reset`;
  a record counts only for this branch and when it names its finding's file:line; without a
  ledger index the Findings line says "not recorded". A base run that cannot be set up is
  "control unavailable", never a silent switch to the sanity case; new code in an existing file
  can use the sanity control. A `SyntaxError` / `ImportError` carrying the marker is the proof. The
  proof test must be a new file and its command must name it; a test that will not be fixed is
  parked under `.a5c/forge/prove/<id>.parked/` as `<file>.parked` (only a regular, untracked,
  not-ignored file outside `.git`, `node_modules` and the ledger dir is ever run or moved). An
  uncommitted fix is not counted. The ledger index records its branch, commit and time. The gap audit
  carries the Findings line the script computed; a throwing fix-stage agent counts as a failed fix,
  never an aborted run; a failed prove:config is reported as "⚠️ Prove skipped". CI fetches the full
  history, so the git-show parity tests run there instead of skipping.
- **forge-auto.js stays under 800 lines.** Its comments were rewrapped and adjacent prompt
  literals joined first (two refactor commits, no prompt change), so the existing 800-line cap is
  unchanged.
- **Credit.** The method is adapted, in our own words, from anthropics/claude-quickstarts
  `pr-review-crew/GUIDE.md` (MIT, e8af19b80b483eb805b54e1559a3498a32006535): "Prove each bug",
  "The skeptic", "Fix the code", "Review the fix", "Repair a failed fix". No prompt or code was copied.

## 0.8.0

- **New: Preview QA, opt-in.** Off unless `.a5c/forge.json` → `qa.enabled` is `true`. After the
  branch is pushed, Forge opens the PR's Vercel preview in a real browser and records, per route ×
  viewport, console errors, uncaught page errors, failed requests (≥ 400 or a network failure,
  minus `qa.ignoreRequests`), horizontal overflow on `html`/`body`, and on `dir="rtl"` pages
  direction contradictions (LOW, with a selector). Playwright comes from the target repo, library
  API only: Forge adds no dependency, never loads the repo's `playwright.config` and never runs
  its test runner. Routes are `qa.routes` plus routes derived from changed `app/**/page.*` files;
  dynamic segments are listed as open items, and changed UI files that map to no visited route
  are listed as not covered by preview QA. With QA off, build and ship keep the 0.7.0 phase order;
  ship's only new agent is `qa:config`, which forwards `node scripts/forge-qa.mjs config`, and a
  null, failed or unparseable answer is logged and means off.
- **Draft, then ready.** With QA on, ship opens the PR as a draft (for a green and a red gate),
  then runs resolve → run → skeptic Verify → Resolve → at most one QA re-run after fixes → commit
  the QA artifacts → `verify-head` → evidence re-run → `gh pr ready`. Build pushes and opens the
  draft PR right after the evidence task, shows the evidence table and the `forge-qa.mjs table`
  QA table together at the final sign-off, and marks the PR ready after it. Ready needs a green
  gate, a last QA pass that ran with no failing finding, and `verify-head` ok; otherwise the PR
  stays draft with a comment giving the reason. A QA skip does not block `gh pr ready` on its own
  (it is ⚠️ with an open item). A re-run whose QA skip comes after a failing pass, or after a
  not-ok `verify-head`, never clears that failure: the PR stays draft.
  An agent failure is not a skip: a QA agent that throws or returns nothing ends QA as
  `QA agent <label> failed` and the PR stays draft.
  Workflow-decided skips (`branch unknown`, `agent/budget ceiling`, `QA did not run`) count like
  an agent failure: they DO keep the PR draft.
- **SHA binding.** QA tests only a preview built from the PR head SHA. A successful GitHub
  deployment for exactly that SHA wins, and QA runs on that deployment's own `environment_url`
  (never `target_url` / `log_url`), even when a `previewUrl` template is also set. Only
  deployments and statuses created by `qa.deploymentCreators` (default `["vercel[bot]"]`) count.
  That creator filter is what stops another app with `deployments:write` from pointing the bypass
  secret at its own host; the `https://` (or localhost) rule only keeps it off plaintext HTTP.
  `deploymentCreators: []` removes that defence, so it is safe only with no bypass secret set.
  The `previewUrl` template is used only when GitHub
  cannot confirm a deployment and `qa.shaProbe` returns the full head SHA. `resolve` records what
  it confirmed in `.a5c/forge/qa.resolve.json` (local, never committed) and `run` refuses any
  other origin or SHA. A branch alias over 63 characters is skipped rather than guessed, because
  Vercel truncates it.
- **Origin-scoped bypass secret.** `VERCEL_AUTOMATION_BYPASS_SECRET` is read from the environment
  only (no flag, never in argv, never on disk) and removed from `process.env` once read. It is
  added in a `context.route` handler only to requests whose origin is exactly the preview origin,
  through `route.fetch` with `maxRedirects: 0`, so a redirect to another origin never carries it.
  No context-wide header option is used; tracing, video and HAR stay off. A scrubber replaces the
  secret (raw and URL-encoded) with `[redacted]` in every string the scripts print or write.
- **Refutations are recorded and visible.** QA findings go through the same skeptic Verify as
  reviewer findings (at least one vote each, LOW included). Only the Verify step refutes, with
  `forge-qa.mjs refute --phase verify` plus evidence (`file:line`, a URL or a screenshot path) and
  a majority `--votes k/n`; the arc passes reason and evidence through `refute --input <file>` so
  skeptic text never reaches a shell. A refuted row renders `✅ pass · n refuted: <reasons>`,
  never a plain pass, and the PR body gains a "Refuted QA findings" list. A refuted finding that
  comes back on the re-run with the same signature (type + origin + message + route + viewport,
  owner amendment A4) stays refuted; refuting one occurrence never clears the same error on
  another route or viewport.
  Findings from another origin are third-party, LOW, and fail a row only with
  `qa.strictThirdParty`; `qa.ignore` drops findings by origin, `/regex/` or text.
- **`verify-head`.** `forge-qa.mjs verify-head --tested <sha>` gates ready: the tested SHA must be
  an ancestor of HEAD and the diff since it may touch only the QA screenshots and the five
  generated `.a5c/forge/` files. Anything else re-runs QA (still at most once) or keeps the draft.
- **Screenshots** are committed under `docs/pr/<branch-slug>/qa/`, CSS-scale and clipped to the
  first 8000 CSS px. G4 as applied: a row with a failing finding always gets a screenshot, and
  `qa.maxScreenshots` caps the clean rows only. Screenshots can show app data; the scrubber does
  not touch images.
- **Evidence.** New proof type `{ "type": "qa", "route", "viewport" }`, graded by
  `forge-evidence.mjs` from `qa.result.json`: ✅ for a row with no failing finding and a committed
  screenshot, ❌ with findings, ⚠️ open when QA skipped, did not run on this branch or has no such
  row. `forge-summary.mjs` prints `QA: <routes>×<viewports>, <n> findings`, `QA: ⚠️ skipped —
  <reason>` or `QA: not configured`.
- **Every skip is ⚠️ with its reason, never a pass**, and (except "not configured") adds
  `- [ ] Preview QA ⚠️ skipped — <reason> (<sha7>)` to `SKIPPED.md` and the PR's "Not covered by
  this PR". The reasons `forge-qa.mjs` prints:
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
  And with no usable result for the branch, the evidence table, summary and `table` show `QA did not run (qa.result.json missing)`, `QA did not run (qa.result.json unreadable)`, `qa.result.json is from branch <branch>`, `QA is enabled but did not run on this branch`, `QA ran but recorded no rows` or `no reason recorded`. An evidence row for a skipped result reads `QA skipped — <reason>`; QA off is `not configured`, which
  adds no open item.
  The workflow decides these itself:
  - `qa:resolve returned no url`, `qa:resolve returned a url without a 40-hex sha`, `qa:resolve returned an unusable url or source`, `qa:run reported status <status>` (skips, like the script's)
  - `branch unknown`, `agent/budget ceiling` (printed `Preview QA skipped: agent/budget ceiling`) and `QA did not run`: workflow-decided, they count like an agent failure and keep the PR draft
  - `QA re-run skipped after <n> failing finding(s): <reason>` (or `after verify-head not ok (<why>)`) and `the Preview QA skip was not recorded by qa:open-items (<reason>)` keep the PR draft
  - `QA agent <label> failed` / `Preview QA failed (<error>)`: an agent failure, not a skip
- **New scripts:** `forge-qa.mjs` (the CLI: `config`, `resolve`, `routes`, `run`, `refute`,
  `verify-head`, `open-items`, `table`) and its modules `forge-qa-config.mjs`,
  `forge-qa-resolve.mjs`, `forge-qa-routes.mjs`, `forge-qa-run.mjs`, `forge-qa-collect.mjs`,
  `forge-qa-findings.mjs`, `forge-qa-head.mjs` and `forge-qa-evidence.mjs`. All dependency-free.
- **Docs:** README `## Preview QA` (the config block, the bypass secret, SHA binding and the
  branch-alias warning, draft-then-ready, every skip reason, refutations, `verify-head`, the
  Vercel Ignored Build Step tip, committed screenshots); `/forge:help` gains a short Preview QA
  section. The Ignored Build Step tip skips previews only and diffs against the last deployed
  commit, never `HEAD^` alone, so production always builds (a rebase or fast-forward merge can
  end in an artifact-only commit):
  `[ "$VERCEL_ENV" != production ] && git diff --quiet "${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}" HEAD -- . ':(exclude)docs/pr/**' ':(exclude).a5c/**'`.
  Vercel: exit `0` skips the build, `1` builds. It runs in the Root Directory, so as written it is
  for a repo-root Root Directory; a monorepo uses `':(top)'` and `':(top,exclude)…'` pathspecs.
- **`forge-guard.mjs --mark-unattended` outside a git repo exits 1** (owner amendment A3; it
  exited 0 in 0.7.0 with only a stderr line). `commands/ship.md` stops on the non-zero exit.
- **CI (owner amendment A1).** New `.github/workflows/ci.yml`, read-only (`contents: read`), no
  secrets: the `test` job runs `npm test` on pull requests and on pushes to main; the `browser-qa`
  job (pinned to `ubuntu-24.04`: Playwright 1.58.2 has no Chromium for the Ubuntu 26.04 that
  `ubuntu-latest` now is) installs exactly `playwright@1.58.2` + Chromium in CI only (`npm i --no-save`, so
  package.json keeps zero dependencies, X5) and runs both Playwright integration files, failing
  unless the TAP summary shows `# skipped 0`, `# todo 0` and a non-zero `# pass`. Every
  `actions/checkout` step sets `persist-credentials: false`. It first runs on this PR's push.
- **Tests:** `node --test` runs 915 tests (605 in 0.7.0): 908 pass, 7 skipped, 0 fail on
  Windows and on Linux (WSL Ubuntu, Node 22). The 7 skips are the two Playwright integration
  files, which CI's `browser-qa` job runs (7/7 pass live locally with Playwright 1.58.2). New:
  `forge-qa-resolve`, `forge-qa-run`, `forge-qa-table`, `forge-qa-integration`,
  `forge-qa-integration-lna`, `forge-evidence-qa`, `forge-summary-qa`, `forge-auto-qa`,
  `build-qa`, `version-docs-qa`, `ci-workflow` (A1), and the review follow-ups
  `forge-qa-resolve-review`, `forge-qa-run-review`, `forge-evidence-qa-review`,
  `forge-auto-qa-review` and `version-docs-qa-review` (which extracts every skip-reason literal
  from the scripts and the workflow and fails when the README, help or this entry misses one).
- **Open items:**
  - Agent-driven interactive flows (clicking through forms, signing in) are out of scope for
    0.8.0: QA loads each route and records what the page does on its own.
  - Closed at sign-off (owner amendment A2): the frozen `tests/forge-qa-integration.test.mjs`
    failed with a real Playwright under Chromium Local Network Access (a fulfilled preview
    document is in the public address space, so the third-party requests to the second loopback
    origin were blocked in the browser; production previews are not affected). It now launches
    with the same test-only Local Network Access-off arg as
    `tests/forge-qa-integration-lna.test.mjs`, and both pass live with Playwright 1.58.2 (7/7).
    The LNA file is kept for its extra checks (off-origin redirect is a first-party HIGH finding;
    the 404 is recorded once).
  - Both integration files skip locally (Playwright is not a dependency); the CI job
    `browser-qa` runs them. Open until its first run is green.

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
