// Item 4 — version and docs. The version is 0.7.0 everywhere and the docs match the code.
// Text-contract tests over shipped files; zero dependencies; CRLF-normalised reads.
// Test names start with "R8: " or "R13: " so evidence.json can select them. R7 (commit series
// order, green at the end of each item) cannot be proven by a unit test and is declared manual.
//
// @mutation-verified (after item 4 landed; each mutation applied alone, the file run, then restored)
// - .claude-plugin/plugin.json "version" 0.7.0 -> 0.6.0: 2 of 21 failed, "plugin.json version is
//   0.7.0 and equals the top ..." and "marketplace.json carries the same version as plugin.json".
// - CHANGELOG 0.7.0 "found no measured gain from" -> "found nothing from": 1 failed, "the CHANGELOG
//   0.7.0 entry carries the gstack "no measured gain" note and the off switch".
// - SKIPPED.md: deleted the forge-codex-review.test.mjs Open item line: 1 failed, "SKIPPED.md Open
//   items names the Windows forge-codex-review harness failure and the CI gap".
// - README guard section "runs in every Claude Code session" -> "runs in Claude Code sessions":
//   1 failed, "README.md names ui-reviewer, ... and the every-session scope".
// - README "Forge ships its eight Claude review agents" -> "seven": 1 failed, "the README and the
//   CHANGELOG 0.7.0 entry carry no stale "seven" reviewer count".
// Restored each; the file then passed 21/21.
//
// @mutation-verified (R13 amended at owner decision, 2026-12-04; D1 superseded)
// - SKIPPED.md: un-checked the forge-codex-review.test.mjs Open item ("- [x] " -> "- [ ] "):
//   1 failed, "SKIPPED.md Open items marks the Windows forge-codex-review harness failure fixed in
//   this branch and keeps the CI gap". Restored; the file passed again.
// @mutation-verified (2026-12-18, Windows, Part II final step; each mutation applied alone, both version-docs files run, then restored: 39/39 pass)
// - SKIPPED.md title "(Forge 0.10.0)" -> "(Forge 0.8.0)": 2 failed, "R13: SKIPPED.md is retitled for the current version"
//   and "R8: SKIPPED.md is titled for the current version and says the node --test count".
// - SKIPPED.md title with the "(Forge 0.10.0)" suffix removed: the same 2 failed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const json = (p) => JSON.parse(read(p))

const VERSION = '0.7.0' // history: the 0.7.0 CHANGELOG entry checks below
const CURRENT = '0.10.0' // the version plugin.json / marketplace.json carry now (SKIPPED.md is retitled at the branch's final step)
const PLUGIN = json('.claude-plugin/plugin.json')
const MARKET = json('.claude-plugin/marketplace.json')
const README = read('README.md')
const HELP = read('commands/help.md')
const CHANGELOG = read('CHANGELOG.md')
const SKIPPED = read('SKIPPED.md')

