# Directory submission checklist (Forge 0.10.0)

**Do not submit from here.** The owner submits Forge himself at
[claude.ai/directory/manage](https://claude.ai/directory/manage). This file prepares the submission and
records what was checked; nothing in this repository submits anything.

**The listing waits for a full benchmark run** (owner decision, 2026-12-17). Forge 0.10.0 publishes no
benchmark results: protocol v1 and its results are superseded, and protocol v2 is pre-registered but
not yet run (`docs/BENCHMARK.md`). The README comparison sentence and the directory listing come after
the full run. On 2026-12-18 the owner decided not to fund the full paired run, so both are **deferred
indefinitely**: nothing here is to be submitted until the owner decides otherwise.

Reference: [anthropics/claude-plugins-official](https://github.com/anthropics/claude-plugins-official) at
`2495147df4e7bba2ecf3365c8ddd2a5e0e3bf7c5` (2026-12-15), read with `git show` only. Its root README says
third-party plugins are submitted at claude.ai/directory/manage, that pull requests to that repository are
not monitored for this, and that its `marketplace.json` is being phased out for third-party plugins
(`README.md@2495147:L4`, `README.md@2495147:L10-12`, `README.md@2495147:L33`).

## Manifest and structure, checked against `plugins/example-plugin`

The example's manifest (`plugins/example-plugin/.claude-plugin/plugin.json@2495147`) has three keys:
`name`, `description` and `author` (`name`, `email`). It has no `version`. Other official plugins add
optional keys such as `version`, `homepage`, `license` and `keywords`. The root README marks
`.claude-plugin/plugin.json` as required and `README.md` as the documentation; everything else is
optional (`README.md@2495147:L41-51`).

| Check | Example plugin | Forge 0.10.0 | Result |
|---|---|---|---|
| `.claude-plugin/plugin.json` | present (`plugins/example-plugin/.claude-plugin/plugin.json@2495147`) | present | ✅ |
| `name` | `example-plugin` | `forge` | ✅ (see the slug search below) |
| `description` | one sentence | names the arc and the babysitter prerequisite | ✅ |
| `author` | `name` + `email` | `name` only | ⚠️ add `author.email` if the form asks for a contact (optional in the example's schema use) |
| `version` | absent | `0.10.0` | ✅ (optional; Forge needs it so `claude plugin update` sees a change) |
| `homepage`, `repository`, `license`, `keywords` | absent | present (`MIT`) | ✅ optional keys |
| `README.md` | present (`plugins/example-plugin/README.md@2495147`) | present | ✅ |
| `LICENSE` | present, Apache-2.0 (`plugins/example-plugin/LICENSE@2495147`) | present, MIT | ✅ (each plugin is licensed on its own, `README.md@2495147:L100-102`) |
| Commands | `commands/example-command.md`, called the legacy format; skills under `skills/<name>/SKILL.md` are preferred (`plugins/example-plugin/README.md@2495147:L25`, `plugins/example-plugin/README.md@2495147:L50`) | `commands/build.md`, `ship.md`, `help.md` | ⚠️ works as is; moving to skills is a later, separate change |
| Front matter | `description`, plus `argument-hint` for user-invoked entries (`plugins/example-plugin/README.md@2495147:L29-46`) | every command has `description`; `help.md` has `argument-hint` | ✅ |
| Agents, hooks, scripts | not in the example | `agents/` (nine reviewers), `hooks/hooks.json` (the destructive-command guard), `scripts/`, `workflows/` | ✅ allowed extension points |
| Marketplace file | the repository's `.claude-plugin/marketplace.json@2495147` (being phased out for third parties) | Forge ships its own `.claude-plugin/marketplace.json` for `claude plugin marketplace add one2many2024/Forge` | ✅ keep; the directory does not need it |

## License

Forge is MIT (`LICENSE`, `plugin.json` → `license: "MIT"`). It depends on, and does not bundle, the
separate babysitter plugin, which has its own authors and license. The method behind proven findings is
adapted from anthropics/claude-quickstarts (MIT) and credited in the README and CHANGELOG.

## `forge` slug collision search

Searched `.claude-plugin/marketplace.json@2495147` and the `external_plugins/` folder names at that commit:

- **Exact `forge`: no hit.**
- **Near hit: `forge-skills`**, by Atlassian, for Atlassian Forge apps
  (`.claude-plugin/marketplace.json@2495147:L1582`, source `https://github.com/atlassian/forge-skills.git`,
  `.claude-plugin/marketplace.json@2495147:L1586-1591`), and the old slug `atlassian-forge-skills` in that
  file's `renames` map (`.claude-plugin/marketplace.json@2495147:L17`).
- No folder under `external_plugins/` contains "forge".

Risk: users searching "Forge" may expect Atlassian Forge. The root README says a marketplace `name` is an
immutable slug and suggests `displayName` for the label (`README.md@2495147:L54-67`). Suggested display
name: **Forge — feature arc**. The directory's own registry cannot be searched from here, so the owner
confirms the slug is free on the submission form.

## Form text

The fields below are prepared for the form; match them to its actual field names when submitting.

- **Name:** Forge
- **Display name:** Forge — feature arc
- **Short description:** One command that ships a feature end to end: plan, test-first build, a review
  battery whose bug findings are proved with failing tests, a full gate, graded evidence and a
  do-not-merge pull request. Requires the babysitter plugin.
- **Long description:** Forge runs a full feature arc in Claude Code. `/forge:build` is interactive and
  pauses for a plan approval and a final sign-off; `/forge:ship` runs unattended through a Workflow
  engine. Each run audits what already exists, plans, freezes the requirements, implements test-first,
  reviews the diff with eight Claude reviewers and an optional cross-model lens, proves bug findings
  with failing tests before anyone fixes them, runs the repository's full gate, grades the evidence with
  a script rather than the agent, opens a pull request marked do-not-merge, and closes with a gap audit
  and a token and time summary. Merges and production migrations always stay with a human.
- **Category:** development
- **Repository:** https://github.com/one2many2024/Forge
- **License:** MIT
- **Install:** `claude plugin marketplace add a5c-ai/babysitter`, `claude plugin install --scope user babysitter@a5c.ai`, then `claude plugin marketplace add one2many2024/Forge` and `claude plugin install --scope user forge@forge`; restart Claude Code.
- **Prerequisites:** the babysitter plugin (for `/forge:build`); the `Workflow` tool (for `/forge:ship`).
- **Author:** Eli Gur (add a contact email if the form requires one).

## Before the owner submits

- [ ] A full protocol v2 run is published (the listing waits for it; deferred indefinitely, owner decision 2026-12-18: the full paired run is not funded).
- [ ] Confirm on the form that the `forge` slug is free there.
- [ ] Decide on `author.email` in `plugin.json`.
- [ ] Re-read this checklist against the form's current fields.
