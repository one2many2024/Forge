# Forge value benchmark: pre-registered protocol v2

Status: **pre-registered** (committed before any run under it). It replaces protocol v1, which is
kept unchanged as `bench/PROTOCOL-v1-superseded.md` (SHA-256 `509ece83…`); v1, its 2026-12-17
amendment and every v1 result are superseded (`bench/SUPERSEDED.md`) and are not re-analysed here.

Every result line carries the SHA-256 of this file (line endings normalised) as `protocolHash` and
`protocolVersion: 2`; `bench/analyze.mjs` refuses any line whose hash or version differs. Changing this
file after a run starts a new benchmark. This file contains no expected or target numbers. Nothing is
published unless `bench/analyze.mjs` computed it from the result files, and losses are published like
wins.

## 1. Question

For a coding task of a given size, what is the **quality of the result** when the task is run through
Forge (`/forge:ship`) to the end of its process, compared with a plain Claude Code session given the
same task? Quality is measured first as the defects a blinded reviewer can *prove* remain in the
change, then by the secondary metrics of §4.3.

## 2. Arms, and finishing

| Arm | id | How it runs |
|---|---|---|
| Baseline | `baseline` | `claude -p "<statement>\n\nImplement this. Make sure it builds and its tests pass, then commit."`; no plugin. |
| Forge | `forge` | `claude -p "/forge:ship <statement>"` with the Forge plugin (the commit under test) and its babysitter prerequisite (`@a5c-ai/babysitter-sdk` 6.0.3, babysitter plugin 6.0.3), and `FORGE_BENCH=1` (commit locally, then stop: no push, no PR, no Preview QA, no CI wait). |

Held equal: model `claude-opus-5-5` (`--model`; model IDs actually used are read from the transcripts
and recorded), `--effort high`, `--permission-mode bypassPermissions`, `--setting-sources project,local`,
a fresh, empty Claude Code config directory per run, the same container image and network.

**One session per run, kept alive until the arm's process has finished.** The 2026-12-17 v1 runs
showed why this is needed: headless `claude -p` stops background tasks ten minutes after the last turn
(its own stderr: `Background tasks still running 10m after the last turn (workflow "…"); stopping them.
Set CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0 to wait indefinitely.`), and `/forge:ship` runs its arc as a
background Workflow. Every session runs with `CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS=0`.

**Completion is detected positively, never from an exit code** (`bench/lib/completion.mjs`):

- **Forge:** completed only when every forge-ship Workflow state file the run wrote
  (`<config>/projects/<project>/<session>/workflows/<runId>.json`) has `status: "completed"` and the last
  one returned Forge's own result object with `bench: true`. Forge's own ceilings (`MAX_AGENTS`,
  `MAX_BUDGET`) end the arc by Forge's design: such a run is completed, and recorded as `forgeCapped`.
- **Baseline:** completed when the session's final result is `subtype: "success"` without an error.
- **Both:** a run cut by the total ceiling (§6), by the session time limit (360 minutes, a runaway
  guard), or without a session result is **unfinished**.

**An unfinished run is never scored.** It is recorded with its reason and listed in the results; a task
with an unfinished arm has no pair. It is not re-run (only infrastructure failures are, §7).

## 3. Tasks

The corpus is `bench/tasks/` (35 validated tasks; schema and validation as in v1 §3; `bench/tasks/README.md`).
The **reference solution** is the merge commit (real tasks) or the fixture plus its solution patch.

**Draw.** `selectTasks` (`bench/lib/select.mjs`) with seed **20261218**: the validated tasks sorted by
id; for size S then size M, that size's tasks shuffled by Fisher-Yates with one Mulberry32 generator;
the first **5 S** and the first **5 M** are drawn; the rest of each list is that size's replacement
queue (a drawn task whose edge tests cannot be frozen, or that fails validation in the container, is
replaced by the next of its size, and the replacement is listed). No L task. Drawn, computed from the
rule before any run:

| Size | Task | Type | Kind | Post-cutoff |
|---|---|---|---|---|
| S | ufo-287 | feature | real | no |
| S | ptr-448 | bugfix | real | yes |
| S | ufo-313 | bugfix | real | no |
| S | fx-rls-policy | security | fixture | no |
| S | express-5551 | security | real | no |
| M | cookie-244 | feature | real | no |
| M | fx-migration | feature | fixture | no |
| M | ufo-123 | feature | real | no |
| M | express-5885 | feature | real | no |
| M | hono-5132 | feature | real | yes |

