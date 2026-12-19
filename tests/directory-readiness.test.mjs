// WS-II3a (0.9.1) — positioning and directory readiness, the parts that need no benchmark numbers
// (owner decision P5): the comparison with the official plugins, the babysitter prerequisite up
// front, the "How Forge differs" table and the directory submission checklist. The README sentence
// with benchmark numbers (and its test that every number exists in docs/benchmark-summary.json)
// waits for WS-II3b.
//
// Requirement ids: R55, R56, R57, R59–R65, R67, R78 (see .a5c/forge/requirements.json).
//
// @mutation-verified (2026-12-16, Windows; each mutation applied alone, this file run, restored)
// - the README prerequisite block moved below "## The commands": "R64: …" failed.
// - plugin.json lost "(requires the babysitter plugin)": "R65: …" failed.
// - one docs/COMPARISON.md row lost its @2495147: "R67: …" failed.
// - docs/DIRECTORY-SUBMISSION.md lost claude.ai/directory/manage: "R59–R63: …" failed.
// - commands/help.md lost its babysitter check: "R57: …" failed.
// - the How Forge differs table lost its Gap audit row: "R56: …" failed.
// Restored after each; the file passes again.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const exists = (p) => fs.existsSync(path.join(ROOT, p))
const README = read('README.md')
const HELP = read('commands/help.md')
const PLUGIN = JSON.parse(read('.claude-plugin/plugin.json'))
const MARKET = JSON.parse(read('.claude-plugin/marketplace.json'))
const OFFICIAL_SHA = '2495147df4e7bba2ecf3365c8ddd2a5e0e3bf7c5'
const SIX = ['code-review', 'pr-review-toolkit', 'feature-dev', 'claude-security', 'security-guidance', 'ralph-loop']
const BABYSITTER_INSTALL = 'claude plugin install --scope user babysitter@a5c.ai'
const BABYSITTER_MARKET = 'claude plugin marketplace add a5c-ai/babysitter'

const firstScreen = () => {
  const i = README.search(/^## /m)
  assert.ok(i > 0, 'README has a "## " heading')
  return README.slice(0, i)
}
function tableRows(md) {
  return md.split('\n').filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l))
}

// ── R57 / R64 / R65: babysitter up front ────────────────────────────────────
test('R64: the README babysitter prerequisite block, with its install commands, comes before the first ## heading', () => {
  const top = firstScreen()
  const block = top.slice(top.search(/prerequisite/i))
  assert.ok(/prerequisite/i.test(top), 'the first screen names the prerequisite')
  assert.match(block, /babysitter/)
  assert.ok(block.includes(BABYSITTER_MARKET), 'the marketplace command is on the first screen')
  assert.ok(block.includes(BABYSITTER_INSTALL), 'the install command is on the first screen')
})

// R65 was already true at 0d28224 (the description said "babysitter PLAN then EXECUTE"); the test now
// requires the description to state the prerequisite itself.
test('R65: the plugin.json description (and the marketplace entry) say the babysitter plugin is required', () => {
  assert.match(PLUGIN.description, /requires the babysitter plugin/i)
  assert.match(MARKET.plugins[0].description, /requires the babysitter plugin/i)
})

