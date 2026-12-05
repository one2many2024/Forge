// Review follow-up for item 5 of Forge 0.8.0 (version and docs). The README skip-reason table
// claimed to be complete while missing five reasons the code prints, and the hand-kept
// SKIP_REASONS list in version-docs-qa.test.mjs had the same gaps. This file takes the reasons
// from the SOURCE instead, so a new skip reason without a docs row fails here. Text-contract
// tests over shipped files; zero dependencies; CRLF-normalised reads. Names start with "R8: ".
//
// How a skip reason is found (mechanical, no hand-kept list). A "literal" is a '…', "…" or `…`
// string. In scripts/forge-qa-{resolve,run,config}.mjs and scripts/forge-qa.mjs:
//   S1  skip(<sha expr>, LIT                      resolve's / the CLI's skip(sha, reason)
//   S2  skipWith(LIT   and   new RunSkip(LIT       run's skip helpers
//   S3  status: 'skipped', reason: LIT            runQa's skipped answers
//   S4  const <NAME>_REASON = LIT                 shared reason constants
//   S5  { error: LIT                              expandTemplate errors (resolve skips with them)
//   S6  const reason = LIT                        the CLI's unexpected-error reason
//   S7  return LIT / ? LIT / : LIT  inside a function named *Problem, *SkipReason, *Skip or
//       staleReason (runInputProblem, bindingProblem, launchSkipReason, firstRowSkip, staleReason)
//   S8  in scripts/forge-qa-evidence.mjs (what the evidence table, summary and `table` print
//       when there is no usable result): const <NAME> = LIT, skip(LIT and oneLine(…) || LIT
// In workflows/forge-auto.js:
//   W1  , LIT / ? LIT / : LIT  on a line calling qaSettle(   the workflow skip ('branch unknown')
//   W2  aborted ? LIT                             the ceiling ('agent/budget ceiling')
//   W3  new Error(LIT  in qaFail                  'QA agent <label> failed'
//   W4  || LIT / ? LIT / : LIT / b.push(LIT  inside qaPass (up to `if (skip)`) and qaSettle's
//       skip branches (from `const failed` to its last `} else {`, the ran-pass blockers excluded)
// Each literal is reduced to its static head (the text before the first ${…}, trimmed); a head
// shorter than 8 characters falls back to the longest static segment; anything still shorter than
// 8 characters ('ran', 'skipped', 'not run') is not a reason and is dropped. Each fragment must
// appear in the README's skip-reason block (from "**Skip reasons.**" up to the next paragraph
// that is not part of the reason lists, "Playwright comes from the target repo").
//
// @mutation-verified (2026-12-05, Windows). Each mutation applied alone, this file run, restored;
// after all six the file passes 6/6 again.
// - README: the `browser launch failed: <first line of the error>` row deleted: "R8: every skip
//   reason literal in the QA scripts appears in the README skip-reason block" failed. Restored: passed.
// - README: the `branch unknown` row deleted: "R8: every workflow-decided skip reason in
//   forge-auto.js appears in the README skip-reason block" and "R8: the README says the
//   workflow-decided skips keep the PR draft" failed. Restored: passed.
// - S1's pattern changed to `\bskipX\(`: "R8: the extractor finds the reasons the review named"
//   failed (no reason starting "head SHA unknown"). Restored: passed.
// - Added `if (globalThis.__x) return skipWith('a brand new skip reason')` to cmdRun in
//   forge-qa-run.mjs: the README scripts test and the help/CHANGELOG test failed. Restored: passed.
// - help.md: the `browser launch failed:` line deleted: "R8: help.md and the CHANGELOG 0.8.0 list
//   every extracted skip reason too" failed. Restored: passed.
// - README: the tip's guarded command replaced by `git diff --quiet HEAD^ HEAD`: "R8: the Ignored
//   Build Step tip never skips production and diffs against the last deployed commit" failed.
//   Restored: passed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

