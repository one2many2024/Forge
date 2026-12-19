# Claude Code Prompt — Close the Anthropic-audit gaps (AgenTeam + Forge), one prompt, separate commits

**Source:** `research-anthropic-reference-audit-report.md` (2026-12-12). Eli's decisions (2026-12-12):
- AgenTeam keeps its own runtime.
- A sandbox is used only for CTO-office pre-push tests.
- Every gap gets closed.
- Forge shows measured cost and quality against not using it.

This prompt replaces the 13 separate prompts listed in `00-audit-gap-closure-index.md`. **One prompt, two repos, so two branches and two PRs.** A commit can't span `AgenTeam-AI-2026/AgenTeam` and `one2many2024/Forge`. Part I and Part II are independent and can run in two sessions at the same time.

| | Part I — AgenTeam | Part II — Forge |
|---|---|---|
| Repo | `AgenTeam-AI-2026/AgenTeam` | `one2many2024/Forge` |
| Branch | `feat/audit-gap-closure` from `origin/main` | `feat/audit-gap-closure` from `main` |
| Worktree | `C:\Dev\AgenTeam-feat-audit-gap-closure` | `C:\Dev\Forge-feat-audit-gap-closure` |
| Start | `/forge:build "Audit gap closure, Part I. Spec: claude/audit-gap-closure-combined.md"` | `/forge:build "Audit gap closure, Part II. Spec: same file"` |

Never push to `main`. Never merge. Each PR is opened as **do NOT merge without review**.

---

## Rules for both parts

1. **Workstreams in order, each one its own commits.** Every workstream (WS) below lists its commits. Use those messages, in the repo's lowercase conventional style, with test-first commits before implementation commits. Don't mix workstreams in a commit.
2. **Progress ledger.** First commit on the branch: `docs/pr/audit-gap-closure-progress.md`, a table of every WS with columns `status (todo / in progress / done / stopped) | commits | tests | open items`. Update it in the same commit that finishes each WS. **After any context compaction or a new session, read the ledger and `git log` first, and resume from the first WS that isn't done.** Never redo a done WS.
3. **Acceptance first** (decisions 0012 and 0014, AgenTeam). Each AgenTeam WS starts with its acceptance spec in `acceptance/<ws-slug>.acceptance.json`. A SKIPPED requirement makes the WS incomplete, not done. Command checks may skip only on a named env gate.
4. **Verify before building.** Every "ground truth" line in this prompt was true on 2026-12-12, at AgenTeam `origin/main` `6316b7db` and Forge `0d28224`. Re-check each one on the current main. Where it no longer holds, the code wins: record the difference in the ledger and adapt.
5. **At the end of each WS:**
   1. run Unit, Lint and TypeCheck, plus that WS's own Supabase/E2E/Playwright tests;
   2. commit;
   3. **push to the feature branch**, so CI runs per WS;
   4. if CI goes red, fix it before starting the next WS.
