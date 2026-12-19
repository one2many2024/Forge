# Forge value benchmark: pre-registered protocol

Status: **pre-registered** (committed before any benchmark run). Every result file carries the
SHA-256 of this file as `protocolHash`; `bench/analyze.mjs` refuses result lines whose hash differs
from the hash of the protocol it is given. Changing this file after a run starts a new benchmark:
old results are not re-analysed under a new protocol.

This file contains no expected or target numbers. Nothing is published unless `analyze.mjs`
computed it from `runs.jsonl`, and losses are published like wins.

## 1. Question

For a coding task of a given type and size, what does running it through Forge (`/forge:ship`)
change, compared with a plain Claude Code session given the same task, in:
first-run success, success within three sessions, regressions, cost and time?

## 2. Arms

| Arm | id | How it runs |
|---|---|---|
| Baseline | `baseline` | `claude -p "<prompt>"` where `<prompt>` is the task statement followed by exactly this instruction: *"Implement this. Make sure it builds and its tests pass, then commit."* No plugin is loaded. |
| Forge | `forge` | `claude -p "/forge:ship <statement>"` with the Forge plugin (the commit under test) and its babysitter prerequisite loaded, and `FORGE_BENCH=1`. |
| Ablation (optional) | `forge-no-review` | As `forge`, with `/forge:ship --no-review <statement>`: review battery and Prove off. Run only if the owner includes it in the scope; reported in its own column, never pooled with `forge`. |

Held equal across arms:

- **Model:** Forge's top model, which is the session model (Forge's bundled agents set no model of
  their own and inherit it). Default `claude-opus-5-5`, passed as `--model` to both arms. The model
  IDs actually used are read from each run's transcript and recorded per run.
- **Effort:** `--effort high` for both arms.
- **Permission mode:** `--permission-mode bypassPermissions` for both arms (each run happens in a
  throwaway copy with no git remote; see §6).
- **Settings:** user-level settings are not loaded (`--setting-sources project,local`), so no
  installed plugin leaks into the baseline. Plugins are passed with `--plugin-dir` (Forge arms only).
- **Spend cap per session:** `--max-budget-usd` set by the runner from the remaining budget.

`FORGE_BENCH=1` makes `/forge:ship` stop after the local commit: **no push, no PR, no Preview QA,
no CI wait.** It is read only from the process environment of the session; a `bench` key in
`.a5c/forge.json` is ignored (tested).

## 3. Tasks

`bench/tasks/<id>/task.json` + `statement.md` per task; see `bench/tasks/README.md` for the schema.

- **Real tasks:** merged pull requests from at least four permissively licensed (MIT, Apache-2.0,
  BSD, ISC) TypeScript/JavaScript repositories, pinned by commit SHA. The run copy is the PR's
  **parent** commit. The statement is written in our own words from the issue or PR description,
  never from the diff. The **hidden tests** are the test files the PR added or changed, taken from
  the merge commit; they are never present in the run copy while an arm works.
- **Fixture tasks:** six authored tasks on a Next.js + Supabase fixture app (`bench/fixtures/`):
  an authenticated API route, an RLS policy, a migration, a validated form, a background job and
  a bugfix. Their hidden tests are frozen (content hash recorded) before any run.
- **Validation before any run:** every hidden test file must fail at the parent (or not run, for a
  new file) and pass at the merge commit; the pre-existing test files listed for a task must pass at
  the parent. A task that fails validation is dropped before any run and listed as dropped.
- **Type** (one per task): `feature`, `bugfix`, `refactor`, `security`. Target mix, approximately:
  features 40%, bugfixes 30%, refactors 15%, security-sensitive 15%.
- **Size bucket** by the number of non-test files the reference change touched (test files,
  lockfiles and changelogs excluded): **S** = 1–2, **M** = 3–5, **L** = 6 or more. The per-run
  Value block uses the same rule on a Forge branch's diff.
- **Merge date** is recorded per task. Tasks merged **after the training-data cutoff** of the model
  under test are flagged `postCutoff` and reported separately as well as in the totals. The cutoff
  used is recorded in each result line (`modelCutoff`).

## 4. Metrics

**Primary: first-run success.** After the first session ends, all of these hold:

1. every hidden test file passes;
2. every listed pre-existing test file passes (pre-existing test files are first restored to their
   parent version, so weakening a test does not count);