const LIT = String.raw`('(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|` + '`' + String.raw`(?:[^` + '`' + String.raw`\\]|\\.)*` + '`)'
const MIN = 8

// Body of `function name(` (or `const name = (…) =>` on one line) up to the next top-level `}`.
function bodiesOf(src, nameRe) {
  const out = []
  const re = new RegExp(String.raw`^(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(`, 'gm')
  for (let m; (m = re.exec(src));) {
    if (!nameRe.test(m[1])) continue
    const end = src.indexOf('\n}', m.index)
    out.push(src.slice(m.index, end < 0 ? src.length : end))
  }
  return out
}

function literals(text, prefix) {
  const re = new RegExp(prefix + String.raw`\s*` + LIT, 'g')
  const out = []
  for (let m; (m = re.exec(text));) out.push(m[1].slice(1, -1))
  return out
}

// Static head, or the longest static segment, or null when nothing is long enough.
function fragment(lit) {
  const [head, ...rest] = lit.split('${')
  const parts = [head, ...rest.map((p) => (p.includes('}') ? p.slice(p.indexOf('}') + 1) : ''))].map((p) => p.trim())
  if (parts[0].length >= MIN) return parts[0]
  const longest = parts.reduce((a, b) => (b.length > a.length ? b : a), '')
  return longest.length >= MIN ? longest : null
}

const uniq = (xs) => [...new Set(xs.map(fragment).filter(Boolean))]

function scriptReasons() {
  const files = ['scripts/forge-qa-resolve.mjs', 'scripts/forge-qa-run.mjs', 'scripts/forge-qa-config.mjs', 'scripts/forge-qa.mjs']
  const out = []
  for (const f of files) {
    const src = read(f)
    out.push(...literals(src, String.raw`\bskip\([^,()]*,`))                          // S1
    out.push(...literals(src, String.raw`\bskipWith\(`), ...literals(src, String.raw`\bnew RunSkip\(`)) // S2
    out.push(...literals(src, String.raw`status:\s*'skipped',\s*reason:`))            // S3
    out.push(...literals(src, String.raw`\bconst\s+\w*_REASON\s*=`))                  // S4
    out.push(...literals(src, String.raw`\{\s*error:`))                               // S5
    out.push(...literals(src, String.raw`\bconst\s+reason\s*=`))                      // S6
    for (const body of bodiesOf(src, /(Problem|SkipReason|Skip|^staleReason)$/)) {
      out.push(...literals(body, String.raw`(?:\breturn|(?<!\?)\?(?!\?)|:)`))          // S7
    }
  }
  const ev = read('scripts/forge-qa-evidence.mjs')                                  // S8
  out.push(...literals(ev, String.raw`(?:^|\n)const\s+[A-Z_]+\s*=`))
  out.push(...literals(ev, String.raw`\bskip\(`), ...literals(ev, String.raw`\boneLine\([^)]*\)\s*\|\|`))
  return uniq(out)
}

