# Audit gap closure: the approved plan

Approved by Eli on 2026-12-13 ("Approve, both parts"). This file, the progress ledger
(`docs/pr/audit-gap-closure-progress.md`), the frozen requirements (`.a5c/forge/requirements.json`) and
`git log` are the only sources of truth for this run. Nothing outside the repository counts.

- Spec, verbatim: `.a5c/processes/audit-gap-closure.spec.md`
- Owner decisions: `.a5c/processes/audit-gap-closure.decisions.md` (they win over the spec)
- Bases: AgenTeam `origin/main` 9ad97497; Forge `origin/main` 0d28224

## Resume protocol (after any context reset or new session)
1. Read `docs/pr/audit-gap-closure-progress.md`, then this file, then `git log --oneline origin/main..HEAD`.
2. Resume at the first workstream whose status is not `done` or `stopped`. Never redo a `done` workstream.
3. If a workstream is `in progress`, compare its listed commits with `git log` and continue from the first missing commit.

## Workstream order
- Part I (AgenTeam, `feat/audit-gap-closure`): I1, I2, I3, I4, I5, **I5b** (headless `handleInboundMessage()`, owner decision P3), I6, I7, I8, I9, I10, final step.
- Part II (Forge, `feat/audit-gap-closure`): II1 (0.9.0), **II3a** (comparison, babysitter prerequisite, directory checklist; 0.9.1; owner decision P5), II2 (0.10.0), II3b (README benchmark sentence, after published results), final step.

## Breakpoints (stop and ask Eli)
I8 design gate (connector auth matrix) · I10 Phase 0 go/no-go · Part I final sign-off · II2 budget after the pilot (including the container exception to rule 7) · Part II final sign-off.

## Cross-model plan challenge (OpenAI API, 2026-12-13)
| Sev | Objection | Handling |
|---|---|---|
| CRITICAL | Bridge events must carry a verified, authorised human principal through dispatch and cancel | Accepted (Part I plan requirement) |
| HIGH | ack + after() is not durable; retries can duplicate | Accepted: ledger row + enqueue before ack; reply once from the notifier path |
| CRITICAL | Sandbox runs dependency code; input.files is not the pushed tree | Accepted into I10 Phase 0 |
| CRITICAL | Benchmark runs untrusted repo scripts | Accepted: container + scoped key; exception put to Eli at the budget breakpoint |
| HIGH | Renumbering applied migrations corrupts history | Partly: renumbering is branch-only (nothing applied before merge); pre-push re-check kept |
| HIGH | Cursors + unique keys do not give once-only on crash | Accepted: cursor advances after the committed write; crash test |
| HIGH | Benchmark lacks leakage/ordering controls | Accepted: task-level bootstrap, randomised arm order, hidden-test validation |
| HIGH | Two failures + control do not prove the reported bug | Accepted: assertion tied to the finding, control at base, isolated run |

## Product challenge (fresh subagent)
| # | Point | Answer |
|---|---|---|
| P1 | Build only customer-needed connectors | Rejected |
| P2 | Split Part I into several PRs | Rejected |
| P3 | Extract headless handleInboundMessage() before the bridges | Accepted |
| P4 | as-of: modified vs ingested labels + GitHub commit date | Accepted (both) |
| P5 | I3 tests what changes, not a stub E2E; II3 no-numbers steps ship now | Accepted (both) |

Frozen requirements: Part I 166 (155 spec + 11 plan); Part II 78 (72 spec + 6 plan).

---


taskKind: feature. New user-facing surfaces: POST /api/webhooks/slack, POST /api/webhooks/linear,
/api/integrations/linear/oauth/{start,callback}, /api/mcp/oauth/{start,callback,status}, settings cards
(Slack, Linear app, wave-1 connectors, OAuth connectors, sandbox pre-run toggle), Test-connection routes,
tables slack_user_links, slack_threads, linear_agent_sessions, mcp_oauth_tokens, job_source_bookmarks;
Forge: /forge prove phase, bench/ harness, Value block.

The spec is the requirement source; this plan lists only corrections from the Phase 0 reuse audit (code wins, recorded in the ledger) and plan additions.

## Ground-truth corrections (from reuse audit, base origin/main 9ad97497 / Forge 0d28224)
1. Migration 174 is taken on main (174_messages_chat_reply_rest_idx). Branch migrations: I4=175, I5=176
   (bookmarks table IS needed: loop_state has no cursor column), I6=177, I7=178, I8=179, I9=180, I10=181.