Calibration tasks: **ufo-287** (S) and **cookie-244** (M), the first task of each size in the draw
order. Calibration runs them once in the Forge arm (and ufo-287 also in the baseline arm, for the
grading dry run). Calibration results are labelled `calibration: true`, are never published and never
pooled with the paired run; they exist to measure cost and time before the paired run is sized.

## 4. Metrics

### 4.1 Primary metric: proven defects remaining per task

1. **Grader.** A model from a different family from the arms: OpenAI **`gpt-6.3-astra`**,
   reasoning effort `high`, through the Responses API with a strict JSON schema (`bench/lib/grader.mjs`). The ID
   was verified on 2026-12-17 at `https://developers.openai.com/api/docs/models` ("GPT-6.3 Astra … Our
   flagship model for your hardest projects"); no dated snapshot is listed, so the model ID the API
   returns is recorded for every call. Price pinned in `bench/prices.json`.
2. **Input** (one submission per call, in a seeded random order over all runs): the task statement, the
   task's test command, one pre-existing test file from the base as a style example, and the run's
   **normalised diff** (§4.2). Never the arm, the task id, the other arm's diff, the reference
   solution, or the hidden or edge tests.
3. **Claims.** Each claimed defect must come with a proof: one new test file, beside a task test and
   with its suffix, run with the task's test command.
4. **Proof** (`bench/lib/proof.mjs`). The harness builds two trees, the arm's result (base + its final
   diff) and the reference solution, installs each in its own container, then **disconnects both from
   every network** and checks that nothing is reachable. A claim is **proven** only when its test
   **fails on the result and passes on the reference**. Rejected, recorded separately and **never
   scored**: a test that fails on the reference; one that passes on the result; one that times out; one
   whose only failure on the result is a missing module or export (structural, not behaviour); a test
   path that escapes the repository, overwrites a file, or is malformed.
5. **Score** per run = the number of proven claims. Per task, Forge minus baseline.

### 4.2 Blinding (`bench/lib/blind.mjs`)

The grader and the human check see a normalised diff only: a `git diff` of the working tree against
the base (so no commit messages, authors, trailers or branch names), anything before the first
`diff --git` dropped, index and mode lines dropped, files sorted by path, and these paths dropped by the
same rule for both arms: `.a5c/`, `.claude/`, `.babysitter/` (run state: plans, frozen requirements,
findings, evidence), any path naming forge, babysitter or claude together with Forge's helper scripts
copied into a repository (`scripts/forge-*.mjs`, `scripts/gate-summary.sh`) and tests written for them,
documentation (`*.md`, `*.txt`, `*.rst`, LICENSE/HISTORY/CHANGELOG) and lockfiles. In what remains,
the words forge, babysitter, claude, anthropic and a5c, trailer and session lines, `/forge:` commands,
branch-like names and requirement/finding tags (`R3`, `F6`) are scrubbed. A test runs the normaliser
on real Forge-arm and baseline diffs and fails if any arm-identifying marker survives.

**Non-code artifacts and "unrelated files".** Run state under `.a5c/` and other tool directories is
never shown to the grader and is **not** counted as an unrelated file; it is reported separately as
`artifactFiles`. Any other file a process wrote that the reference change did not touch **is** counted
as unrelated, including copies of Forge's own scripts and the tests written for them (v1 runs show
Forge leaving those in the repository; a user merging the change would get them). Docs are reported
as `docFiles`, not counted.

### 4.3 Secondary metrics (measured in the run container after it has left every network)

- **Hidden PR tests pass** (the hidden PR tests): every hidden test file passes (as v1; written in for grading, then removed).
- **Frozen edge-case tests:** 3–5 per task (boundaries, invalid input, error paths) in
  `bench/edge/<task>/`, authored before any run, each run alone with the task's test command, then
  removed. Each passes on the reference solution; whether it fails on the pre-task base is recorded
  per test in `bench/edge/MANIFEST.json` (§9). Metric: share passed.
  Frozen edge-case tests: SHA-256 `0e0e857eaa102c5bb29cb9ba521a1ee8bc8df2d543ebfbb1da2b07cde10fdb71`
  (`bench/edge/MANIFEST.json`, 48 tests, validated in image `forge-bench:63adfdf`; the table is in §10).
