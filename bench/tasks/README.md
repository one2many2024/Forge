# Benchmark task corpus

One directory per task: `bench/tasks/<id>/task.json` and `bench/tasks/<id>/statement.md`.
The protocol is `bench/PROTOCOL.md`; the schema check is `checkTask()` in `bench/lib/task.mjs`.

## Rules

- **Real tasks** come from merged pull requests of permissively licensed TypeScript/JavaScript
  repositories, pinned by SHA. The source repository is cloned (never checked out into this repo)
  under `C:/tmp/gap-sources/<owner>__<name>`.
- `statement.md` is **our own words**, written from the issue and the PR description, never from
  the diff: what behaviour is wanted, from the user's point of view. It may name public API the
  issue names. It never names the hidden test files and never describes the implementation.
- **Hidden tests are not stored here** for real tasks: `task.json` lists their paths and the SHA-256
  of their content at `mergeSha`; the runner reads them from the pinned clone at grading time.
  Fixture hidden tests live in `bench/hidden/<id>/` and are frozen by the same hash.
- Every task is validated with `node bench/validate.mjs --task <id>` before any run; the outcome is
  written into `task.json` as `validation`. A task with `validation.ok !== true` is not run.

## task.json

```jsonc
{
  "id": "express-6312",              // <repo short name>-<pr>, or fx-<slug> for fixture tasks
  "kind": "real",                    // real | fixture
  "type": "bugfix",                  // feature | bugfix | refactor | security
  "filesChanged": 2,                 // non-test files the reference change touched
  "size": "S",                       // S 1-2, M 3-5, L 6+ (must match filesChanged)
  "postCutoff": false,               // merged after the model's training cutoff (bench/prices.json)
  "source": {
    "repo": "owner/name", "license": "MIT", "url": "https://github.com/owner/name",
    "pr": 6312, "issue": 6300,       // issue may be null
    "parentSha": "<40 hex>", "mergeSha": "<40 hex>", "mergedAt": "YYYY-MM-DD"
  },
  "install": "npm install --ignore-scripts --no-audit --no-fund --before=YYYY-MM-DD",
  "testCmd": "npx mocha {file}",     // runs ONE test file; {file} is replaced
  "checks": [{ "name": "lint", "cmd": "npm run lint" }],   // build | lint | typecheck, if the repo has them
  "hiddenTests": [{ "path": "test/res.location.js", "sha256": "<64 hex>" }],
  "preTests": ["test/res.redirect.js"],                    // pre-existing test files that must keep passing
  "validation": { "ok": true, "date": "YYYY-MM-DD", "...": "written by validate.mjs" }
}
```

Fixture tasks use `"source": { "fixture": "nextjs-supabase", "solution": "solutions/<id>.patch" }`
(paths relative to `bench/fixtures/`).

## Attribution

Each source repository, its license and the pinned SHAs are listed in `bench/tasks/SOURCES.md`.