2. I1: deny list has 20 entries, no allow list, no PowerShell rules; no existing settings guard. The
   living-docs gate is a product feature and does not cover CLAUDE.md/AGENTS.md. AGENTS.md has its own older
   header (2026-08-31 @ d13caee) -> re-verify and update it too. 882 commits since bce19fb. Every new guard
   needs an @mutation-verified block (grandfather cap is 0).
3. I2/I3: skill loader (lib/agents/identities.ts:75 + skill-overrides.ts) has no budget and no reference-file
   support -> content stays inline; files growing >30% become open items. Ceiling = 63,792 B (gtm-strategist
   49,071 x 1.3). ATTRIBUTION.md exists (append). lib/gtm is positioning only.
   Scott and Amber are COO. Amber ALREADY owns support (## Customer Support at :79, boundary "support
   requests"). Change = extend that section, not add one. config/agent-boundaries.ts is GENERATED from
   docs/agent-boundaries.md (scripts/generate-agent-boundaries.mjs). Bug escalation must go Amber -> Rachel
   (CTO intake; Amber is not a valid CTO requester), not straight to Ryan. Main room has no keyword routing:
   Marcus's model call routes; E2E needs a new anthropic-stub trigger.
4. I4: header at search.ts:436 (and vector fallback :523, no source). Rerank re-attach spreads the row, so
   as_of survives. last_modified_at is written only by Drive ingest; GitHub/upload/manual leave it NULL;
   only created_at exists as fallback. Dropping search_chunks_hybrid loses 131's statement_timeout='30s'
   -> re-apply. match_document_chunks (039) returns no source. GRANTs come from 138's ALL FUNCTIONS +
   default privileges (record "none on function"). Use CREATE OR REPLACE after DROP and add the file to the
   reshape-drop-first list. Avoid the 131 test's forbidden WHERE pattern in comments.
5. I5 gaps to fix: loops registry (failed loop_state read -> runs every tick; no claim -> overlapping runs;
   missing row update ignored); rachel/backlog (lost signal on insert failure; no unique on
   source_signal_id); rachel/intelligence (failed read -> "No fresh signals"; notifies after failed insert);
   rachel/sprint (failed reads -> empty); tess/digest (window dedup, failed dedup read -> duplicate, failed
   stats read -> "no activity", no catch-up); cpo-notify lastNotifiedAt (error -> null -> repeat);
   sync-log (silent insert failure); feedback-pipeline (non-atomic replace); worker claimed-never-running
   (audit line only, per spec "stop there"). lessons/digest.ts and sync-outcome.ts are not jobs.
6. I6: no Slack code. Model signature check on lib/billing/stripe-signature.ts (HMAC over ts+body, 300 s);
   GitHub helper is private and has no replay window. after() is the pattern (no waitUntil). No
   taint/provenance module -> lib/browser/untrusted.ts wrapUntrusted. No humans table -> FK public.users(id).
   No is_owner_or_admin() -> inline EXISTS(users.role IN owner,admin) as in 118/171. No single server-side
   "text -> reply" function (logic inside app/api/chat/route.ts). Rate limit: lib/ratelimit/ip.ts.
7. I7: Linear MCP key (050) exists and must keep working. No exported single cancel function confirmed.
8. I8: deployment_config is protected by one owner FOR ALL policy, no column grants; secrets protected by
   encryption + REVOKEd decrypt RPC (136). Each new key column = recreate store_encrypted_key/
   get_decrypted_key whitelists (latest 153/159), CREDENTIAL_COLUMNS, servers.ts lists (:123, :206),
   setup/keys route table. "Not readable by authenticated" adapted to: non-owner cannot read; decrypt RPC
   not executable by authenticated/anon. MCP keys have no Test-connection route today (new, modelled on
   settings/browser/test). docs/integrations/ is new. Integrations page has unverified Slack/HubSpot quick-add
   presets -> check against the matrix.
9. I9: Drive connect has no state and no PKCE; scopes a single string. Adding Gmail scopes + state binding.
10. I10: all pushes go through performGithubPush -> pushForTask (lib/tasks/output-tools.ts:148). Hook (a)
    first push at :156 for CTO-office agents with no github_push_complete checkpoint; (b) ci-fix at
    :161 when fixTarget.kind==='ci'. The sandbox checks the model's input.files laid over the base.
    call-site constraint token_usage_call_site_check (173:531). Run-summary phase/StatusLines hooks found.
    Next decision number 0016.
11. Forge: reviewer Verify is :395-415 (LOW never voted, tie = real), :624 is QA. forge-auto.js cannot read
    forge.json -> prove.* comes in via a config agent like qa:config, plus args. tests/version-docs.test.mjs
    pins CURRENT version -> bump with each release. babysitter is first mentioned at README:8 and in
    plugin.json and help.md already -> WS-II3 step 3 narrows to a first-screen install block + a help check.
    No docs/ dir. No bench/. SKIPPED.md exists.

## Execution shape
One babysitter process per part, workstreams strictly in order, each WS:
acceptance spec (AgenTeam) -> RED tests commit -> implementation commits -> diff-scoped review battery
(code/security/typescript/silent-failure/refactor always; db/perf/ui by forge-scope flags; codex lens) ->
resolve -> WS gate (unit, lint, typecheck:ci, WS-own Supabase/E2E/Playwright) -> ledger update commit ->
push feature branch -> CI green before next WS.
Breakpoints: plan approval (now); I8 design gate (auth matrix); I10 Phase 0 go/no-go; final sign-off Part I;
II2 budget after pilot; final sign-off Part II. Live Supabase tests on an isolated local stack, never on
54321-54324 and never prod. No migration applied to prod.

## Plan additions (frozen with origin: plan)

### Part I plan additions (frozen text)
- Migrations on this branch are numbered 175-181 (main took 174): 175 kb as-of, 176 job_source_bookmarks (needed: loop_state has no cursor column), 177 slack, 178 linear, 179 wave-1 connector keys, 180 mcp oauth tokens, 181 sandbox_prerun call site; re-checked against origin/main before the final push.
- AGENTS.md's own "Last verified" header is re-verified and updated alongside CLAUDE.md, with the same guard.
- WS-I4 GitHub sync writes documents.last_modified_at from the file's last commit date; the context header says "modified YYYY-MM-DD" for a source modification date, "ingested YYYY-MM-DD" when only created_at is known, and "as of unknown" otherwise; a unit test proves a created_at fallback is never labelled "modified" (owner decision P4).
- Migration 175 re-applies statement_timeout='30s' on search_chunks_hybrid and is added to the reshape-drop-first guard's list.
- New workstream WS-I5b before WS-I6: extract a headless handleInboundMessage() from app/api/chat/route.ts in its own commits, with parity tests proving the chat route's behaviour is unchanged; if it cannot be extracted cleanly the bridges stop there (owner decision P3).
- Slack and Linear events act as the linked AgenTeam human (requester id and that user's role carried through dispatch and cancel), never as an unattributed service-role action (cross-model objection, accepted).
- Bridge events are durable: the ledger row is written and the work enqueued before the ack; the reply is sent once from the task notifier path, keyed on the ledger row (cross-model objection, accepted).
- Every new credential column is wired through store_encrypted_key/get_decrypted_key whitelists, CREDENTIAL_COLUMNS, the servers.ts key lists and the setup/keys route table, with a parity test; "not readable" is tested as: non-owner cannot read, decrypt RPC not executable by authenticated/anon.
- WS-I3 support routing is tested through what changes: the Amber entry in docs/agent-boundaries.md (owner-approved edit), the regenerated config/agent-boundaries.ts, Marcus's routing prompt, and the Amber -> Rachel (CTO intake) bug escalation; no stub-only E2E (owner decision P5).
- WS-I5 job cursors advance only after the ledger/side-effect write is committed, with a test for a crash between side effect and cursor update (cross-model objection, accepted).
- WS-I10 Phase 0 records whether the sandbox holds any secret and how the tested tree is bound to the pushed tree (cross-model objection, accepted).

### Part II plan additions (frozen text)
- tests/version-docs.test.mjs CURRENT is bumped with each release (0.9.0, 0.9.1, 0.10.0).
- prove.* options reach forge-auto.js through the same config-agent path as qa (forge-auto.js cannot read .a5c/forge.json), plus args.
- A proof test must state the assertion tied to the finding, its control must pass at the base commit, and generated tests run isolated from the host (cross-model objection, accepted).
- Benchmark runs execute untrusted repo code only inside an isolated container with a scoped API key; this exception to rule 7 is put to the owner at the budget breakpoint (cross-model objection, accepted).
- Benchmark analysis bootstraps at the task level, randomises arm order, and validates frozen hidden tests (each fails at the parent and passes at the merged PR) before any run (cross-model objection, accepted).
- WS-II3 steps 1, 3 and 4 (comparison, babysitter prerequisite up front, directory checklist) ship as 0.9.1 without benchmark numbers; only the README benchmark sentence waits for published results (owner decision P5).