test('R57: /forge:help checks for babysitter before printing the guide, with the install command', () => {
  const head = HELP.slice(HELP.indexOf('# /forge:help'), HELP.indexOf('\n---\n', HELP.indexOf('# /forge:help')))
  assert.match(head, /babysitter/)
  assert.match(head, /not installed|is missing|isn't installed/i)
  assert.ok(head.includes(BABYSITTER_INSTALL), 'the check prints the install command')
})

// ── R56: How Forge differs ──────────────────────────────────────────────────
test('R56: right after the tagline, a "How Forge differs" table on concrete capabilities, citing docs/COMPARISON.md', () => {
  const top = firstScreen()
  const tagline = top.indexOf('**One command that ships a feature end to end')
  const differs = top.search(/How Forge differs/)
  assert.ok(tagline >= 0 && differs > tagline, 'the table follows the tagline')
  assert.ok(!/\n\S[^\n|]*\n/.test(top.slice(tagline, differs).replace(/^\*\*One command[^\n]*\n/, '').replace(/^\n+/, '')), 'nothing but the table label between the tagline and the table')
  const section = top.slice(differs)
  for (const cap of ['Plan gate', 'TDD', 'Review battery', 'Proven findings', 'Full gate', 'Evidence', 'Do-not-merge PR', 'Preview QA', 'Gap audit', 'Run summary']) {
    assert.ok(tableRows(section).some((r) => r.includes(cap)), `the table has a ${cap} row`)
  }
  assert.ok(section.includes('docs/COMPARISON.md'), 'the table points at docs/COMPARISON.md')
  assert.doesNotMatch(tableRows(section).join('\n'), /\$\s?\d|\d+(\.\d+)?\s?%/, 'no benchmark numbers in the table (they wait for WS-II3b)')
})

// ── R55 / R67: the comparison ───────────────────────────────────────────────
test('R67: every docs/COMPARISON.md table row cites a path@sha of the pinned official-plugins commit', () => {
  assert.ok(exists('docs/COMPARISON.md'))
  const doc = read('docs/COMPARISON.md')
  assert.ok(doc.includes(OFFICIAL_SHA), 'the doc names the full pinned SHA')
  const rows = tableRows(doc).filter((r) => !/^\|\s*(Plugin|Capability)\s*\|/.test(r))
  assert.ok(rows.length >= SIX.length, 'there are table rows')
  for (const r of rows) assert.match(r, /[\w./-]+@2495147\b/, `row cites path@sha: ${r.slice(0, 80)}`)
})

test('R55: docs/COMPARISON.md covers the six official plugins with what each does and does not do', () => {
  const doc = read('docs/COMPARISON.md')
  for (const p of SIX) {
    assert.ok(doc.includes(`plugins/${p}/`), `cites a file under plugins/${p}/`)
    assert.match(doc, new RegExp(`^#{2,3} .*\\b${p}\\b`, 'm'), `has a heading for ${p}`)
  }
  assert.match(doc, /does not|doesn't|lacks|no /i)
  assert.match(doc, /Apache-2\.0|Apache License/, 'records the source license')
})

// ── R59–R63: the directory submission checklist ─────────────────────────────
test('R59–R63: docs/DIRECTORY-SUBMISSION.md checks the manifest and structure, license, slug collision, form text, and says not to submit', () => {
  assert.ok(exists('docs/DIRECTORY-SUBMISSION.md'))
  const doc = read('docs/DIRECTORY-SUBMISSION.md')
  assert.match(doc, /plugins\/example-plugin[\w./-]*@2495147/, 'R59: manifest and structure checked against example-plugin, pinned')
  assert.match(doc, /plugin\.json/)
  assert.match(doc, /\bMIT\b/, 'R60: license')
  assert.match(doc, /slug|collision/i, 'R61: the slug search')
  assert.match(doc, /forge-skills/, 'R61: the result names the near-collision found')
  assert.match(doc, /^#{2,3} .*form text/im, 'R62: the exact form text has its own section')
  assert.match(doc, /do not submit|don't submit/i, 'R63: not submitted from here')
  assert.ok(doc.includes('claude.ai/directory/manage'), 'R63: the owner submits at claude.ai/directory/manage')
})

test('R78: the 0.9.1 CHANGELOG entry ships the comparison, the prerequisite and the checklist, without benchmark numbers', () => {
  const ch = read('CHANGELOG.md')
  const m = ch.match(/^## 0\.9\.1\s*$([\s\S]*?)(?=^## )/m)
  assert.ok(m, 'CHANGELOG.md has "## 0.9.1"')
  for (const term of ['COMPARISON.md', 'DIRECTORY-SUBMISSION.md', 'babysitter', 'How Forge differs']) assert.ok(m[1].includes(term), `0.9.1 names ${term}`)
  assert.match(m[1], /benchmark/i, 'says the benchmark sentence waits')
})
