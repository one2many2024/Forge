// Item 4 (flow wiring), text half: the commands/build.md Preview QA block and the ship.md sentence.
// Contract: a block between `<!-- forge-qa:start -->` / `<!-- forge-qa:end -->` sits right after the
// Evidence-task bullet; removing it yields exactly the 0.7.0 build.md. ship.md gets one sentence on
// draft -> QA -> ready in its "Runs unattended" bullet and no new args (owner decision G2).
//
// @mutation-verified
//   Each mutation was applied, this file was run, and the file restored (all 10 pass again):
//   - Moved the marked block above the Evidence-task bullet in build.md: the "block removed
//     equals 0.7.0", "0.7.0 Evidence and PR bullets verbatim" and "right after the Evidence-task
//     bullet" tests failed.
//   - Replaced "run `gh pr ready` only" with "mark it ready only": "R7: gh pr ready happens after
//     sign-off…" failed.
//   - Changed "refute` only from the Verify step" to "refute` from the Resolve step": "R3: refute
//     is only called from Verify…" failed.
//   - Added "Extra line." just above the start marker: "R1: build.md with the forge-qa block
//     removed equals the 0.7.0 build.md" failed.
//   - Deleted the draft -> QA -> ready sentence from ship.md's "Runs unattended" bullet: "R1:
//     ship.md describes draft -> QA -> ready…" failed.
//
// @mutation-verified (0.9.0, 2026-12-16, Windows, after the forge-prove block was added and the R1 parity test learned
//   to strip it): a line added to build.md outside both marked blocks made "R1: build.md with the
//   forge-qa block removed equals the 0.7.0 build.md" fail; the same line inside the forge-prove block
//   (the control) left the file green. Restored; 10/10 pass.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { withPluginRootEdits } from './helpers/plugin-root-parity.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const BASE_SHA = '3e02168'
const START = '<!-- forge-qa:start -->'
const END = '<!-- forge-qa:end -->'
const BUILD = read('commands/build.md')
const SHIP = read('commands/ship.md')

// Disclosed (0.10.0 plugin-root fix): the old build.md gets exactly the plugin-root edits (helper paths, the
// removed copy steps, the --check-helpers gate line; tests/helpers/plugin-root-parity.mjs) before the comparison.
function baseFile(p) {
  let text
  try {
    text = execFileSync('git', ['show', `${BASE_SHA}:${p}`], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).replace(/\r\n/g, '\n')
  } catch { return null }
  return p === 'commands/build.md' ? withPluginRootEdits(text) : text
}
function qaBlock() {
  const s = BUILD.indexOf(START), e = BUILD.indexOf(END)
  assert.ok(s >= 0 && e > s, 'build.md has the forge-qa:start / forge-qa:end markers, in that order')
  assert.equal(BUILD.split(START).length, 2, 'exactly one start marker')
  assert.equal(BUILD.split(END).length, 2, 'exactly one end marker')
  return { s, e: e + END.length, text: BUILD.slice(s, e + END.length) }
}
const lineWith = (text, re) => text.split('\n').filter((l) => re.test(l))

// 0.9.0 adds a second marked block (the Prove step, tests/build-prove.test.mjs). It is removed the
// same way before the comparison, so everything outside BOTH blocks must still equal 0.7.0.
const PROVE_START = '<!-- forge-prove:start -->'
const PROVE_END = '<!-- forge-prove:end -->'
function withoutProveBlock(text) {
  const s = text.indexOf(PROVE_START), e = text.indexOf(PROVE_END)
  if (s < 0 && e < 0) return text
  assert.ok(s >= 0 && e > s, 'the forge-prove markers are both present, in order')
  return text.slice(0, s) + text.slice(e + PROVE_END.length).replace(/^\n/, '')
}

test('R1: build.md with the forge-qa block removed equals the 0.7.0 build.md', (t) => {
  const old = baseFile('commands/build.md')
  if (!old) return t.skip(`git show ${BASE_SHA}:commands/build.md unavailable`)
  const doc = withoutProveBlock(BUILD)
  const s = doc.indexOf(START), e = doc.indexOf(END) + END.length
  assert.ok(s >= 0 && e > s, 'the forge-qa markers are present, in order')
  const variants = [
    doc.slice(0, s) + doc.slice(e).replace(/^\n/, ''),   // block + its trailing newline
    doc.slice(0, s).replace(/\n$/, '') + doc.slice(e),   // block + its leading newline
    (doc.slice(0, s) + doc.slice(e)).replace(/\n{3,}/g, '\n\n'), // block + one surplus blank line
  ]
  assert.ok(variants.some((v) => v === old), 'removing the marked block must give exactly the 0.7.0 file')
})

