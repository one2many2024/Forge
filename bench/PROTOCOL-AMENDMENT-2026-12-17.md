# Protocol amendment, 2026-12-17: a small preliminary run

Status: **committed before any run under it.** It amends `bench/PROTOCOL.md` (SHA-256
`509ece8359cfb0eba1168192bfe51dca96265d6a6df67dc3d03ba4725c6956af`, unchanged) for one run only,
following the owner's decision of 2026-12-17 (`.a5c/processes/audit-gap-closure.decisions.md`, last
section). Where this file and the protocol differ, this file wins for this run; everything it does
not mention is as the protocol says.

Every result line of the run carries the protocol's hash as `protocolHash` and the SHA-256 of this
file (line endings normalised, as for the protocol) as `amendmentHash`. `bench/analyze.mjs
--amendment <this file>` refuses a line whose `amendmentHash` differs, and refuses lines that carry
one when it is not given the amendment.

This file contains no expected or target numbers.

## 1. Scope and budget

- One run, **1 repeat**, two arms, about ten tasks. Hard cap for the whole run: **$60**
  (`bench/run.mjs --budget-usd 60`). The pilot's spend is not counted.
- **Per-run cap: $4** (`--run-cap-usd 4`) for both arms, covering all sessions of one run. Without
  it, a few uncapped Forge runs could use the whole budget before the last tasks start, and the run
  would end partial. With it, a Forge run that reaches $4 is stopped there and graded on what it
  left; such runs are counted and shown (`stoppedByBudget`) and the cap is part of the result: it
  measures Forge at $4 a task, not Forge's full arc. The pilot showed every Forge run on a small
  task reaching $4.
- Budget accounting: for the cap, each session counts the larger of its transcript cost at the
  pinned prices and the cost Claude Code reports, so the money actually spent on the API key stays
  under the cap. Published cost is still transcript usage × `bench/prices.json` (protocol §4).
- If the cap stops the run early, every line is marked `partial: true`, and partial results are not
  published (protocol §8).

## 2. Tasks

- **Corpus:** 35 tasks. `hono-5693` is removed (its statement named the module layout that its
  hidden tests import).
- **Selection rule** (`bench/lib/select.mjs`, `selectTasks`): the validated tasks sorted by id;
  for size **S** then size **M**, that size's tasks are shuffled by Fisher-Yates with one Mulberry32
  generator seeded **20261217**; the first **5 S** and the first **5 M** are drawn. No L task (the
  owner asked for small and medium; five tasks per bucket is the minimum for the Value block to
  show a bucket). The rest of each shuffled list is that size's replacement queue.
- **Drawn (computed from the rule above before any run):**

  | Size | Task | Type | Kind | Post-cutoff |
  |---|---|---|---|---|
  | S | express-6073 | feature | real | no |
  | S | fx-auth-route | security | fixture | no |
  | S | cookie-284 | refactor | real | yes |
  | S | ufo-170 | security | real | no |
  | S | fx-bugfix | bugfix | fixture | no |
  | M | ptr-324 | security | real | no |
  | M | express-6196 | refactor | real | no |
  | M | fx-migration | feature | fixture | no |
  | M | ufo-123 | feature | real | no |
  | M | express-5885 | feature | real | no |

- **Validation inside the container** before any paid run: the protocol §3 checks (pre-existing
  tests pass at the parent, hidden tests fail at the parent and pass at the reference, checks pass
  at the reference), run in the same container image as the arms. A drawn task that fails is
  replaced by the next task in its own size's queue, and the replacement is listed in the results.

## 3. Arms, model, order

- Arms: `baseline` and `forge` only. The optional `forge-no-review` ablation is **dropped** (the
  flag does not exist in `/forge:ship`); the runner refuses any other arm.
- Model `claude-opus-5-5` in both arms (Forge's top model), effort `high`, permission mode
  `bypassPermissions`, up to 3 sessions per run as in the protocol.
- Arm order: randomised per task with `planRuns`, seed **20261217**.
- Training cutoff for `claude-opus-5-5` stays **2026-06** (`bench/prices.json`).
- Model-graded quality and findings proven/fixed are not collected in this run; their rows show "—".

## 4. Isolation: containers (replaces protocol §6 for this run)

- Every run happens inside its own Docker container (`bench/container/Dockerfile`, image built from
  the Forge commit under test): the arm's `claude` session and every command it or the grader runs.
  Nothing from a task repository is executed on the host.
- The task copy is prepared on the host from the pinned clone at the parent SHA (or the fixture),
  with **no git remote**, and copied into the container (`docker cp`); hidden tests are absent
  while an arm works and are written in only for grading, then removed again.
- **Network:** the container is on an internal Docker network with no route out. Its only way out
  is an allowlisting proxy (`bench/container/egress-proxy.mjs`) that tunnels to
  `registry.npmjs.org:443` and `api.anthropic.com:443` and refuses everything else. Before any paid
  run the runner checks, from a container on that network, that a non-allowed host fails both
  directly and through the proxy and that the registry is reachable; if not, it stops.
- **Credentials:** the only credential is an Anthropic API key, passed by name from the runner's
  environment into the `claude` session's process only (never into install, test or grading
  commands, never written to disk). No GitHub token, no other secret, no host mount other than the
  run's output directory.
- **Configuration:** a fresh, empty Claude Code config directory per run, so no user-level settings,
  rules, agents or plugins reach either arm. The Forge arm gets the Forge plugin (the commit under
  test) and its babysitter prerequisite (`@a5c-ai/babysitter-sdk` 6.0.3 and the babysitter plugin
  6.0.3) via `--plugin-dir`; the baseline gets no plugin.
- Each result line records the container profile in `network`.

## 5. Reporting rules (enforced in `bench/analyze.mjs` and `scripts/forge-value.mjs`)

- Results from fewer than 30 tasks or fewer than 3 repeats are labelled
  **"Preliminary: n=<tasks>, <repeats> repeat(s)"**; this run's label is
  "Preliminary: n=10, 1 repeat" if all ten tasks are paired.
- Confidence intervals are always shown; where one cannot be computed it says so.
- The headline about first-run success says **"no clear difference yet"** when its 95% CI includes
  zero or cannot be computed. Otherwise it says first-run success was higher or lower with Forge,
  with the interval. It never says "Forge is better".
- The per-run Value block may show these numbers only with "preliminary, n=<tasks>" beside them; a
  size bucket with fewer than 5 tasks still shows "No benchmark data for this task size yet".
- The README links `docs/BENCHMARK.md` with the preliminary label, the protocol, the models and the
  date, and makes no comparison statement. The README comparison sentence and the directory
  listing wait for a full run.
