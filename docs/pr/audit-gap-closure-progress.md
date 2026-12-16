# Audit gap closure, Part II (Forge): progress ledger

Plan: [audit-gap-closure-plan.md](audit-gap-closure-plan.md) · Spec: [`.a5c/processes/audit-gap-closure.spec.md`](../../.a5c/processes/audit-gap-closure.spec.md) · Owner decisions: [`.a5c/processes/audit-gap-closure.decisions.md`](../../.a5c/processes/audit-gap-closure.decisions.md) · Frozen requirements: [`.a5c/forge/requirements.json`](../../.a5c/forge/requirements.json)

**Resume:** read this ledger, the plan and `git log --oneline origin/main..HEAD` only, then continue at the first row that is not `done` or `stopped`. Nothing outside the repository is a source of truth.

| WS | Title | Version | Status | Commits | Tests | Open items |
|---|---|---|---|---|---|---|
| II1 | Proven findings | 0.9.0 | done | b8d5e55 (RED), 5895957, 66a0cd7, ef2c712, 409bc83, 6e5bb41, d26560c, 99832a0 (disclosed test changes), 3b2b72e, 74e965e (refactor, no prompt change), a4f30c3, f5d9499, ec66896 (feat), caebdc0 (docs), b9febf9, a67af75 (RED for review findings), aa21fd2, d4b89a1, f1139ac, 2688a3c, b6d2acb (fix), 02986c8 (test), 9059578 (ci), fa2de08, d5d7fe1 (docs), cdd4166 (mutation records), this ledger commit | `npm test` 1007: 1000 pass, 7 skipped (the two Playwright files, run by CI browser-qa), 0 fail; baseline 915. New: forge-prove 50, forge-auto-prove 23, forge-evidence-prove 10, build-prove 8, ci-workflow +1. 32 mutations recorded in `@mutation-verified` blocks, all caught (one control stays green) | See [II1 open items](#ii1-open-items) |
| II3a | Comparison, babysitter prerequisite, directory checklist (P5) | 0.9.1 | done | 9ab7c72 (RED), e881886 (disclosed version pin), 56a1d11, 2e5b192 (docs), 317046b (mutation records), this finishing commit (checklist, CHANGELOG 0.9.1, versions, ledger) | `npm test` 1015: 1008 pass, 7 skipped (the two Playwright files, run by CI browser-qa), 0 fail. New: directory-readiness 8; 6 mutations recorded, all caught | See [II3a open items](#ii3a-open-items) |
| II2 | Value benchmark + per-run Value block (budget breakpoint) | 0.10.0 | todo | | | |
| II3b | README benchmark sentence (after published results) | 0.10.1 | todo | | | |
| Final | `npm test`, SKIPPED.md for absent suites, PR description | | todo | | | |

## Ground truth: differences from the spec (rule 4, code wins)

Checked 2026-12-13 against `origin/main` 0d28224.

- The reviewer Verify is `workflows/forge-auto.js:395-415` (LOW never voted, a tie counts as real); `:624` is the Preview QA skeptic loop.
- `forge-auto.js` cannot read `.a5c/forge.json`; `prove.*` needs a config agent like `qa:config`, plus args.
- `tests/version-docs.test.mjs` pins the current version (0.8.0) and must move with each release.
- babysitter is first mentioned at `README.md:8` and already in `plugin.json` and `commands/help.md`; II3 step 3 narrows to a first-screen install block and a help check.
- There is no `docs/` and no `bench/` directory yet.

## II1 open items

Finished 2026-12-16. Review battery: code, security, silent-failure and JS lenses on the WS diff, then
three re-review rounds on the fixes (the last found no CRITICAL/HIGH). Every CRITICAL/HIGH was fixed
(none CRITICAL); the cross-model lens was not run on this diff.

- **R75, isolation from the host: partly met.** Proof tests run with `shell: false`, a timeout and
  without secret-named environment variables, and the base run uses a throwaway worktree. They are not
  OS-sandboxed: the head runs can read files in the repo and the user's home (`~/.npmrc`,
  `~/.git-credentials`). An allowlist env and a throwaway `HOME` were suggested (advisory) and not done.
  Owner decision needed if R75 means a real sandbox.
- **R75, "control must pass at the base commit": interpreted.** The control is the test passing at the
  base commit when the finding's file exists there; for code new on the branch (a file, function or
  method) it is a sanity case passing on the head, as in the method source. A base run that fails on
  the marker is a failing control; one that cannot be set up is "control unavailable".
- **Ledger trust boundary.** The ledger (`.a5c/forge/findings.json`, `.a5c/forge/prove/`) lives in the
  working tree. The checks (recomputed status, test hash, command must name the test, a fresh re-run,
  branch, commit stamp) catch drift, stale data and a changed test, not a deliberate forgery of a
  record. Documented in the README.
- **Parity, by design:** with `prove.enabled` false every prompt equals 0.8.0; a *failed* prove:config
  adds one "⚠️ Prove skipped" line to the gap audit (a skip is reported).
- **Cap:** `prove.max` defaults to 8, but at baseline depth (no `+budget`, 60 agents) the agent
  headroom can allow fewer proofs; the rest are "not proved (over cap)" and voted.
- **Set aside grades ❌** (proven and not fixed), as R10 reads; the test is parked so the gate stays green.
- **Two refactor commits** rewrapped comments and joined prompt literals in `forge-auto.js` so the
  existing 800-line cap test is unchanged (799 lines).
- **CI change from the review:** the test job now checks out with `fetch-depth: 0` so the git-show
  parity tests run in CI instead of skipping.
- **Not run live:** no `/forge:ship` or `/forge:build` run with Prove on a real repository; coverage is
  unit and integration tests with temp git repos and a mocked Workflow runtime.
- **SKIPPED.md** is still titled for 0.8.0; it is retitled at the Part II final step.
- **Git identity:** the commits on this branch are authored as the worktree's configured identity,
  which looks like a customer identity, not the repo owner's; git config was not changed.

## II3a open items

Finished 2026-12-16. Docs-only workstream (no code change), so the code/security/silent-failure/JS
lenses had nothing to review beyond the text; the comparison citations were spot-checked by hand
against the pinned clone.

- **Source:** anthropics/claude-plugins-official, cloned without a checkout to
  `C:/tmp/gap-sources/anthropics__claude-plugins-official`, pinned at
  `2495147df4e7bba2ecf3365c8ddd2a5e0e3bf7c5` (Apache-2.0 at the root), read with `git show` only; nothing
  run, nothing copied. claude-security is proprietary (internal use only) and pr-review-toolkit's
  LICENSE (Apache-2.0) and README (MIT) disagree; both are recorded, neither is reused.
- **R65 was already true** at 0d28224 in the loose sense (the description named babysitter); the test
  now requires "requires the babysitter plugin" and the manifests say so (code wins, recorded here).
- **Slug:** `forge` is free in the official marketplace file at that commit; Atlassian's `forge-skills`
  (and its old slug `atlassian-forge-skills`) is a near collision. The directory's own registry cannot
  be searched from here: the owner confirms on the form. `author.email` is a decision for the owner.
- **Not submitted:** the owner submits at claude.ai/directory/manage.
- **Waits for WS-II3b:** the README benchmark sentence and its test (every number in
  `docs/benchmark-summary.json`); the table's Value cell says "not yet".
- **/forge:help check** is an instruction to the model (static help); it was not exercised in a live
  session without babysitter.