test('R1: build.md still contains the 0.7.0 Evidence and PR bullets verbatim', (t) => {
  const old = baseFile('commands/build.md')
  if (!old) return t.skip(`git show ${BASE_SHA}:commands/build.md unavailable`)
  const bullet = (text, startRe) => {
    const i = text.search(startRe)
    assert.ok(i >= 0, `${startRe} found`)
    const rest = text.slice(i + 1)
    const j = rest.search(/\n- \*\*|\n\n## /)
    return text.slice(i, j < 0 ? undefined : i + 1 + j)
  }
  for (const re of [/- \*\*Evidence task/, /- \*\*Commit per step, push the named branch only/]) {
    assert.ok(BUILD.includes(bullet(old, re)), `0.7.0 bullet ${re} is intact`)
  }
})

test('R1: the block says to ignore it when QA is disabled, so the 0.7.0 order is unchanged', () => {
  const { text } = qaBlock()
  assert.match(text, /forge-qa\.mjs config/)
  assert.match(text, /enabled/)
  assert.match(text, /ignore this block/i)
  assert.match(text, /0\.7\.0/)
})

test('R2: the block sits right after the Evidence-task bullet and before the commit/PR bullet', () => {
  const { s } = qaBlock()
  const ev = BUILD.indexOf('forge-evidence.mjs --base <base> --branch <working branch>')
  const pr = BUILD.indexOf('**Commit per step, push the named branch only')
  assert.ok(ev >= 0 && pr >= 0)
  assert.ok(s > ev && s < pr, 'block between the Evidence-task bullet and the commit/PR bullet')
  assert.ok(!BUILD.slice(ev, s).includes('\n- **'), 'no other bullet between the evidence bullet and the block')
})

test('R2: QA enabled — push and open the DRAFT PR right after the evidence task', () => {
  const { text } = qaBlock()
  assert.match(text, /push/i)
  assert.match(text, /draft PR/i)
  assert.match(text, /right after the evidence task/i)
  assert.ok(text.search(/\bVerify\b/) > text.search(/draft PR/i), "the Verify step follows the draft PR")
})

test('R3: refute is only called from Verify; QA gets at most one re-run', () => {
  const { text } = qaBlock()
  const refuteLines = lineWith(text, /refute/i)
  assert.ok(refuteLines.length >= 1, 'the block explains refutation')
  assert.ok(refuteLines.some((l) => /forge-qa\.mjs refute/.test(l) && /Verify/.test(l) && /only/i.test(l)), 'refute is tied to the Verify step with the word only')
  assert.match(text, /at most one re-?run|re-?run[^\n]*\bonce\b/i)
  assert.match(text, /Resolve/)
})

test('R7: verify-head gates ready; evidence and QA tables are shown together at the final sign-off', () => {
  const { text } = qaBlock()
  assert.match(text, /forge-qa\.mjs verify-head/)
  const table = lineWith(text, /forge-qa\.mjs table/)
  assert.ok(table.length >= 1, 'the block runs forge-qa.mjs table')
  assert.ok(table.some((l) => /sign-off/i.test(l) && /evidence/i.test(l)), 'the QA table is shown with the evidence table at the final sign-off')
  assert.match(text, /re-?run[^\n]*evidence|evidence[^\n]*re-?run/i)
})

test('R7: gh pr ready happens after sign-off, only with a green gate and verify-head ok', () => {
  const { text } = qaBlock()
  const ready = lineWith(text, /gh pr ready/)
  assert.ok(ready.length >= 1, 'the block names gh pr ready')
  assert.ok(ready.some((l) => /after[^\n]*sign-off|sign-off[^\n]*before/i.test(l)), 'ready comes after the sign-off')
  assert.ok(ready.some((l) => /green/i.test(l) && /verify-head/.test(l)), 'ready needs a green gate and verify-head ok')
  assert.ok(text.indexOf('gh pr ready') > text.search(/sign-off/i), 'ready is described after the sign-off')
  assert.match(text, /draft/i)
})

test('R1: ship.md describes draft -> QA -> ready in its "Runs unattended" bullet and passes no new args', () => {
  const i = SHIP.indexOf('- **Runs unattended to a PR.**')
  assert.ok(i >= 0, 'the Runs unattended bullet exists')
  const rest = SHIP.slice(i + 1)
  const j = rest.search(/\n- \*\*/)
  const bullet = SHIP.slice(i, j < 0 ? undefined : i + 1 + j)
  const d = bullet.search(/draft/i), q = bullet.search(/QA/), r = bullet.search(/ready/i)
  assert.ok(d >= 0 && q >= 0 && r >= 0, 'bullet mentions draft, QA and ready')
  assert.ok(d < q && q < r, 'in the order draft -> QA -> ready')
  assert.ok(!/args\.qa|\bqa\s*[:=]\s*(true|false)/i.test(SHIP), 'ship.md passes no qa arg (G2)')
})

test('R1: forge-auto.js runs qa:config before ship and treats null/ok/throw as disabled (G2)', () => {
  const src = read('workflows/forge-auto.js')
  const cfg = src.indexOf("label: 'qa:config'")
  const ship = src.indexOf("label: 'ship'")
  assert.ok(cfg >= 0, "forge-auto.js has a 'qa:config' agent")
  assert.ok(cfg < ship, 'qa:config is spawned before the ship agent')
  assert.match(src, /enabled\s*===\s*true/, 'only a literal true enables QA')
  assert.match(src, /catch/, 'a failed config agent is caught')
})
