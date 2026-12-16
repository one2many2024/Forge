# Forge compared with the official Anthropic plugins

What six plugins in [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official)
do and do not do, next to Forge. Every claim cites the file it comes from as `path@2495147`, read at
commit `2495147df4e7bba2ecf3365c8ddd2a5e0e3bf7c5` (2026-12-15). Line numbers follow `:L`. Nothing here is
from memory or from a plugin's one-line description alone. The repository is Apache-2.0
(`LICENSE@2495147`); each plugin carries its own `LICENSE`, listed below. This is a summary in our own
words: no text was copied, and none of the repository's scripts, hooks or plugins were run.

The capabilities are the ones Forge is built around. "—" means the plugin's own files show no such
step; "partial" says what part exists.

## Summary

| Plugin | Plan gate | TDD | Review battery | Proven findings | Full gate | Evidence per requirement | Do-not-merge PR | Preview QA | Gap audit | Run summary | Source |
|---|---|---|---|---|---|---|---|---|---|---|---|
| code-review | — | — | yes, four agents plus a validator per issue | — (validated by subagents, no failing test) | — (told not to run the linter) | — | — (comments only) | — | — | — | `plugins/code-review/commands/code-review.md@2495147` |
| pr-review-toolkit | — | — | yes, six specialist agents | — | — | — | — | — | — | — | `plugins/pr-review-toolkit/commands/review-pr.md@2495147` |
| feature-dev | yes (design choice, then explicit approval) | — | partial (three code-reviewer agents of one type) | — | — | — | — | — | — | partial (what was built, no cost) | `plugins/feature-dev/commands/feature-dev.md@2495147` |
| claude-security | partial (scope and cost confirmed, no code plan) | — | yes (verifier panels) | partial (verifiers reason from code; the patch flow runs existing tests) | partial (patch flow only) | — | — (never opens a PR) | — | — | — | `plugins/claude-security/README.md@2495147` |
| security-guidance | — | — | partial (one reviewer per layer) | — | — | — | — | — | — | partial (cost in a debug log) | `plugins/security-guidance/README.md@2495147` |
| ralph-loop | — | partial (advice on writing the prompt) | — | — | — (only what the prompt asks for) | — | — | — | — | — | `plugins/ralph-loop/README.md@2495147` |

Forge itself is compared in the README's "How Forge differs" table, next to these six.

None of the six opens a pull request (marked do-not-merge or otherwise), runs a preview or browser
check, grades evidence per requirement, or audits the result against the original task (summary of the
six sections below).

## code-review

- Does: one `/code-review` command reviews an open PR. A first agent stops on a closed, draft, trivial
  or already-reviewed PR (`plugins/code-review/commands/code-review.md@2495147:L15-21`). Four agents
  then review in parallel, two for CLAUDE.md compliance and two for bugs (`…:L31-40`), and every flagged
  issue is re-checked by its own validation subagent (`…:L56-58`). Output goes to the terminal, or to
  inline PR comments with `--comment` (`…:L60-72`).
- Does not: run the linter or tests (it tells agents not to run the linter, `…:L85`), write a test that
  proves a finding, open or change a PR beyond comments, plan or implement anything.
- Note: its README still describes a 0–100 confidence score with an 80 threshold
  (`plugins/code-review/README.md@2495147:L23-24`); the command file uses validation subagents instead.
- License: Apache-2.0 (`plugins/code-review/LICENSE@2495147`).

## pr-review-toolkit

- Does: ships six specialist agents for comments, tests, silent failures, type design, general review and
  simplification (`plugins/pr-review-toolkit/README.md@2495147:L7-138`). `/review-pr [aspects]` picks the
  ones that fit the changed files, runs them one after another or in parallel on request, and groups the
  results into Critical, Important and Suggestions (`plugins/pr-review-toolkit/commands/review-pr.md@2495147:L35-88`).