6. **Hard breakpoints** (stop and wait for Eli; don't guess):
   - AgenTeam WS-I8, design gate: the connector auth matrix.
   - AgenTeam WS-I10, Phase 0: sandbox BYOK billing and cost. Go/no-go.
   - Forge WS-II2, after the pilot: benchmark budget.
7. **Untrusted sources.** Every external repo (`anthropics/knowledge-work-plugins`, `anthropics/claude-quickstarts`, `anthropics/claude-plugins-official`, and the open-source repos used for the benchmark tasks) is cloned into its own new empty directory **outside** both repos, and pinned by SHA. Run no script, installer, hook or plugin from them. Adapt in our own words, with no long verbatim passages, and record attribution with license and SHA.
8. `signaturaai` must never appear as a repo or code identifier.
9. **Final step of each part:**

   Run and fix the entire test suite: Unit, Build, Lint & TypeCheck, RALPH loop, Supabase, Playwright, E2E. Fix all failures until everything passes. Push everything to the feature branch (NOT to main).

   For Part II, Forge has only `npm test` plus browser-qa CI. For every other suite, add a line to `SKIPPED.md` saying it doesn't exist in this repo and why. A skip is not a pass.

---

# PART I — AgenTeam

### Migrations in this branch
The latest migration on `origin/main` was **173** (`173_cost_accounting.sql`). This branch's migrations are numbered **contiguously, in WS order**, from the next free number. Expected:

| WS | Migration | Expected # |
|---|---|---|
| I4 | KB search returns as-of | 174 |
| I5 | job source bookmarks | 175 **only if needed** (if not needed, the numbers below shift down) |
| I6 | Slack bridge | next |
| I7 | Linear bridge | next |
| I8 | connector key columns | next |
| I9 | MCP OAuth tokens | next |
| I10 | `sandbox_prerun` call site | next |

If `origin/main` gains a migration while this branch is open, **renumber all of this branch's migrations** in one commit (`chore(db): renumber gap-closure migrations after main took <n>`), then re-run the Supabase suite. Re-check just before the final push.

Every new table: RLS enabled, `GRANT ALL ... TO service_role` (RLS bypass and GRANT are independent), and no client policies unless stated. Every new secret column goes into `lib/config/encryption.ts`, is decrypted server-side only, is never logged, and is redacted from errors. The settings UI shows `hasX` only.

---

## WS-I1 — Claude Code config hygiene (findings #7, #8) · no migration

**D. Deny recursive PowerShell deletes.**
- Confirm, from the Claude Code docs for the installed version (`claude --version`), the permission-rule format for its PowerShell tool, if it has one, and how Bash rules match `powershell -Command` / `pwsh -c`. Record the doc URL and version in the ledger. Don't guess a format: an unconfirmed form becomes an open item.
- In `.claude/settings.json` → `permissions.deny`, add recursive-delete rules: `Remove-Item` with `-Recurse` / `-r`, the `rm`/`del`/`rmdir`/`rd` aliases with `-Recurse` or `/s`, and shell-outs to `powershell`/`pwsh` doing the same.
- Keep every existing entry. Do **not** block plain `cmd /c rmdir <junction>` (no `/s`); that is the documented safe junction removal.
- Guard test `__tests__/unit/config/claude-settings-deny.test.ts`: all existing entries are present, the new rules are present, and no rule matches plain `cmd /c rmdir <path>`. Mutation-verify it (decision 0010).

**C. Re-verify CLAUDE.md.**
- The header says `Last verified against the codebase: 2026-09-07 @ bce19fb`, hundreds of commits ago. Check every factual claim (stack and versions, layout, roster and leads, commands, locked decisions, Critical Gotchas, roadmap, latest migration) against `main`.
- Record each one in `docs/audits/claude-md-verification-<date>.md` as `Section | Claim | ✅/✏️/🗑️ | Evidence (path:line or commit)`.
- Correct facts only, with no restructuring. Fix `AGENTS.md` where the two disagree. Check whether the living-docs change gate covers these files, and follow it if it does.
- Set the header to today plus the verified short SHA. Guard test: the `Last verified` line exists and its SHA is a commit in history (skip cleanly on a shallow clone, with a message). No staleness threshold.

Commits:
- `test: add failing tests for the recursive-delete deny rules`
- `chore(claude): deny recursive powershell deletes`
- `docs: re-verify claude.md against main`
- `test: guard the claude.md verification header`

## WS-I2 — Skill library uplift, CBO office (finding #3) · no migration

Sources (clone and pin; check each LICENSE; non-permissive → reference-only, not used):
- `coreyhaines31/marketingskills`
- `gooseworks-ai/goose-skills`
- `janskuba/outbound-agents`
- `anthropics/knowledge-work-plugins`: only `sales/`, `marketing/`, and the sales/marketing skills in `small-business/` (`speed-to-lead`, `lead-finder`, `lead-triage`, `outreach-composer`, `grow-pipeline`, `reactivate`, `proposal-builder`, `seo-ai-visibility`, `social-content-engine`)
- `anthropics/skills`: **structure only** (SKILL.md frontmatter, progressive disclosure)

Steps:
1. Read `skills/platform/` for the CBO agents, plus Jake, Connor, Grant and Miles. Confirm the skill file → agent → office mapping in `config/agents.ts`. Read `buildSystemPrompt()` and `lib/agents/skill-overrides.ts` for loading and token budgets, and check whether `lib/gtm` (the GTM brain) exists. GTM additions fit into it rather than duplicate it.
2. Write `docs/skills/skill-library-gap-report.md` **before editing anything**, one section per agent: current coverage; `Gap | Source repo + file | Value H/M/L | adopt/adapt/skip | Reason`; token impact. A gap is a concrete capability or workflow step, not phrasing. Skip anything owned by another office or needing tools we don't have. When two sources cover the same gap, pick one and say why. Add an "Unassigned" section; **no new agents**.
3. Hints to verify (keyword-level, unconfirmed):
   - Connor: call prep, win/loss, deal-slip scenarios, per-deal stakeholder map.
   - Jake: speed-to-lead, lead triage/routing. Align with his Apollo MCP; no tool calls for tools that aren't integrated.
   - Scott's `forecast` / `crm-hygiene-check` / `pipeline-review` move to WS-I3.
4. Apply H/M gaps to `skills/platform/` only (never `skills/custom/`). Keep names, voice, office and routing. If a file grows more than ~30%, use progressive disclosure **only if the loader supports reference files**; otherwise keep the content inline and add an open item. Append attribution to `skills/platform/ATTRIBUTION.md` (repo, license, SHA, which files).
5. Regression test for every `skills/platform/` file: it loads through the real loader, stays under the largest-file ×1.3 ceiling (number documented), and keeps its name and office markers.

Commits:
- `docs(skills): add the cbo skill gap report`
- `test: add the platform skill regression guard`
- `feat(skills): apply cbo skill gaps` (one commit per agent is fine)
- `docs(skills): record attribution for adapted cbo material`

## WS-I3 — Skill library uplift, other offices + support capability (findings #3, #4) · no migration

Source: `knowledge-work-plugins`. Append to the WS-I2 report and reuse its regression test.

| Plugin | Agents (confirm) |
|---|---|
| `finance` | Felix, Simone, Diana |
| `human-resources` | Priya |
| `legal` | Victoria |
| `engineering` | Ryan, Alex, Megan |
| `design` | Leah, Nina, Tyler |
| `data` | Tess |
| `operations` | Owen |
| `product-management` | Rachel |
| `sales/{forecast,crm-hygiene-check,pipeline-review,team-pipeline}` | Scott |
| `customer-support` | Amber |

Hints to verify:
- Felix/Simone: month-end close, variance analysis, reconciliation (SOX: skip).
- Priya: comp analysis, offer drafting, interview prep.
- Ryan/Alex: tech-debt register, release checklist, standup. Read `quality-gates.md` and `secure-dev-workflow.md` first.
- Leah/Nina: design critique, handoff.
- Victoria: NDA triage, vendor check. She already covers contract review.

**Support capability.** There is no support role on the roster, so add a Support section to Amber's `customer-success-specialist.md`:
- triage (severity, category, routing);
- reply drafts in brand voice, deferring to Claire's `brand-voice.md`;
- escalation: bug → Ryan's office through the existing intake, billing → Felix;
- resolved ticket → help-center article.

Update `config/agent-boundaries.ts` and the routing so support requests reach Amber. Add a routing unit test with three support messages, and an E2E test where a support message in the main room is dispatched to Amber. **No new agent.** The PR notes that a dedicated support agent is Eli's call.

Commits:
- `docs(skills): extend the gap report to the other offices`
- `feat(skills): apply gaps for <office>` (one per office)
- `test: add failing tests for support routing to amber`
- `feat(routing): route support requests to amber`

## WS-I4 — KB sources show their as-of date (finding #5) · migration (expected 174)

Ground truth:
- `lib/knowledge/search.ts:417` builds the header `[Context N — relevance: X%] [source]`.
- `documents.last_modified_at` exists (migration 034) and is written on ingest.
- Neither `search_chunks_hybrid` (latest definition in 131) nor `match_document_chunks` (find its latest) returns it.
- `__tests__/unit/config/migrations-reshape-drop-first.test.ts` requires DROP before a return-type change.
- `hybrid-search-hnsw-131.test.ts` pins 131's behaviour.

Migration: keep 131's body **exactly**, adding only `as_of`:

```sql
-- <n>_kb_search_returns_as_of.sql
-- Header: why; how to restore 131's definition (down note).
DROP FUNCTION IF EXISTS public.search_chunks_hybrid(vector(1536), text, double precision, integer);
CREATE FUNCTION public.search_chunks_hybrid(
  query_embedding vector(1536), query_text text,
  match_threshold float DEFAULT 0.4, match_count int DEFAULT 8
) RETURNS TABLE (id uuid, document_id uuid, content text, similarity float,
                 source text, document_type text, as_of timestamptz)
LANGUAGE plpgsql AS $$
  -- 131's body; in vector_candidates and text_results add
  --   COALESCE(d.last_modified_at, d.<fallback column, confirm e.g. created_at>) AS as_of
  -- carry it through vector_results / rrf (COALESCE(v.as_of, t.as_of)); add rrf.as_of to the final SELECT
$$;
-- re-apply any GRANTs found on the previous definition (record if none)
-- same treatment for match_document_chunks (exact current signature)
```

Code:
- Add `as_of` to the row type and keep it through the rerank re-attach.
- New header: `[Context N — relevance: X%] [source | as of YYYY-MM-DD]` (UTC). With no date: `as of unknown`.
- One preamble line: dates are when the source was last modified.

Tests:
- Unit: the header with and without a date, and after reranking.
- Supabase: the migration applies; both RPCs return `as_of`; 131's fixture result set is unchanged; reshape-drop-first passes.
- RALPH: the knowledge pipeline tests.
- E2E: ingest with a known date, then the assembled context contains `as of <date>`.

Commits:
- `test: add failing tests for kb as-of headers`
- `feat(db): return as-of from kb search rpcs (migration <n>)`
- `feat(knowledge): show source as-of dates to agents`

## WS-I5 — Scheduled jobs fail loudly, never quietly (finding #6) · migration only if needed

Three patterns:
1. **A cursor per source, not a time window.** Advance it only after the work is committed.
2. **A ledger against repeats:** a stable key and a unique backstop.
3. **An unreadable source is reported as unreadable**, never as an empty result.

Steps:
1. Audit first, into `docs/audits/scheduled-jobs-reliability.md`: `Job | Trigger | Sources | Window or cursor | Side effects | Dedup key | Unreadable behaviour | Gap`, cited by `path:line`. Cover:
   - the `vercel.json` crons (`/api/tasks/worker`, `/api/tasks/scheduler`, `/api/living-docs/scheduled-regeneration`, `/api/feedback-pipeline`);
   - `lib/loops/*`: `rachel/*`, `tess/digest.ts` (whose `DEDUP_DAYS` window is at line 33), `signals`, `handoffs`, `cpo-notify`;
   - `lib/lessons/{weekly,refresh,digest}.ts`;
   - the GitHub/Drive syncs (`sync-log.ts`, `sync-outcome.ts`);
   - for the worker, confirm its claim/lease prevents double-processing, and stop there.
2. Fix only the rows marked as gaps, building on `logDegraded` and `loop_state`. Add a table only if nothing existing fits:

   ```sql
   -- <n>_job_source_bookmarks.sql   (only if needed)
   CREATE TABLE IF NOT EXISTS public.job_source_bookmarks (
     job_id text NOT NULL, source text NOT NULL, cursor text NOT NULL,
     updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (job_id, source));
   ALTER TABLE public.job_source_bookmarks ENABLE ROW LEVEL SECURITY;
   GRANT ALL ON public.job_source_bookmarks TO service_role;
   ```

Tests, per fixed job:
- a late run processes every item once;
- a double run posts once;
- a throwing source produces an "unreadable" line and the other sources still run;
- the cursor doesn't advance when the work fails;
- the RLS test, if the table was added;
- E2E: the scheduler twice back-to-back gives one output.

Commits:
- `docs: audit scheduled jobs for windows, repeats and unreadable sources`
- `test: add failing tests for <job> reliability`
- `fix(<area>): …` (one per job)
- `feat(db): add job source bookmarks (migration <n>)`, only if needed

## WS-I6 — Slack bridge (finding #1) · migration

Behaviour:
- The customer installs **their own** Slack app (BYOK) from a manifest AgenTeam generates.
- `@AgenTeam …` in a channel routes:
  1. to the named agent, through the normal dispatch rules;
  2. else to the office mapped to that channel;
  3. else to Marcus.
- It acks in the thread within 3 seconds, then posts the result in the same thread once. A thread reply continues the same conversation or task.
- **Approval gates are unchanged.** The thread gets a link to the approval card; approval never happens from Slack.
- Only Slack users linked to an AgenTeam human can trigger work. Unlinked users get one ephemeral "not linked" reply.

Ground truth to reuse:
- `app/api/webhooks/github/route.ts` (signature verification);
- `lib/browser/config.ts` (BYOK key, fail closed);
- `lib/agents/router.ts`, `mention-target.ts`, `office-lead-protocol.ts` (no parallel router);
- `lib/tasks/notifier.ts` (where the result reply hooks in);
- untrusted input goes through the provenance/taint policy if it is merged, else through the existing untrusted wrapper (record which);
- `lib/ratelimit`.

Security (each one gets a test):
- HMAC-SHA256 over `v0:<ts>:<raw body>`, timing-safe compare, 5-minute replay window;
- raw body read first; `url_verification` answered;
- ack, then do the work in `after()`/`waitUntil`;
- retries deduped by event id;
- outbound only to `slack.com/api/*`;
- token redaction everywhere.

```sql
-- <n>_slack_bridge.sql
ALTER TABLE public.deployment_config
  ADD COLUMN IF NOT EXISTS slack_bot_token text,          -- encrypted
  ADD COLUMN IF NOT EXISTS slack_signing_secret text,     -- encrypted
  ADD COLUMN IF NOT EXISTS slack_team_id text,
  ADD COLUMN IF NOT EXISTS slack_channel_offices jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE TABLE IF NOT EXISTS public.slack_user_links (
  slack_user_id text PRIMARY KEY,
  human_id uuid NOT NULL,            -- FK to the real humans/users table: confirm table and column
  created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS public.slack_threads (
  event_id text PRIMARY KEY,         -- ledger
  channel_id text NOT NULL, thread_ts text NOT NULL,
  room_id uuid, task_id uuid, message_id uuid, replied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS slack_threads_thread_idx ON public.slack_threads (channel_id, thread_ts);
ALTER TABLE public.slack_user_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.slack_threads ENABLE ROW LEVEL SECURITY;
-- owner/admin SELECT on slack_user_links using the existing owner/admin predicate (see 118/171); none on slack_threads
GRANT ALL ON public.slack_user_links, public.slack_threads TO service_role;
```

Settings card, alongside the other BYOK integrations:
- a manifest download (scopes `app_mentions:read`, `chat:write`, `channels:history`, `groups:history`, `users:read`; events `app_mention` and `message.channels`; request URL `/api/webhooks/slack`);
- the token and secret fields;
- Test connection (`auth.test`);
- the channel → office map;
- user linking;
- an `mcpStatus` entry.

Put shared bridge code in `lib/integrations/bridge/` from the start: verify helper, ledger, routing entry point, reply-once. WS-I7 reuses it.

Out of scope (record it in `SKIPPED.md`): approving from Slack, DMs, slash commands, multiple workspaces.

Tests:
- Unit: signature valid, invalid and old; challenge; retry dedupe; the three routing paths; the unlinked user; reply once; redaction; the manifest generator.
- Supabase: migration; RLS; `event_id` uniqueness under a concurrent double insert.
- E2E: a signed fixture event gives one task and one reply via a mocked Slack API; a redelivered event gives nothing.
- Playwright: the card (empty, configured, error).

Commits:
- `test: add failing tests for slack signature, dedupe and routing`
- `feat(db): slack bridge tables (migration <n>)`
- `feat(integrations): shared bridge core`
- `feat(slack): inbound mentions and thread replies`
- `feat(settings): slack card and manifest`

## WS-I7 — Linear bridge (finding #1) · migration

An agent can be @mentioned in a Linear issue comment, or assigned the issue, through Linear's **Agent Platform**:
- one task per Linear agent session, routed as in WS-I6 (named agent, then team → office map, then Marcus);
- a "thought" activity posted inside Linear's ack window, then one response when the task finishes;
- Stop in Linear cancels the task through the existing cancel path;
- approval gates are unchanged (link to the card).

**Verify the current Linear Agent Platform docs first** (event names, signature header, ack window, activity types) and record their URLs. Where the docs differ from this prompt, the docs win.

Credentials: the customer's **own** Linear OAuth app, installed with `actor=app`. This is a different credential from our existing Linear MCP API key, which must keep working.

```sql
-- <n>_linear_bridge.sql
ALTER TABLE public.deployment_config
  ADD COLUMN IF NOT EXISTS linear_app_client_id text,
  ADD COLUMN IF NOT EXISTS linear_app_client_secret text,   -- encrypted
  ADD COLUMN IF NOT EXISTS linear_webhook_secret text,      -- encrypted
  ADD COLUMN IF NOT EXISTS linear_app_access_token text,    -- encrypted
  ADD COLUMN IF NOT EXISTS linear_app_refresh_token text,   -- encrypted, if issued
  ADD COLUMN IF NOT EXISTS linear_team_offices jsonb NOT NULL DEFAULT '{}'::jsonb;
CREATE TABLE IF NOT EXISTS public.linear_agent_sessions (
  linear_session_id text PRIMARY KEY, issue_id text NOT NULL,
  task_id uuid, responded_at timestamptz, created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.linear_agent_sessions ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.linear_agent_sessions TO service_role;
```

The OAuth `state` is bound to the owner's session and checked in `/api/integrations/linear/oauth/callback`.

Tests:
- Unit: signature valid, invalid and replayed; duplicate delivery; Stop → cancel; `state` mismatch rejected; redaction.
- Supabase: migration, RLS, ledger uniqueness.
- RALPH: the Slack suites are still green.
- E2E: fixture event → thought → one response.
- Playwright: the card states.

Commits:
- `test: add failing tests for the linear agent bridge`
- `feat(db): linear bridge (migration <n>)`
- `feat(linear): agent sessions over the shared bridge`
- `feat(settings): linear app card`

## WS-I8 — MCP connectors, wave 1 (finding #2) · migration · **design-gate breakpoint**

Priority order:
1. HubSpot: Connor, Jake, Scott, Amber.
2. Atlassian (Jira + Confluence): Ryan's office, Rachel, Owen.
3. Intercom: Amber.
4. Asana: Owen, Rachel.
5. Figma: Leah, Nina, Tyler.
6. Slack as MCP **tools** (read/search, separate from the bridge): the office leads.
7. Gmail: Marcus, Amber, Connor.

**Step 0 (blocking).** Write `docs/integrations/connector-auth-matrix.md` from current vendor docs (URL + date), one row per connector:
- hosted MCP URL;
- static token accepted, or OAuth-only;
- read and write scopes;
- whether tools can be listed and restricted.

There is no MCP OAuth support in the codebase today; only Google Drive has OAuth (`lib/knowledge/gdrive-auth.ts`).

**STOP at the design gate and show Eli the matrix.** Implement only the **static-token** connectors here. OAuth-only ones go to WS-I9.

For each static-token connector, follow exactly how Apollo, PostHog or Notion were added (read one end to end and list the files it touched):
- `deployment_config` key column(s), in **one** migration for the wave;
- `lib/mcp/agent-sets.ts`;
- `lib/mcp/tool-policy.ts`: native tools are a **read-only** allowlist; writes go through the approval write wrapper (#522);
- settings card + `mcpStatus` + Test connection (one harmless read);
- `lib/agents/capabilities*.ts`: without a key the agent routes or explains, and never stops at "I don't have access";
- `docs/integrations/<connector>.md`.

Keep `auth_token` handling as documented in `lib/mcp/servers.ts`.

Tests:
- Unit: config built only with a key; agent-set membership; read-only native allowlist; token redaction; capability text with and without a key.
- Supabase: migration; new columns not readable by `authenticated` (same protection as the existing key columns).
- E2E: with a mocked MCP endpoint, an in-set agent lists the tools and an out-of-set agent doesn't.
- Playwright: every new card.

Commits:
- `docs(integrations): connector auth matrix`
- `test: add failing tests for wave-1 connectors`
- `feat(db): wave-1 connector keys (migration <n>)`
- `feat(mcp): <connector>` (one per connector)

## WS-I9 — MCP OAuth foundation (finding #2) · migration

Covers the connectors the matrix marked OAuth-only. If there are none, it covers Gmail only, through the existing Google flow.

- **Gmail:** extend `lib/knowledge/gdrive-auth.ts` with Gmail scopes, using incremental consent if possible. Existing Drive connections must keep working; add a test with a pre-existing Drive account.
- **`lib/mcp/oauth/`:**
  - per-connector config (authorize URL, token URL, scopes, PKCE) taken from the matrix;
  - `start`, with `state` bound to the owner's session plus PKCE;
  - `callback`, which stores the tokens encrypted;
  - `getAccessToken`, which refreshes within 5 minutes of expiry under a single-flight lock.
  - Token-endpoint calls follow `app-client.ts`'s SSRF rules (https, public host, pinned address).
- Refresh failure → `refresh_failed` → agents see "unreadable, reconnect needed" (never empty), and the card shows Reconnect.

```sql
-- <n>_mcp_oauth_tokens.sql
CREATE TABLE IF NOT EXISTS public.mcp_oauth_tokens (
  connector text PRIMARY KEY, client_id text NOT NULL,
  client_secret text, access_token text, refresh_token text,   -- encrypted
  expires_at timestamptz, scopes text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'disconnected' CHECK (status IN ('disconnected','connected','refresh_failed')),
  updated_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE public.mcp_oauth_tokens ENABLE ROW LEVEL SECURITY;
GRANT ALL ON public.mcp_oauth_tokens TO service_role;
-- the UI reads status through a server route that returns connector/status/scopes only
```

Tests:
- Unit: `state` mismatch; PKCE round-trip; near-expiry refresh; single-flight under concurrency (one refresh request); refresh failure; redaction.
- Supabase: RLS denies `authenticated`/`anon`; the status route returns no token fields.
- E2E: authorize → callback → tool listing, against mocked OAuth and MCP servers.
- Playwright: connect, connected and reconnect states.

Commits:
- `test: add failing tests for mcp oauth`
- `feat(db): mcp oauth tokens (migration <n>)`
- `feat(mcp): oauth foundation`
- `feat(mcp): <oauth connector>` (one per connector)

## WS-I10 — CTO sandbox pre-push tests (finding #10) · migration · **Phase 0 breakpoint**

**Phase 0 (blocking).** Verify against current Anthropic Managed Agents docs and pricing, and record the answers with URLs in `docs/decisions/<next>-cto-sandbox-prerun.md`:
1. Are sessions and sandbox compute billed to the creating key, i.e. the customer's (decision 0002)?
2. Pricing.
3. Data retention.
4. Can egress be restricted to an allowlist (GitHub + npm)?
5. How a repo gets in with a **read-only** credential that code in the session can't read.
6. Can a run execute commands without a model loop? If not, what is the minimal agent's cost per run?

**STOP: present the answers plus a cost-per-pre-check estimate for a typical task (npm ci + unit + lint + typecheck), and wait for Eli's go/no-go.**
- If billing isn't BYOK, or Eli says no: record "rejected" in the decision, mark the WS `stopped` in the ledger, and continue to the final step.

**Phase 1 (after go):**
- **Hook points.** Read `lib/tasks/cto/*`, `lib/tasks/ci-fix-*.ts`, `lib/github/*` push paths (#537 fast-forward) and `lib/tasks/executor.ts`. Hook only at (a) a CTO task's first push and (b) a ci-fix re-push. The sandbox **never pushes and never holds a write token**.
- **`lib/sandbox/prerun.ts`:**
  - commands come from `package.json` or the settings override, **never from model output**;
  - it runs on the customer's key (`lib/config/keys.ts`), with the egress allowlist and a read-only repo credential;
  - it returns `green | red | unavailable` plus failures with scrubbed, capped log tails.
- **Fail-open:** unavailable → push as today, with `Pre-check: ⚠️ unavailable — <reason>`. Never green.
- **Loop:** red → fix iteration → re-check, up to `PRERUN_MAX_ATTEMPTS = 2`. Then push with `Pre-check: ❌` as an open item, and CI and the ci-fix loop take over as today.
- **Cost:** add the call site `sandbox_prerun` through `lib/cost/call-site.ts`, plus the DB constraint, following how 173 added `embedding`. Add a run-summary phase row and a `Pre-check` line.
- **Settings:** an owner-only toggle, **default off**; the command override; a monthly cost readout (owner/admin only).

Tests:
- Unit: commands never taken from model text; status mapping; the attempt cap at 1, 2 and 3; fail-open; scrubbing.
- Supabase: the call site is accepted and an unknown one rejected.
- RALPH: ci-fix suites with the toggle on and off.
- E2E: mocked sandbox: red → fix → green → one push; sandbox down → one push with ⚠️.
- Playwright: the toggle and the summary line.

Commits:
- `docs(decisions): cto sandbox pre-run phase 0 findings`
- `test: add failing tests for the sandbox pre-run`
- `feat(db): sandbox_prerun call site (migration <n>)`
- `feat(cto): test in a sandbox before pushing`
- `feat(settings): sandbox pre-run toggle`

## Part I — final step

Run and fix the entire test suite: Unit, Build, Lint & TypeCheck, RALPH loop, Supabase, Playwright, E2E. Fix all failures until everything passes. Push everything to the feature branch (NOT to main).

PR description:
- one section per WS: what changed, the acceptance spec, test evidence, open items;
- the migration list with final numbers, re-checked against `origin/main` just before pushing;
- the connector auth matrix;
- the Phase 0 decision;
- the support-agent decision left to Eli;
- `SKIPPED.md` items;
- a link to the ledger.

---

# PART II — Forge

## WS-II1 — Proven findings (finding #11) · version 0.9.0

Ground truth:
- `workflows/forge-auto.js`: Review → Verify (skeptic votes, top 8 by severity, majority refutes, around `:624`) → Resolve; `commands/build.md` matches.
- `scripts/forge-qa-findings.mjs`, `forge-evidence.mjs` (the agent declares the location, the script computes the status), `forge-summary.mjs`.
- No runtime dependencies; keep it that way.
- Method source: `anthropics/claude-quickstarts` `pr-review-crew/GUIDE.md` (MIT), sections "Prove each bug", "The skeptic", "Fix the code", "Review the fix", "Repair a failed fix". Adapt it; copy no prompts; credit it in README and CHANGELOG.

Design:
- **Which findings get proved:** bug-class CRITICAL/HIGH/MEDIUM from the code, security, typescript, silent-failure, database and ui (functional) reviewers. Performance, cleanup and design findings keep the vote path, labelled `voted`, never `proven`. Cap with `prove.max` (default 8, by severity); over the cap → listed as `not proved (over cap)`.
- **Prove** (new phase, between Review and Verify): a verifier writes one test in the repo's own framework and conventions. `scripts/forge-prove.mjs` then:
  1. runs it on the head twice; both runs must be **assertion failures**, not import or setup errors;
  2. runs a **control**: the sanity case passes, or the test passes at the base commit;
  3. records `proven` / `not reproduced` (→ vote path) / `invalid test`.
- **Worth fixing:** a 1–5 score with a reason. Below `prove.minScore` (default 3) → `set aside (proven, low value)`, listed.
- **Fix:** the fixer fixes the cause, and the proof test then passes with the gate green. A **fix-breaker** asks: does it fix the class, what did it break nearby, does the test still test the bug? It may add one failing test. One repair round, then `proven, fix failed` as an open item. Passing proof tests stay in the PR as regression tests (deduped).
- **Outputs:**
  - evidence proof type `finding`: ✅ proven and fixed, ❌ proven and not fixed, ⚠️ voted or not reproduced, computed by the script;
  - summary line `Findings: N raised · P proven · F fixed · S set aside · V voted (R refuted)`;
  - a PR row per proven finding: `file:line`, test name, fix commit, score.

Tests (`node --test`, no network):
- prove: twice-failing → proven; flaky → not reproduced; import error → invalid; failing control → invalid; CRLF output.
- The cap and ordering.
- `minScore` at its boundary.
- The `finding` evidence type, ignoring any agent-set status.
- Phase order Review → Prove → Verify → Resolve in both flows; with `prove.enabled: false` it equals 0.8.0 (parity, mutation-verified).
- The summary line, including zero proven.

Version 0.9.0 in `plugin.json` and `marketplace.json`, CHANGELOG, README, `help.md`.

Commits:
- `test: add failing tests for forge-prove`
- `feat: add the prove phase with control-checked failing tests`
- `feat: add worth-fixing and fix-breaker stages`
- `feat: finding evidence type and summary line`
- `docs: proven findings; changelog 0.9.0`

## WS-II2 — Value benchmark + per-run Value block (finding #12, Eli's value table) · version 0.10.0 · **budget breakpoint**

**The rule for this whole WS:** no number appears anywhere unless the benchmark measured it. This prompt contains no target numbers. Losses get published too. The only external reference is `pr-review-crew`'s published result, cited as context, never as Forge's result: 52.7 vs 50 known bugs fixed, $1.03 vs $0.70 per PR, 117 vs 88 other real faults.

**A. Pre-register.** Commit `bench/PROTOCOL.md` **before any run**; its hash goes into every result file. It defines:
- **Arms:**
  - **Baseline:** `claude -p "<statement>"` with Forge's top model, the same effort and the same permission mode. The only instruction: implement this, make sure it builds and its tests pass, commit.
  - **Forge:** `/forge:ship`.
  - **Optional ablation:** Forge `--no-review` (battery and Prove off).
- **Primary metric:** **first-run success**. The hidden tests pass AND the pre-existing suite passes AND build, lint and typecheck pass.
- **Secondary metrics:**
  - hidden-test pass rate;
  - regressions;
  - **success within 3 sessions:** up to 2 follow-ups given only visible signals (the repo's own command output, never the hidden tests);
  - cost and wall time, for the first run and cumulatively to success;
  - **cost per successful task**;
  - findings proven and fixed (Forge arm);
  - blinded, model-graded quality, from a different model family where possible, always labelled model-graded.
- **Statistics:** `n` repeats per task × arm (default 3); paired per task; 95% bootstrap CI (10,000 resamples, fixed seed).
- **Exclusions:** infrastructure failures only, re-run once and logged.

**B. Corpus** (`bench/tasks/`), **≥30 tasks:**
- Real merged PRs from **≥4** permissively licensed TS/JS repos, pinned by SHA. The repo is reset to the PR's **parent**; the statement is written from the issue or description, **not the diff**; the hidden tests are the PR's added or changed tests, kept outside the working tree.
- Plus a Next.js + Supabase fixture app (`bench/fixtures/`) with 6 authored tasks: an auth'd API route, an RLS policy, a migration, a validated form, a background job, a bugfix. Their hidden tests are frozen before any run.
- Mix: features ~40%, bugfixes ~30%, refactors ~15%, security-sensitive ~15%. Size buckets S/M/L by files changed.
- Record merge dates and model IDs, and report the tasks merged after the training cutoff separately.

**C. Runner** (`bench/run.mjs`):
- A fresh copy at the parent SHA for every run; hidden tests absent; network limited to the package registry and the Anthropic API where the OS allows it (record it where not).
- **`FORGE_BENCH=1`:** no push, PR, Preview QA or CI wait. It must not be settable from `.a5c/forge.json` (test it).
- Cost comes from transcript usage × a **pinned** `bench/prices.json` (dated, never re-priced), with the same accounting for both arms.
- Output `bench/results/<date>/runs.jsonl`, one line per run: task, arm, repeat, success, pass rate, regressions, cost, time, model IDs, protocol hash, Forge and Claude Code versions.

**D. Analysis** (`bench/analyze.mjs`, pure): writes `summary.json`, `docs/benchmark-summary.json` (shipped with the plugin) and `docs/BENCHMARK.md`, with the overall table plus tables per bucket and per type:

| Metric | Without Forge | With Forge | Difference (95% CI) |
|---|---|---|---|
| First-run success | | | |
| Success within 3 sessions | | | |
| Hidden-test pass rate | | | |
| Regressions per run | | | |
| Cost per run | | | |
| **Cost per successful task** | | | |
| Time per successful task | | | |
| Model-graded quality (labelled) | | | |

**E. Budget breakpoint.**
1. Pilot: 3 tasks × 2 arms × 1 repeat.
2. Estimate the full-run cost from the pilot.
3. **STOP: Eli chooses the scope and the budget cap.** `--budget-usd` stops cleanly at the cap, with partial results marked partial. The full run uses Eli's key.
4. The first published numbers go in a follow-up commit, generated by `analyze.mjs` and never hand-edited.

**F. Per-run Value block** (`forge-summary.mjs`), in two separate parts:
- **Measured in this run:** cost and time; findings proven and fixed; gate failures fixed before the push; regressions caught.
- **Expected compared to not using Forge** (benchmark, never presented as a measurement of this run):
  - this run's bucket: first-run success and cost per successful task with and without Forge, with the CI;
  - "≈ $X more/less than a plain session for a task this size", labelled **estimate**;
  - no benchmark file, or fewer than 5 tasks in the bucket → `No benchmark data for this task size yet`, with **no numbers**.

Tests (`node --test`, no network):
- analyze: a golden bootstrap result at a fixed seed; paired differences; cost per success when there are zero successes (shown as "—", never ∞ or NaN); bucket tables; the after-cutoff split.
- runner: hidden tests absent during a run; bench mode not settable from config; budget cap → partial results; the infrastructure re-run happens once.
- `analyze.mjs` rejects a protocol-hash mismatch.
- Value block: the two parts are separate; no unlabeled number in the expected part; no data → no numbers; a bucket under 5 → no numbers; parity with 0.9.0 plus the one line when there is no data (mutation-verified).

Version 0.10.0. README section "What Forge costs and what you get", linking `docs/BENCHMARK.md` and stating the protocol, models and date.

Commits:
- `docs(bench): pre-register the benchmark protocol`
- `test: add failing tests for bench analyze and runner`
- `feat(bench): task corpus and fixture app`
- `feat(bench): runner with bench mode and budget cap`
- `feat(bench): analysis and benchmark tables`
- `feat: per-run value block`
- `docs: value benchmark; changelog 0.10.0`
- (after Eli's full run) `docs(bench): publish results <date>`

## WS-II3 — Positioning and directory readiness (findings #13, #14) · version 0.10.1

**Run only after WS-II2's published results are committed.** If the full run hasn't happened yet, mark this WS `stopped (waiting for benchmark)` in the ledger and go to the final step.

1. Clone `anthropics/claude-plugins-official` and pin it. For `code-review`, `pr-review-toolkit`, `feature-dev`, `claude-security`, `security-guidance` and `ralph-loop`, record in `docs/COMPARISON.md` what each does and doesn't do, citing `path@SHA` (nothing from memory or descriptions alone).
2. README, right after the tagline: a "How Forge differs" table on concrete capabilities (plan gate, TDD, review battery, proven findings, full gate, evidence, do-not-merge PR, Preview QA, gap audit, run summary + Value). Then one sentence with **only** the committed benchmark numbers, even unflattering ones.
3. **babysitter** prerequisite: put it on the README's first screen with its install command, in the `plugin.json` description, and as a `/forge:help` check (currently it is first mentioned around `README.md:692`).
4. `docs/DIRECTORY-SUBMISSION.md`:
   - manifest and structure checked against `plugins/example-plugin`;
   - license;
   - `forge` slug collision search (record the result);
   - the exact form text;
   - **don't submit**: Eli submits at claude.ai/directory/manage.

Tests:
- The prerequisite block comes before the first `##`.
- The description mentions babysitter.
- Every README benchmark number exists in `docs/benchmark-summary.json` (mutation-verified).
- Every `COMPARISON.md` row has an `@sha`.

Version 0.10.1.

Commits:
- `docs: compare forge with the official plugins`
- `docs: put the babysitter prerequisite up front`
- `docs: directory submission checklist; changelog 0.10.1`

## Part II — final step

Run and fix the entire test suite: Unit, Build, Lint & TypeCheck, RALPH loop, Supabase, Playwright, E2E. Fix all failures until everything passes. Push everything to the feature branch (NOT to main).

Forge has only `npm test` plus browser-qa CI. For every other suite, add a line to `SKIPPED.md` saying it doesn't exist here and why. A skip is not a pass.

PR description:
- this PR's own Evidence section, generated by the script (dogfood);
- one section per WS;
- the pilot results and the full-run estimate;
- the ledger link;
- "No Supabase action needed for this branch."

---

## Not in this prompt (on purpose)

- **#9 Native browser toolset instead of Stagehand.** Our browser agent is already more hardened than the quickstarts; revisit only on cost or reliability problems.
- **Porting proven findings and the Value block into AgenTeam's built-in Forge** (`lib/tasks/evidence`, `lib/tasks/run-summary`). It gets written after Forge 0.10.0 exists, against real code.