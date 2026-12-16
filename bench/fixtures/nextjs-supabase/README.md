# Notes app

A small Next.js (App Router) + Supabase-style app: users own **projects**, projects hold
**notes**, and owners can share a project with other users (`project_members`).

- `supabase/migrations/`: SQL migrations, applied in file-name order. `0001_auth.sql` is a shim
  for the parts of Supabase's `auth` schema the app relies on (`auth.users`, `auth.uid()`, the
  `anon` and `authenticated` roles), so the schema and its RLS policies run on plain Postgres.
- `app/api/**/handlers.ts`: route handlers as plain functions built from injected dependencies
  (`lib/deps.ts`); the `route.ts` files wire them to the runtime dependencies (`lib/runtime.ts`).
- `lib/`: data access (user-facing code goes through `asUser`, so RLS applies), the email
  outbox, HTTP helpers.
- `jobs/`: background jobs, run by Vercel Cron through `/api/cron/<job>` (see `vercel.json`).
  Jobs run with service privileges.

## Environment

`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` (session lookup), `CRON_SECRET`
(cron route bearer token), `PGLITE_DATA_DIR` (local database directory, default `.data`).

## Commands

    npm test            # node:test, TypeScript via type stripping, Postgres via PGlite
    npm run typecheck   # tsc --noEmit