// The 0.7.0 entry: from its heading up to the next "## " heading.
function changelogEntry(version) {
  const m = CHANGELOG.match(new RegExp(`^## ${version.replace(/\./g, '\\.')}\\s*$([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm'))
  return m ? m[1] : null
}

// Section of a document: from the heading line matching `re` to the next heading of equal or
// shallower depth.
function section(doc, re) {
  const lines = doc.split('\n')
  const start = lines.findIndex((l) => /^#{1,6} /.test(l) && re.test(l))
  if (start < 0) return null
  const depth = lines[start].match(/^(#+)/)[1].length
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    const h = lines[i].match(/^(#+) /)
    if (h && h[1].length <= depth) { end = i; break }
  }
  return lines.slice(start, end).join('\n')
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve']
// The Claude reviewers: every bundled agent except the cross-model forwarder, which the
// descriptions name separately as "an optional cross-model review lens".
const claudeReviewers = readdirSync(join(ROOT, 'agents'))
  .filter((f) => f.endsWith('.md') && f !== 'codex-reviewer.md').length

// ---------------------------------------------------------------- V1 / V2: versions

test(`R8: plugin.json version is ${CURRENT} and equals the top "## x.y.z" heading of CHANGELOG.md`, () => {
  const top = CHANGELOG.match(/^## (\d+\.\d+\.\d+)\s*$/m)
  assert.ok(top, 'CHANGELOG.md has a "## x.y.z" heading')
  assert.equal(PLUGIN.version, CURRENT)
  assert.equal(top[1], PLUGIN.version, 'the first CHANGELOG heading is the current plugin version')
})

test('R8: marketplace.json carries the same version as plugin.json, on the plugin entry and on the top level if present', () => {
  assert.equal(MARKET.plugins[0].version, PLUGIN.version)
  if ('version' in MARKET) assert.equal(MARKET.version, PLUGIN.version)
  if (MARKET.metadata && 'version' in MARKET.metadata) assert.equal(MARKET.metadata.version, PLUGIN.version)
})

test('R8: marketplace.json descriptions state the real agent count and no stale "seven"', () => {
  const word = NUMBER_WORDS[claudeReviewers]
  assert.ok(word, `agents/ holds ${claudeReviewers} Claude reviewers`)
  for (const [where, text] of [
    ['metadata.description', MARKET.metadata.description],
    ['plugins[0].description', MARKET.plugins[0].description],
  ]) {
    assert.match(text, new RegExp(`\\b${word}\\b`, 'i'), `${where} says "${word}"`)
    assert.doesNotMatch(text, /\bseven\b/i, `${where} no longer says "seven"`)
  }
})

test('R8: the README and the CHANGELOG 0.7.0 entry carry no stale "seven" reviewer count', () => {
  const entry = changelogEntry(VERSION) || ''
  for (const [where, text] of [['README.md', README], ['CHANGELOG 0.7.0', entry]]) {
    assert.doesNotMatch(text, /\bseven\b[^.\n]*\b(reviewers?|agents?)\b/i, `${where} must not say seven reviewers/agents`)
  }
  assert.match(
    section(README, /Bundled review agents/) || '',
    new RegExp(`\\b${NUMBER_WORDS[claudeReviewers]}\\b`, 'i'),
    'the README "Bundled review agents" text states the current count',
  )
})

// ---------------------------------------------------------------- V3: README and help

const DOC_TERMS = [
  'ui-reviewer', 'TOUCHES_UI', 'HAS_RTL', 'HAS_I18N', 'ui.rtl', 'ui.i18n',
  '"guard": false', 'FORGE_GUARD', 'FORGE_PRODUCT_CHALLENGE', 'every Claude Code session',
]

for (const [name, doc] of [['README.md', README], ['commands/help.md', HELP]]) {
  test(`R8: ${name} names ui-reviewer, the scope flags and signals, the config keys, the env vars and the every-session scope`, () => {
    for (const term of DOC_TERMS) assert.ok(doc.includes(term), `${name} contains ${term}`)
  })

  test(`R8: ${name} documents the forge:<name> agent names and forge-agents-check.mjs (D6)`, () => {
    assert.ok(doc.includes('forge:<name>'), `${name} names forge:<name>`)
    assert.ok(doc.includes('forge-agents-check.mjs'), `${name} names forge-agents-check.mjs`)
    assert.doesNotMatch(doc, /yours takes precedence/i, 'the old "yours takes precedence" sentence is gone')
  })

  test(`R8: ${name} documents the D7 guard rows and the allow-prints-nothing behaviour`, () => {
    for (const id of ['git-discard-worktree', 'find-delete-outside', 'xargs-rm']) {
      assert.ok(doc.includes(id), `${name} names the ${id} rule`)
    }
    assert.match(doc, /recursive\s+`?rm`?|`rm`[^\n]*--recursive/i, `${name} covers recursive rm (with or without -f)`)
    assert.match(doc, /without `?-f`?/i, `${name} says recursive rm applies without -f too`)
    assert.match(doc, /allow[^.\n]*prints? nothing|prints? nothing[^.\n]*allow/i, `${name} says allow prints nothing`)
    assert.match(doc, /fail[- ]open/i, `${name} says the guard fails open`)
  })

  test(`R8: ${name} says ship.md owns the unattended marker and never that forge-auto.js writes it`, () => {
    assert.match(doc, /ship\.md[\s\S]{0,300}marker|marker[\s\S]{0,300}ship\.md/i, `${name} ties the marker to ship.md`)
    assert.doesNotMatch(
      doc,
      /forge-auto\.js\s+(writes|creates|owns|deletes|removes)\b[^.\n]*(marker|unattended)/i,
      `${name} must not say forge-auto.js writes the marker`,
    )
    assert.doesNotMatch(
      doc,
      /(marker|unattended)[^.\n]*\b(written|created|owned|deleted) by\b[^.\n]*forge-auto\.js/i,
      `${name} must not say the marker is written by forge-auto.js`,
    )
  })
}

test('R8: the README has a Configuration section with the forge.json keys, the env vars and the scope flags', () => {
  const s = section(README, /^#{1,6} Configuration/)
  assert.ok(s, 'README has a "## Configuration" section')
  for (const term of ['acceptanceGlob', 'ui.rtl', 'ui.i18n', 'guard', 'FORGE_CODEX', 'FORGE_GUARD', 'FORGE_PRODUCT_CHALLENGE',
    'TOUCHES_DB', 'TOUCHES_API', 'TOUCHES_AUTH', 'TOUCHES_PERF', 'TOUCHES_UI', 'HAS_RTL', 'HAS_I18N']) {
    assert.ok(s.includes(term), `README Configuration names ${term}`)
  }
})

test('R8: commands/help.md has the guard, product challenge and configuration sections', () => {
  const guard = section(HELP, /^#{1,6} Destructive-command guard \(every session\)/)
  assert.ok(guard, 'help has "## Destructive-command guard (every session)"')
  assert.match(guard, /every Claude Code session/)
  assert.ok(guard.includes('FORGE_GUARD=off') && guard.includes('"guard": false'), 'the guard section gives both off switches')
  const pc = section(HELP, /^#{1,6} Product challenge \(build only\)/)
  assert.ok(pc, 'help has "## Product challenge (build only)"')
  assert.ok(pc.includes('FORGE_PRODUCT_CHALLENGE'), 'the product challenge section names FORGE_PRODUCT_CHALLENGE')
  assert.match(pc, /taskKind/, 'it names taskKind')
  const cfg = section(HELP, /^#{1,6} Configuration/)
  assert.ok(cfg, 'help has "## Configuration"')
  for (const term of ['acceptanceGlob', 'ui.rtl', 'ui.i18n', 'FORGE_CODEX', 'FORGE_GUARD', 'FORGE_PRODUCT_CHALLENGE']) {
    assert.ok(cfg.includes(term), `help Configuration names ${term}`)
  }
})

test('R8: the README guard section lists every RULES id from the guard', async () => {
  const { RULES } = await import(new URL('../scripts/forge-guard.mjs', import.meta.url))
  const s = section(README, /^#{1,6} Destructive-command guard/)
  assert.ok(s, 'README has "## Destructive-command guard"')
  for (const r of RULES) assert.ok(s.includes(`\`${r.id}\``), `README guard table lists ${r.id}`)
})

