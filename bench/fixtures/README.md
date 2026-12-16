# Benchmark fixtures

Fixture apps for the six authored fixture tasks of the Forge value benchmark
(`bench/PROTOCOL.md` §3). They were written for this benchmark and are not copied from any other
project. Licensed MIT, like the rest of this repository.

## `nextjs-supabase/`

A small Next.js (App Router) + Supabase-style TypeScript app: users own projects, projects hold
notes, owners can share projects (`project_members`), an email outbox, and background jobs run
through a cron route. See its own `README.md` for the layout.

It is built to be graded quickly and offline:

- Route handlers and form handlers are plain functions taking injected dependencies (`lib/deps.ts`:
  database, session lookup, clock), so tests call them without starting Next.
- Postgres is [PGlite](https://pglite.dev) (Postgres compiled to WASM). `supabase/migrations/0001_auth.sql`
  is a shim for the bits of Supabase's `auth` schema the app uses (`auth.users`, `auth.uid()`
  reading `request.jwt.claim.sub`, the `anon`/`authenticated` roles), so migrations and RLS
  policies run for real in tests, with no Docker. `lib/db.ts` `asUser()` runs queries as
  `authenticated` with a given user id.
- Tests use Node's built-in runner with type stripping (Node 24):
  `node --test --experimental-strip-types <file>`. The only check is `npx tsc --noEmit`
  (no `next build`: too slow for grading). `tests/hidden/` is excluded from `tsconfig.json`.
- `package-lock.json` is committed; installs use `npm ci --ignore-scripts`.

## Layout

| Path | What |
|---|---|
| `bench/fixtures/nextjs-supabase/` | the fixture app at the base every fixture task starts from |
| `bench/fixtures/solutions/<id>.patch` | the reference solution of task `<id>`: a `git diff` against the base, applied with `git apply` from the fixture root |
| `bench/hidden/<id>/<path>` | the task's hidden tests, at their path relative to the fixture root (all under `tests/hidden/`); frozen by the sha256 recorded in `bench/tasks/<id>/task.json` |
| `bench/tasks/<id>/` | `task.json` and `statement.md`, as for real tasks (`bench/tasks/README.md`) |

Each task is validated with `node bench/validate.mjs --task <id>`: the fixture is copied into a
fresh repository, installed, its pre-existing tests must pass and the hidden tests must fail at the
base; then the solution patch is applied and the hidden tests and checks must pass.

The six solutions are independent: each applies to the base alone, and two of them add a
migration with the same number (`0005_*`).

`.gitattributes` here and in each `bench/hidden/fx-*/` keeps the bytes identical on every checkout
(LF, no conversion), so patches apply and the frozen hashes hold on Windows too. Do not edit a
hidden test after its hash is recorded; changing one is a new task.