- Does not: write tests first (its test agent reviews existing tests), run a build or the suite (the
  README points to a separate build validator, `plugins/pr-review-toolkit/README.md@2495147:L286`), prove
  findings, plan, implement or open a PR.
- License: the `LICENSE` file is Apache-2.0 (`plugins/pr-review-toolkit/LICENSE@2495147`), while the README
  says MIT (`plugins/pr-review-toolkit/README.md@2495147:L303-305`).

## feature-dev

- Does: `/feature-dev` runs seven phases: discovery, parallel code explorers, clarifying questions that
  wait for answers, two or three architecture designs with a recommendation for the user to choose,
  implementation only after explicit approval, review and a summary
  (`plugins/feature-dev/commands/feature-dev.md@2495147:L20-123`; the gates at `…:L61-67`, `…:L78-81`,
  `…:L89-92`). Review launches three `code-reviewer` agents with different focuses (`…:L106`).
- Does not: write tests first, run a quality gate, prove findings, record evidence per requirement, open
  a PR, check a preview, or report cost; its closing summary lists what was built, the decisions and
  the files touched (`…:L113-123`), which is not an audit against the task.
- License: Apache-2.0 (`plugins/feature-dev/LICENSE@2495147`).

## claude-security

- Does: works through skills and about seventeen agents, with no `commands/` folder; its jobs are a full
  scan, a scan of changes, triage of existing findings and suggested patches
  (`plugins/claude-security/README.md@2495147:L50-57`). Every candidate finding goes to independent
  verifiers whose job is to disprove it (`…:L124-128`). Results come as Markdown, JSONL, SARIF and a
  revision stamp (`…:L109-116`), and it can run as a merge-blocking GitHub check
  (`plugins/claude-security/CI.md@2495147:L31`).
- Does not: write a reproduction test per finding (verifiers reason from the code; the patch verifier runs
  the project's existing tests, `plugins/claude-security/skills/claude-security/jobs/suggest-patches.md@2495147:L76`),
  commit, push or open a PR (`plugins/claude-security/skills/claude-security/SKILL.md@2495147:L52`), or plan
  code; the user confirms scope and cost before a scan (`plugins/claude-security/README.md@2495147:L59`).
- License: proprietary, internal use only, no redistribution (`plugins/claude-security/LICENSE@2495147:L1-23`).

## security-guidance

- Does: three hook-driven layers: pattern warnings on edits and writes, an LLM review of the diff when a
  turn ends, and an agentic review on `git commit` (`plugins/security-guidance/README.md@2495147:L8-12`),
  plus a local scan of commits for live keys (`…:L14`). Each review writes a usage line with an estimated
  cost to a debug log (`…:L164-174`).
- Does not: plan, write tests, prove findings, run a quality gate, open a PR or check a preview; each
  layer is one reviewer, with an optional second call (`…:L106`).
- License: Apache-2.0 (`plugins/security-guidance/LICENSE@2495147`).

## ralph-loop

- Does: a Stop hook keeps the session from ending and feeds the same prompt back each time
  (`plugins/ralph-loop/README.md@2495147:L13-27`; `plugins/ralph-loop/hooks/hooks.json@2495147:L4-9`),
  until `--max-iterations` or an exact completion phrase (`plugins/ralph-loop/README.md@2495147:L59-61`);
  `/cancel-ralph` deletes the loop's state file (`plugins/ralph-loop/commands/cancel-ralph.md@2495147:L9-18`).
- Does not: review, gate or open a PR; test-first work appears only as advice on writing the prompt
  (`plugins/ralph-loop/README.md@2495147:L107-117`), and any check is whatever the prompt asks for.
- License: Apache-2.0 (`plugins/ralph-loop/LICENSE@2495147`).

## How this was produced

The repository was cloned without a checkout into a directory outside Forge and pinned at the SHA above;
files were read with `git show 2495147:<path>` only. Re-check before quoting any of this after that
commit: the plugins change often.