test('R8: the README Phase A text names the product challenge and Phase B names ui-reviewer', () => {
  const a = section(README, /Phase A/)
  const b = section(README, /Phase B/)
  assert.ok(a && b, 'README has Phase A and Phase B sections')
  assert.match(a, /product challenge/i)
  assert.match(a, /taskKind/)
  assert.match(a, /FORGE_PRODUCT_CHALLENGE/)
  assert.ok(b.includes('ui-reviewer'), 'Phase B names ui-reviewer')
  assert.ok(b.includes('TOUCHES_UI'), 'Phase B names TOUCHES_UI')
})

// ---------------------------------------------------------------- V4: CHANGELOG 0.7.0

test('R8: the CHANGELOG has a 0.7.0 entry covering all three features and the ship.md marker', () => {
  const e = changelogEntry(VERSION)
  assert.ok(e, 'CHANGELOG.md has "## 0.7.0"')
  assert.ok(e.includes('ui-reviewer'), 'names ui-reviewer')
  assert.match(e, /HAS_RTL|HAS_I18N|TOUCHES_UI/, 'names the scope signals')
  assert.match(e, /destructive-command guard|forge-guard/i, 'names the guard')
  assert.match(e, /every (Claude Code )?session/i, 'says the guard runs in every session')
  assert.ok(e.includes('FORGE_GUARD'), 'names the off switch')
  assert.match(e, /fail[- ]open/i, 'says it fails open')
  assert.match(e, /allow[^.\n]*prints? nothing|prints? nothing[^.\n]*allow/i, 'says allow prints nothing')
  assert.match(e, /ship\.md[\s\S]{0,300}marker|marker[\s\S]{0,300}ship\.md/i, 'says ship.md owns the unattended marker')
  assert.doesNotMatch(e, /forge-auto\.js\s+(writes|creates|owns|deletes|removes)\b[^.\n]*(marker|unattended)/i)
  assert.match(e, /forge:<name>|forge-agents-check/, 'names the namespaced agents or the clash check (D6)')
  assert.match(e, /product challenge/i, 'names the product challenge')
})