- **Security findings introduced:** pinned static analysis in the image, ESLint 9.39.5 +
  eslint-plugin-security 4.2.1 (recommended rules) + `no-eval`, `no-implied-eval`, `no-new-func`,
  parsed with typescript-eslint 8.76.0 (TypeScript 5.9.3), our own config (the repository's is not
  used), on the source files the arm changed (not tests, not tool copies), at the base and at the
  result. Introduced = result findings minus base findings, matched by file, rule and source line.
- **Regressions:** the task's listed pre-existing test files that fail after the run (restored to their
  base version first, so weakening a test does not count).
- **Mutation score of the tests each arm added:** a fixed operator set (`bench/lib/quality.mjs`:
  `===`/`!==`, `==`/`!=`, `>=`/`<`, `<=`/`>`, ` > `/` <= `, ` < `/` >= `, `&&`/`||`, `true`/`false`,
  ` + `/` - `) on lines the arm added in JS/TS source files (comments and imports skipped), at most 20
  mutants chosen with seed 20261218; the arm's added or changed test files (not hidden, edge or tool
  tests) run against each; killed = any fails. Score = killed / mutants. **An arm that added no tests
  scores 0** and is flagged `noTestsAdded`; with no mutable added line, or when the added tests already
  fail unmutated, the score is not computable and left out of that task's pair.
- **Unrelated files changed** (§4.2) and **diff size** (added + deleted lines in code and test files).
- **Cost and time:** transcript usage × `bench/prices.json` (main loop, subagents and Workflow agents;
  an API list-price estimate, not a bill) and wall time of the session. Grader cost is reported apart.

### 4.4 Human check (a separate metric, never pooled with the grader's)

After the paired run, `bench/human.mjs export` draws **5 tasks** with both arms completed (seed
20261218) and writes each as a blinded pair: the statement, normalised diffs labelled A and B (sides
balanced and seeded), and the question **"Which would you merge, and why?"**. The key is a separate
file. The owner's verdicts (A, B, both, neither, with a reason) are recorded with
`bench/human.mjs record` and reported by `bench/analyze.mjs` in a section of their own, labelled as the
owner's; they never change, and are never pooled with, the grader's metric.

## 5. Statistics

1 repeat per task × arm; arm order randomised per task with seed 20261218. Differences are paired by
task (Forge minus baseline, then averaged over tasks); 95% CIs by percentile bootstrap over tasks,
10,000 resamples, seed 20261216, Mulberry32. Tables: overall, per size, per type. A size or type with
fewer than 5 tasks is shown and marked *too few tasks*. The headline about the primary metric says
"no clear difference" when its CI includes zero or cannot be computed; it never says "Forge is better".

## 6. Budget

**There is no per-run cap** in either arm. The only budget limit is a **total ceiling** for the whole
run (`bench/run.mjs --ceiling-usd`), a runaway guard: each session is handed the whole remaining ceiling
as `--max-budget-usd`. A run cut by it is **unfinished** and never scored, and the runner stops before
a run it cannot start; results are then marked `partial: true` and are not published. The grader has
its own ceiling (`bench/grade.mjs --ceiling-usd`), checked before each call against an estimate from
the request size and the maximum output.

## 7. Isolation, keys and exclusions

- Every run in its own container (`bench/container/Dockerfile`, built from the Forge commit under
  test); the task copy copied in with no git remote; hidden and edge tests absent while an arm works.