function workflowReasons() {
  const src = read('workflows/forge-auto.js')
  const out = []
  for (const call of src.match(/[^\n]*\bqaSettle\([^\n]*/g) || []) {                 // W1
    if (!/^\s*function\b/.test(call)) out.push(...literals(call, String.raw`(?:,|(?<!\?)\?(?!\?)|:)`))
  }
  out.push(...literals(src, String.raw`\baborted\s*\?`))                               // W2
  const qaFail = src.slice(src.indexOf('const qaFail'), src.indexOf('\n', src.indexOf('const qaFail')))
  out.push(...literals(qaFail, String.raw`\bnew Error\(`))                             // W3
  const pass = bodiesOf(src, /^qaPass$/).map((b) => b.slice(0, b.indexOf('if (skip)')))
  const settle = bodiesOf(src, /^qaSettle$/).map((b) => b.slice(b.indexOf('const failed'), b.lastIndexOf('} else {')))
  for (const body of [...pass, ...settle]) {
    out.push(...literals(body, String.raw`(?:\|\||(?<!\?)\?(?!\?)|:|\bb\.push\()`))    // W4
  }
  return uniq(out)
}

function skipBlock(doc) {
  const start = doc.indexOf('**Skip reasons.**')
  const end = doc.indexOf('Playwright comes from the target repo', start)
  return start < 0 || end < 0 ? null : doc.slice(start, end)
}

const README_BLOCK = skipBlock(read('README.md'))

test('R8: the extractor finds the reasons the review named (a broken pattern cannot pass silently)', () => {
  const all = [...scriptReasons(), ...workflowReasons()]
  for (const want of ['head SHA unknown', 'browser launch failed:', 'branch has no usable slug',
    'previewUrl is not a valid URL after substitution', 'routes file', 'no routes to visit',
    'preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET', 'branch unknown', 'agent/budget ceiling',
    'QA agent', 'QA re-run skipped after']) {
    assert.ok(all.some((r) => r.startsWith(want)), `extracted a reason starting ${JSON.stringify(want)}; got ${JSON.stringify(all)}`)
  }
})

test('R8: every skip reason literal in the QA scripts appears in the README skip-reason block', () => {
  assert.ok(README_BLOCK, 'README has a "**Skip reasons.**" block before "Playwright comes from the target repo"')
  const missing = scriptReasons().filter((r) => !README_BLOCK.includes(r))
  assert.deepEqual(missing, [], 'script skip reasons missing from the README skip-reason block')
})

test('R8: every workflow-decided skip reason in forge-auto.js appears in the README skip-reason block', () => {
  assert.ok(README_BLOCK, 'README has a "**Skip reasons.**" block')
  const missing = workflowReasons().filter((r) => !README_BLOCK.includes(r))
  assert.deepEqual(missing, [], 'workflow skip reasons missing from the README skip-reason block')
})

test('R8: help.md and the CHANGELOG 0.8.0 list every extracted skip reason too', () => {
  const help = read('commands/help.md'), cl = read('CHANGELOG.md')
  const blocks = {
    help: help.slice(help.indexOf('- **Skip reasons**'), help.indexOf('## What stays human')),
    CHANGELOG: cl.slice(cl.indexOf('**Every skip is'), cl.indexOf('- **New scripts:**')),
  }
  for (const [name, block] of Object.entries(blocks)) {
    assert.ok(block.length > 100, `${name} has a skip-reason block`)
    const missing = [...scriptReasons(), ...workflowReasons()].filter((r) => !block.includes(r))
    assert.deepEqual(missing, [], `${name}: skip reasons missing`)
  }
})

test('R8: the README says the workflow-decided skips keep the PR draft', () => {
  assert.ok(README_BLOCK)
  assert.match(README_BLOCK, /`branch unknown`[^\n]*stays draft/)
  assert.match(README_BLOCK, /`agent\/budget ceiling`[^\n]*stays draft/)
})

test('R8: the Ignored Build Step tip never skips production and diffs against the last deployed commit', () => {
  const docs = { README: read('README.md'), help: read('commands/help.md'), CHANGELOG: read('CHANGELOG.md') }
  for (const [name, doc] of Object.entries(docs)) {
    assert.ok(doc.includes('[ "$VERCEL_ENV" != production ] &&'), `${name}: the tip guards on VERCEL_ENV`)
    assert.ok(doc.includes('"${VERCEL_GIT_PREVIOUS_SHA:-HEAD^}" HEAD'), `${name}: the tip diffs against VERCEL_GIT_PREVIOUS_SHA`)
    assert.doesNotMatch(doc, /git diff --quiet HEAD\^ HEAD/, `${name}: no unguarded HEAD^ diff remains`)
    assert.match(doc, /Root Directory/, `${name}: the Root Directory caveat`)
  }
  assert.match(docs.README, /exit `0` skips the build[^]*exit `1` builds/, 'README states the exit-code semantics')
})
