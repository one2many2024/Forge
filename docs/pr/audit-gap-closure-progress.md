# Audit gap closure, Part II (Forge): progress ledger

Plan: [audit-gap-closure-plan.md](audit-gap-closure-plan.md) · Spec: [`.a5c/processes/audit-gap-closure.spec.md`](../../.a5c/processes/audit-gap-closure.spec.md) · Owner decisions: [`.a5c/processes/audit-gap-closure.decisions.md`](../../.a5c/processes/audit-gap-closure.decisions.md) · Frozen requirements: [`.a5c/forge/requirements.json`](../../.a5c/forge/requirements.json)

**Resume:** read this ledger, the plan and `git log --oneline origin/main..HEAD` only, then continue at the first row that is not `done` or `stopped`. Nothing outside the repository is a source of truth.

| WS | Title | Version | Status | Commits | Tests | Open items |
|---|---|---|---|---|---|---|
| II1 | Proven findings | 0.9.0 | todo | | | |
| II3a | Comparison, babysitter prerequisite, directory checklist (P5) | 0.9.1 | todo | | | |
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
