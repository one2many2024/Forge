# audit-gap-closure: owner decisions (2026-12-13)

These win over the spec where they differ.

- Scope: this session runs both parts, Part I (AgenTeam) then Part II (Forge), each with its own branch and PR.
- P1 (cut to customer-needed connectors): REJECTED. Build every workstream.
- P2 (split Part I into several PRs): REJECTED. One branch and one PR per repo, as the spec says.
- P3 (extract a headless handleInboundMessage() from the chat route before the bridges): ACCEPTED. New WS-I5b before WS-I6, with parity tests; if it cannot be extracted cleanly the bridges stop there.
- P4 (as-of labelling): ACCEPTED, "both". GitHub sync writes last_modified_at from the last commit date; the header says "modified" vs "ingested" vs "as of unknown"; a test pins that created_at is never labelled "modified".
- P5: ACCEPTED, both parts. WS-I3 tests what changes (boundaries doc, generated config, Marcus's routing prompt, Amber -> Rachel escalation) instead of a stub-only E2E. Forge WS-II3 steps 1, 3 and 4 ship as 0.9.1 now; only the README benchmark sentence waits.
- docs/agent-boundaries.md edit for Amber (support triage; bugs via Rachel's CTO intake; billing to Felix), then regenerate config/agent-boundaries.ts: APPROVED in this PR; the diff is shown at final sign-off.
- Cross-model plan objections (OpenAI API, 8): 7 accepted and frozen as plan requirements; migration renumbering accepted in part (branch-only renumbering is safe because nothing is applied before merge; the pre-push re-check stays).

## 2026-12-14: CI cadence (owner)

- No CI run per workstream (this overrides spec rule 5.3–5.4). Each workstream still runs its full local gate (unit, lint, typecheck:ci, its own Supabase/E2E tests) and pushes the feature branch.
- CI runs once at the end of each part, on the PR head, with fix rounds only if it is red.
- Then once more on `main` after the merge and the migration apply.
- WS-I1 to WS-I3 ran per-workstream CI (green). WS-I4's run (49261877243) was cancelled under this decision.