3. every check the task lists (`build`, `lint`, `typecheck`, when the repo has it) exits 0.

**Secondary:**

- **Hidden-test pass rate:** passing hidden test files / hidden test files.
- **Regressions:** listed pre-existing test files that passed at the parent and fail after the run.
- **Success within 3 sessions:** if the first session did not succeed, up to two follow-up sessions
  in the same copy, each given only visible signals: the output of the repo's own test, build, lint
  and typecheck commands (never the hidden tests, never their names). Success as defined above
  after any of the three sessions.
- **Cost and wall time:** for the first session, and cumulative up to success (or up to the third
  session).
- **Cost per successful task:** total cost of all runs of an arm / number of successful runs. Zero
  successes: reported as "—", never as infinity or a number.
- **Findings proven and fixed** (Forge arms): copied from the run's findings ledger.
- **Model-graded quality:** a blinded grader (arm labels removed, order randomised), from a
  different model family where available, scores the final diff 1–5 against the statement. Always
  labelled *model-graded*; never pooled with the measured metrics.

**Cost accounting:** token usage read from the session transcripts (main loop and every subagent)
× the pinned prices in `bench/prices.json` (dated; never re-priced after a run). Same accounting
for both arms. It is an estimate of API list-price cost, not a bill.

## 5. Statistics

- `n` repeats per task × arm; default **3**.
- Arm order within a task is randomised per repeat with a seeded generator (the seed is recorded).
- Differences are **paired by task**: per task, the mean over repeats of the Forge arm minus the mean
  of the baseline arm, then averaged over tasks.
- **95% CI:** percentile bootstrap over **tasks** (resampling tasks, keeping each task's runs
  together), **10,000 resamples**, fixed seed **20261216**, Mulberry32 generator.
- Tables: overall, per size bucket, per task type, and post-cutoff vs pre-cutoff.
- A bucket or type with fewer than 5 tasks is shown but marked *too few tasks*; the per-run Value
  block shows no numbers for it.

## 6. Isolation

- Each run works in a **fresh copy** under `C:/tmp/forge-bench/<run>/` (outside every repository),
  created from a pinned clone at the parent SHA, with **no git remote**: nothing can be pushed.
- Hidden tests are written into the copy only after the arm's sessions have ended, for grading.
- The child environment is an allowlist: secrets (`*_API_KEY`, `*_TOKEN`, `GH_*`, `GITHUB_*`, cloud
  credentials) are removed. A session authenticates with its own Claude Code login (pilot) or a
  scoped benchmark API key (full run, owner-provided).
- Dependency installs run with `--ignore-scripts`. Task repositories' own test, build, lint and
  typecheck commands are run inside the copy; that is the point of the benchmark.
- **Network:** limited to the package registry and the Anthropic API where the OS allows it. On a
  Windows host without a per-process firewall rule it is **not** limited; each result line records
  `network: "unrestricted (host)"` or the container profile used. The full run is proposed inside a
  container with a scoped key (owner decision at the budget breakpoint).

## 7. Exclusions

Infrastructure failures only: the session could not start, the API was unavailable, the install
step failed, or the runner itself crashed. Such a run is **re-run once** and both attempts are
logged; a second infrastructure failure is recorded as an exclusion with its reason. A run that
started and produced a wrong or no change is a failure, never an exclusion.

## 8. Budget

`bench/run.mjs --budget-usd <cap>` stops before starting a run it cannot afford and passes the
remaining amount to each session as `--max-budget-usd`. When it stops at the cap the results are
marked `partial: true` and the summary says so. The pilot (3 tasks × 2 arms × 1 repeat) is marked
`pilot: true`; pilot numbers are never published as results.

## 9. Outputs

- `bench/results/<date>[-pilot]/runs.jsonl`: one line per run with task, arm, repeat, success,
  hidden pass rate, regressions, cost, time, model IDs, protocol hash, Forge and Claude Code
  versions, and the flags above.
- `bench/analyze.mjs` (pure) writes `summary.json`, `docs/benchmark-summary.json` and
  `docs/BENCHMARK.md`. Published numbers are generated by it and never hand-edited.

## 10. External reference (context only)

`pr-review-crew` published 52.7 vs 50 known bugs fixed, $1.03 vs $0.70 per PR, and 117 vs 88 other
real faults. Cited as context; it is not Forge's result and is never shown as one.
