// Parity helpers for the plugin-root change (0.10.0, "helpers run from the plugin").
//
// Several tests pin that, with a feature off, the Workflow's prompts and commands/build.md equal an
// older release byte for byte (0.7.0 for QA, 0.8.0 for Prove, 0.9.1 for bench mode). The plugin-root
// fix deliberately changes text in every release's path: helper commands now name
// "<plugin root>"/scripts/… instead of scripts/…, the "copy it into the repo first" notes are gone,
// and the fast gate also runs `forge-scope.sh --check-helpers`. These helpers apply exactly those
// edits and nothing else, so every other byte is still compared. DISCLOSED test change: the parity
// tests call them; their assertions are otherwise unchanged.
//
// @mutation-verified (2026-12-18, Windows; each applied alone, the parity tests run, restored)
// - unplugPrompt made the identity: the R17 parity tests in forge-auto-prove.test.mjs failed (the edits are needed).
// - an unrelated gate word changed in forge-auto.js ("PASS/failing-excerpt" -> "PASS or failing-excerpt"): the
//   R17, R1 (QA disabled) and R39 parity tests still failed, so the normalisation hides only the plugin-root edits.
// - an unrelated build.md word changed ("emits only `PASS`" -> "prints only `PASS`"): "R1: build.md with the
//   forge-qa block removed equals the 0.7.0 build.md" still failed.