test('R8: the CHANGELOG 0.7.0 entry carries the gstack "no measured gain" note and the off switch', () => {
  const e = changelogEntry(VERSION)
  assert.ok(e, 'CHANGELOG.md has "## 0.7.0"')
  assert.match(e, /gstack/i)
  assert.match(e, /no measured gain/i)
  assert.match(e, /unmeasured aid/i)
  assert.ok(e.includes('FORGE_PRODUCT_CHALLENGE=off'), 'names FORGE_PRODUCT_CHALLENGE=off')
})

// ---------------------------------------------------------------- V5: SKIPPED.md (R13)

// Retitled at the audit-gap-closure final step (disclosed test change): the title names the version
// plugin.json carries now, not the 0.8.0 it was written for.
test('R13: SKIPPED.md is retitled for the current version', () => {
  const title = SKIPPED.split('\n').find((l) => l.startsWith('# '))
  assert.ok(title, 'SKIPPED.md has a title')
  assert.equal(PLUGIN.version, CURRENT)
  assert.ok(title.includes(`Forge ${CURRENT}`), `the title names Forge ${CURRENT}`)
  assert.doesNotMatch(title, /0\.[78]\.0/, 'no stale version in the title')
})

test('R13: SKIPPED.md has a table row for every suite the spec names that does not exist in Forge', () => {
  for (const suite of ['Build', 'Lint', 'TypeCheck', 'RALPH', 'Supabase', 'Playwright', 'E2E']) {
    const row = new RegExp(`^\\|\\s*${suite}\\b[^|]*\\|`, 'm')
    assert.match(SKIPPED, row, `SKIPPED.md has a "${suite}" row`)
  }
})

test('R13: SKIPPED.md Open items marks the Windows forge-codex-review harness failure fixed in this branch and keeps the CI gap', () => {
  const open = section(SKIPPED, /^## Open items/)
  assert.ok(open, 'SKIPPED.md has "## Open items"')
  const lines = open.split('\n')
  const codex = lines.filter((l) => /^- \[x\] /.test(l)).find((l) => l.includes('forge-codex-review.test.mjs'))
  assert.ok(codex, 'a checked "- [x] " Open item names forge-codex-review.test.mjs')
  assert.match(codex, /Windows/)
  assert.match(codex, /fixed in this branch/i)
  // Owner amendment (2026-12-05, PR #6): CI exists now, so the CI item is kept but CHECKED, naming the workflow.
  const checked = lines.filter((l) => /^- \[x\] /.test(l))
  assert.ok(checked.some((l) => /CI/.test(l) && /\.github\/workflows/.test(l)), 'the CI Open item is kept and checked')
})
