> **SUPERSEDED (2026-12-17).** Protocol v1 material, not a measure of Forge; see `bench/SUPERSEDED.md`.
> Nothing below is re-analysed under protocol v2 (`bench/PROTOCOL.md`).

# Pilot, 2026-12-16: not published results

**PILOT.** Its only purpose is to check that the harness works end to end and to size the full
run. These numbers are not benchmark results and do not go into the README, `docs/BENCHMARK.md`
or `docs/benchmark-summary.json` (`analyze.mjs` refuses to publish pilot results).

- Protocol `bench/PROTOCOL.md`, SHA-256 `509ece8359cfb0eba1168192bfe51dca96265d6a6df67dc3d03ba4725c6956af`
- Forge 0.10.0 at `61ae750`, Claude Code 2.1.339, model `claude-opus-5-5`, effort `high`,
  permission mode `bypassPermissions`, `--setting-sources project,local`
- Auth: the local Claude Code login (no API key in the child environment). Cost is transcript
  usage × `bench/prices.json`, so it is the list-price equivalent, not what the login was billed.
- Scope: 3 tasks × 2 arms × 1 repeat, **first session only** (`--max-sessions 1`), whole-pilot
  cap `--budget-usd 15`, per-run cap `--run-cap-usd 4`. Spent: $13.69 (pinned prices).
- Isolation: every run in `C:/tmp/forge-bench/<run>/repo`, a fresh clone with **no git remote**
  (the runner refuses to start a session if a remote exists); no push, PR or CI wait happened.
  Network was **not** limited (Windows host, no per-process firewall rule).

## Runs (from `runs.jsonl`)

| Task | Type, size | Arm | First-run success | Hidden pass | Regressions | Cost (pinned) | Claude-reported | Time | Stopped by the $4 cap |
|---|---|---|---|---|---|---|---|---|---|
| cookie-286 | bugfix, S | forge | yes | 1/1 | 0 | $4.08 | $4.66 | 394 s | **yes** |
| cookie-286 | bugfix, S | baseline | yes | 1/1 | 0 | $0.38 | $0.38 | 39 s | no |
| ufo-287 | feature, S | baseline | yes | 1/1 | 0 | $0.51 | $0.51 | 67 s | no |
| ufo-287 | feature, S | forge | yes | 1/1 | 0 | $4.02 | $4.02 | 520 s | **yes** (see note) |
| express-5551 | security, S | forge | yes | all | 0 | $4.14 | $4.15 | 408 s | **yes** (see note) |
| express-5551 | security, S | baseline | yes | all | 0 | $0.56 | $0.56 | 87 s | no |

**Note: a runner defect found by the pilot, fixed after it.** Under `claude -p`, `/forge:ship`'s
main loop returns ("the Workflow is running in the background") while the Workflow's agents keep
going; the per-session `--max-budget-usd` then stopped them, but the result still said
`subtype: success`. The runner flagged a cut only from the subtype, so `runs.jsonl` marks only
cookie-286 as `cutByBudget`. All three Forge runs reached the $4 cap: their reported cost is at or
above it, ufo-287 left the unattended marker (the main loop never cleared it), and express-5551
stopped after Evidence, before the gap audit. `runs.jsonl` is left as the runner wrote it;
`sessionOutcome()` (in `bench/lib/runner.mjs`, tested) now also counts a session whose reported
cost reached its cap as cut.

**What the pilot shows:** the harness, isolation, grading and cost accounting work for both arms.
The Forge arm's full-arc cost per task is **not known**: every Forge run was stopped by the cap, so
$4.02–4.14 is a lower bound. Whether `claude -p` waits for the background Workflow when it is not
capped was not observed.

## Full-run estimate (for the owner's budget decision)

Method: per-run cost from this pilot × the number of planned runs. Baseline per run: the pilot
mean, $0.49 (three S tasks). Forge per run: unknown above the observed floor of $4.08, so three
scenarios are shown. Corpus: 36 tasks (24 S, 9 M, 3 L); the pilot had only S tasks, so M and L
tasks will cost more in both arms. Follow-up sessions (success within 3 sessions) add up to 2× the
first-session cost for each failed first run; every pilot run succeeded first time, so the table
adds nothing for them, which is an assumption, not a measurement.

| Scope | Runs | Baseline | Forge at $4.08 (floor) | Forge at $8 (assumption) | Forge at $12 (assumption) |
|---|---|---|---|---|---|
| 36 tasks × 2 arms × 3 repeats (protocol default) | 216 | ≈ $53 | ≈ $441 | ≈ $864 | ≈ $1,296 |
| 36 tasks × 2 arms × 1 repeat | 72 | ≈ $18 | ≈ $147 | ≈ $288 | ≈ $432 |
| Optional ablation `forge-no-review`, 3 repeats | +108 | — | same order as Forge, lower | | |

Wall time, serial: baseline about 1 min per run; Forge at least 7–9 min per run (capped), so a
3-repeat Forge arm is at least about 13–16 hours.

Before the full run, a calibration of 2 uncapped Forge runs (one S, one M task, with a high cap
such as $30) would replace the scenario columns with a measured per-task Forge cost and show
whether `claude -p` waits for the Workflow.

## Decisions needed from the owner (budget breakpoint)

1. Scope (tasks, repeats, ablation yes/no) and the hard `--budget-usd` cap; the full run uses the
   owner's API key, which also changes cost from list-price-equivalent to actually billed.
2. Rule 7 / R76: the full run executes the task repositories' own install, test and build commands.
   The pilot ran them on the host (env allowlist, `--ignore-scripts`, no remote, network not
   limited). The plan proposes a container with a scoped API key; approve that or the host.
3. The `--no-review` flag for the ablation arm is defined in the protocol but not implemented in
   `/forge:ship` yet (only `--no-prove` exists).
4. Training cutoff for `claude-opus-5-5` is pinned as 2026-06 (the model's own statement; 12 tasks
   are post-cutoff). Confirm against Anthropic's documentation before publishing.