// Workflow prompts: maps both the old and the new form onto one canonical text.
export function unplugPrompt(p) {
  return String(p)
    .replace(/"[^"\n]*"\/scripts\//g, 'scripts/')
    .replace(/ \(copy [^)]*? first if absent\)/g, '')
    .replace(/ If the repo has no scripts\/forge-qa\.mjs, run this plugin's copy with `--cwd <repo root>` instead \(copy and commit nothing yet\)\./g, '')
    .replace(/ Before the push, copy scripts\/forge-qa\*\.mjs from this plugin into the repo's scripts\/ if absent and commit them\./g, '')
    .replace(/, unit tests, and forge-helpers = `bash scripts\/forge-scope\.sh --check-helpers [^`]+` \(red when the branch adds Forge's own helper scripts: delete them, never commit them\)\./g, ', and unit tests.')
    .replace(/each via `bash scripts\/gate-summary\.sh`/g, 'each via gate-summary.sh')
}

// commands/build.md outside the forge-prove / forge-qa blocks: [text before, text after], applied to
// the old release's file. Generated from the diff of this change and checked by hand.
export const BUILD_MD_EDITS = [
  ["`node \"<this plugin>/scripts/forge-agents-check.mjs\"`. It prints one ⚠️ line per user or project",
   "`node \"${CLAUDE_PLUGIN_ROOT}\"/scripts/forge-agents-check.mjs`. It prints one ⚠️ line per user or project"],
  ["  record *where* each proof lives (`.a5c/forge/evidence.json`), and `scripts/forge-evidence.mjs`",
   "  record *where* each proof lives (`.a5c/forge/evidence.json`), and `forge-evidence.mjs`"],
  ["   **`scripts/forge-scope.sh` precompute** task (changed-file set + `TOUCHES_*` flags) feeding",
   "   **`forge-scope.sh` precompute** task (changed-file set + `TOUCHES_*` flags) feeding"],
  ["   through `scripts/gate-summary.sh`** (pass / failing-excerpt only); a final sign-off\n   breakpoint; commit/push/PR-never-merge + migration comment. Copy the helper scripts from\n   this plugin into the repo's `scripts/` on first use so the arc calls committed, portable\n   copies — `forge-scope.sh` + `gate-summary.sh` for the process's own tasks,\n   `forge-codex-review.mjs` + its two `forge-codex-review.schema.*.json` files for the optional",
   "   through `gate-summary.sh`** (pass / failing-excerpt only); a final sign-off\n   breakpoint; commit/push/PR-never-merge + migration comment. Forge's helpers run from this\n   plugin, with the repo as the working directory:\n   `node \"${CLAUDE_PLUGIN_ROOT}\"/scripts/<helper>.mjs` or `bash \"${CLAUDE_PLUGIN_ROOT}\"/scripts/<helper>.sh`\n   — `forge-scope.sh` + `gate-summary.sh` for the process's own tasks, `forge-codex-review.mjs` (its two schema files sit next to it) for the optional"],
  ["   section, and `forge-summary.mjs` for the closing run-summary (Phase D).",
   "   section, `forge-prove.mjs`, `forge-qa.mjs`, and `forge-summary.mjs` for the closing\n   run-summary (Phase D). They are never put in the repo, and a copy the repo already holds is\n   never run: the process tasks name the plugin's path. The fast gate fails if the branch adds one."],
  ["   to a temp file and run `node scripts/forge-codex-review.mjs --mode plan --plan-file <file>`. It",
   "   to a temp file and run `node \"${CLAUDE_PLUGIN_ROOT}\"/scripts/forge-codex-review.mjs --mode plan --plan-file <file>`. It"],
  ["   node scripts/forge-evidence.mjs freeze --base <base> --prompt-file <task file> [--plan-file <plan additions>]",
   "   node \"${CLAUDE_PLUGIN_ROOT}\"/scripts/forge-evidence.mjs freeze --base <base> --prompt-file <task file> [--plan-file <plan additions>]"],
  ["  First compute the scope **once** by running the forge helper `scripts/forge-scope.sh`\n  (shipped with this plugin — copy it into the target repo's `scripts/` on first use so the\n  process calls the committed, portable copy). It emits the changed-file set plus five diff",
   "  First compute the scope **once** by running the forge helper\n  `bash \"${CLAUDE_PLUGIN_ROOT}\"/scripts/forge-scope.sh <base>` (it runs from this plugin, never\n  from the repo). It emits the changed-file set plus five diff"],
  ["  gate through the forge helper `scripts/gate-summary.sh \"<label>\" \"<command>\"` (shipped with\n  this plugin — copy into the target repo's `scripts/` on first use) which emits only `PASS` or",
   "  gate through the forge helper `bash \"${CLAUDE_PLUGIN_ROOT}\"/scripts/gate-summary.sh \"<label>\" \"<command>\"`\n  (from this plugin) which emits only `PASS` or"],
  ["  output surfaces only for a gate that actually fails.",
   "  output surfaces only for a gate that actually fails. The fast gate also runs\n  `bash \"${CLAUDE_PLUGIN_ROOT}\"/scripts/forge-scope.sh --check-helpers <base>`, which fails when\n  the branch adds Forge's own helper scripts to the repo: delete them, never commit them."],
  ["  `node scripts/forge-evidence.mjs --base <base> --branch <working branch>`. It re-runs every",
   "  `node \"${CLAUDE_PLUGIN_ROOT}\"/scripts/forge-evidence.mjs --base <base> --branch <working branch>`. It re-runs every"],
  ["node scripts/forge-summary.mjs --base <baseBranch>",
   "node \"${CLAUDE_PLUGIN_ROOT}\"/scripts/forge-summary.mjs --base <baseBranch>"],
  ["(`scripts/forge-summary.mjs` was copied into the repo in Phase A; if it is missing, run it from\nthis plugin's `scripts/` directory instead. Pass the same `--base` used for the diff.) It reads",
   "(It runs from this plugin, like every Forge helper. Pass the same `--base` used for the diff.) It reads"]
]
export function withPluginRootEdits(oldBuildMd) {
  let s = oldBuildMd
  for (const [from, to] of BUILD_MD_EDITS) {
    if (!s.includes(from)) throw new Error(`plugin-root edit not found in the old build.md: ${from.slice(0, 80)}`)
    s = s.replace(from, to)
  }
  return s
}