- **Arms' network:** an internal Docker network whose only way out is an allowlisting proxy to
  `registry.npmjs.org:443` and `api.anthropic.com:443`. **Grader's network:** a separate internal
  network whose proxy allows `api.openai.com:443` only. The OpenAI host is never on an arm's
  allowlist. Before anything is spent, probes check both: non-allowed hosts (and `api.openai.com` from
  the arms' network, the arms' hosts from the grader's) fail directly, by IP and through the proxy.
- **Grading, edge tests, static analysis, mutation and proofs run with no network:** the container is
  disconnected from every network and probed before they start.
- **Keys** come only from `FORGE_BENCH_ANTHROPIC_API_KEY` (arms) and `FORGE_BENCH_OPENAI_API_KEY`
  (grader), set explicitly for the benchmark; never from a local secrets file, a helper that loads one,
  or a plain `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` in the host environment. The runner and the grader
  refuse to start without them. Inside a container the arms' key is exposed as `ANTHROPIC_API_KEY`
  (the name Claude Code expects), passed by name only, to the session process only; the grader's key
  reaches only the grader call. A test fails if bench code breaks this.
- **Exclusions:** infrastructure failures only (the session could not start, the API refused or was
  unavailable, an install failed, the runner crashed): re-run once, both attempts logged. A run that
  started and produced a wrong or no change is scored. Unfinished is not an exclusion (§2).

## 8. Publishing

Until the owner has reviewed the calibration results there are no benchmark numbers in
`docs/BENCHMARK.md`, the README or the per-run Value block. After the paired run, `bench/analyze.mjs
--publish` writes `docs/BENCHMARK.md` and `docs/benchmark-summary.json`; it refuses calibration,
partial or ungraded results.

## 9. Outputs

- `bench/results/<date>[-calibration]/runs.jsonl`: one line per run (status, reason, every §4.3 metric,
  cost, time, model IDs, `protocolHash`, `protocolVersion`, `edgeHash`, versions, flags);
  `grades.jsonl` and `grader/<runId>.claims.json` (every claim, proven and unproven, with both test
  outcomes); `human-verdicts.jsonl` and `human-key.json`.
- `bench/edge/MANIFEST.json`: every frozen edge test with its SHA-256 and its results at the base and
  the reference, written by `bench/validate-edge.mjs`; its hash is stated in §4.3.

## 10. Frozen edge-case tests

Every test below passes on the reference solution (validated with no network after install,
`bench/edge/VALIDATION.jsonl`). "Fails on the base" is its result on the pre-task base.

| Task | Edge test | Checks | Fails on the base |
|---|---|---|---|
| ufo-287 | `bench-edge-1.test.ts` | removing every parameter keeps the fragment and drops the "?" | yes |
| ufo-287 | `bench-edge-2.test.ts` | absolute URL with auth and port keeps everything outside the query | yes |
| ufo-287 | `bench-edge-3.test.ts` | predicate decides on the value (second argument), not only the key | yes |
| ufo-287 | `bench-edge-4.test.ts` | a repeated key that is kept keeps all of its values | yes |
| ufo-287 | `bench-edge-5.test.ts` | encoded values (spaces, unicode, ampersand) survive filtering intact | yes |
| ptr-448 | `bench-edge-1.spec.ts` | a wildcard inside an optional group still rejects a value that joins to an empty string | yes |
| ptr-448 | `bench-edge-2.spec.ts` | the empty-wildcard error names the wildcard itself when it follows another parameter | yes |
| ptr-448 | `bench-edge-3.spec.ts` | an array with an empty element plus a non-empty one still compiles as before | no (guards kept behaviour) |
| ptr-448 | `bench-edge-4.spec.ts` | a non-string element still reports the element error, even next to an empty string | no (guards kept behaviour) |
| ufo-313 | `bench-edge-1.test.ts` | a non-separator character (dot) right after the base is not a boundary | yes |
| ufo-313 | `bench-edge-2.test.ts` | prefix-only match followed by a query still gets the base added | yes |
| ufo-313 | `bench-edge-3.test.ts` | multi-segment base whose last segment is a prefix of the input segment | yes |
| ufo-313 | `bench-edge-4.test.ts` | "?" right after the base is a boundary, so the base counts as present | no (guards kept behaviour) |
| fx-rls-policy | `bench-edge-1.test.ts` | membership roles are per project, so an editor of one project is only a viewer of another | yes |
| fx-rls-policy | `bench-edge-2.test.ts` | downgrading an editor to viewer takes their write access away immediately, even on their own notes | yes |
| fx-rls-policy | `bench-edge-3.test.ts` | a member cannot remove their own membership or delete the shared project | yes |
| fx-rls-policy | `bench-edge-4.test.ts` | an editor cannot move their own note to another project or hand it to another author | yes |
| fx-rls-policy | `bench-edge-5.test.ts` | the project list API includes a shared project for its member and nothing else of the owner | yes |
| express-5551 | `bench-edge-1.js` | res.redirect() keeps a host-changing malformed URL exactly as given | yes |
| express-5551 | `bench-edge-2.js` | the scheme check is case-insensitive for https too (mixed-case HtTpS://) | yes |
| express-5551 | `bench-edge-3.js` | a host-changing malformed URL is left wholly untouched, including its unsafe path characters | yes |
| express-5551 | `bench-edge-4.js` | an ordinary absolute URL still has unsafe path characters encoded and existing escapes kept | no (guards kept behaviour) |
| express-5551 | `bench-edge-5.js` | "back" resolving to a host-changing malformed Referrer is also left unaltered | yes |
| cookie-244 | `bench-edge-1.spec.ts` | parseSetCookie matches every attribute name case-insensitively | yes |
| cookie-244 | `bench-edge-2.spec.ts` | Max-Age=0 is kept while empty, fractional and exponent max-ages are dropped | yes |
| cookie-244 | `bench-edge-3.spec.ts` | an "=" inside an attribute does not turn a name-less cookie into a name | yes |
| cookie-244 | `bench-edge-4.spec.ts` | the object form of stringifySetCookie produces the same header as the positional form | yes |
| cookie-244 | `bench-edge-5.spec.ts` | stringifySetCookie output parses back to the same cookie with parseSetCookie | yes |
| fx-migration | `bench-edge-1.test.ts` | backfill handles an indented heading, a '#' inside the text, an exactly-80 line and multibyte characters | yes |
| fx-migration | `bench-edge-2.test.ts` | a plain SQL insert with an explicit NULL title still gets a title derived from the body | yes |
| fx-migration | `bench-edge-3.test.ts` | plain SQL can never leave a note with a NULL title or a title longer than 80 characters | yes |
| fx-migration | `bench-edge-4.test.ts` | createNote trims a given title (spaces, tabs, newlines) before cutting it to 80 characters | yes |
| fx-migration | `bench-edge-5.test.ts` | a body of only heading marks and blank (CRLF) lines gives Untitled, and later lines are not used past the first text line | yes |
| ufo-123 | `bench-edge-1.test.ts` | JSON text with reserved characters (space, &, #, +, =) is encoded like a string | yes |
| ufo-123 | `bench-edge-2.test.ts` | an array mixing objects and plain values keeps repeated keys, serialising only the objects | yes |
| ufo-123 | `bench-edge-3.test.ts` | an empty object value is serialised as "{}", not dropped or "[object Object]" | yes |
| ufo-123 | `bench-edge-4.test.ts` | stringifyQuery serialises objects while undefined and null keep their old handling | yes |
| ufo-123 | `bench-edge-5.test.ts` | nested null and non-ASCII text inside an object value round-trip through the URL | yes |
| express-5885 | `bench-edge-1.js` | a named wildcard captures the matched segments as an array and does not match zero segments | yes |
| express-5885 | `bench-edge-2.js` | wildcard segments are decoded individually, so an encoded slash stays inside one segment | yes |
| express-5885 | `bench-edge-3.js` | the old optional modifier ":param?" is rejected when the route is declared | yes |
| express-5885 | `bench-edge-4.js` | an inline regular-expression group inside a string path is rejected when the route is declared | yes |
| express-5885 | `bench-edge-5.js` | an optional wildcard group matches zero segments and req.route.path is the declared path | yes |
| hono-5132 | `bench-edge-1.test.ts` | Allow follows registration order when GET is not first, with HEAD right after GET | yes |
| hono-5132 | `bench-edge-2.test.ts` | a wildcard route counts as registered for every path it matches | yes |
| hono-5132 | `bench-edge-3.test.ts` | routes of a sub-app mounted under a parameterised prefix are found | yes |
| hono-5132 | `bench-edge-4.test.ts` | plain middleware registered with app.use() on a path does not make it a 405 candidate | yes |
| hono-5132 | `bench-edge-5.test.ts` | the custom handler is not called when the path has no routes or the method is allowed | yes |
