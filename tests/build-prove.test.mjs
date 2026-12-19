// WS-II1 (0.9.0) — the text half of proven findings: the /forge:build flow (commands/build.md),
// /forge:ship's args (commands/ship.md), and the README / help / CHANGELOG for 0.9.0.
//
// build.md carries the Prove step in ONE marked block, `<!-- forge-prove:start -->` …
// `<!-- forge-prove:end -->`, right after the review-battery bullet, so the rest of build.md is
// untouched (tests/build-qa.test.mjs strips both marked blocks and compares with 0.7.0).
//
// Requirement ids: R4, R17, R73, R74 (see .a5c/forge/requirements.json).
//
// @mutation-verified (2026-12-16, Windows; each mutation applied alone, this file run, restored)
// - build.md's block lost `FORGE-PROOF:<id>`: "R17: build.md — the block runs Review → Prove → Verify →
//   Resolve…" failed.
// - the CHANGELOG 0.9.0 credit lost the source SHA: "R4: the CHANGELOG 0.9.0 entry describes proven
//   findings and credits the method source…" failed.
// Restored after each; the file passes again.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const BUILD = read('commands/build.md')
const SHIP = read('commands/ship.md')
const README = read('README.md')
const HELP = read('commands/help.md')
const CHANGELOG = read('CHANGELOG.md')
const START = '<!-- forge-prove:start -->'
const END = '<!-- forge-prove:end -->'
const SOURCE_SHA = 'e8af19b80b483eb805b54e1559a3498a32006535'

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
function changelogEntry(version) {
  const m = CHANGELOG.match(new RegExp(`^## ${version.replace(/\./g, '\\.')}\\s*$([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm'))
  return m ? m[1] : null
}
function block() {
  const s = BUILD.indexOf(START), e = BUILD.indexOf(END)
  assert.ok(s >= 0 && e > s, 'build.md has the forge-prove markers in order')
  assert.equal(BUILD.split(START).length, 2, 'exactly one start marker')
  assert.equal(BUILD.split(END).length, 2, 'exactly one end marker')
  return { s, e, text: BUILD.slice(s, e + END.length) }
}

test('R17: build.md — the Prove block sits right after the review-battery bullet and before the human breakpoints', () => {
  const { s, e } = block()
  const battery = BUILD.indexOf('- **Mandatory parallel pre-commit review battery**')
  const breakpoints = BUILD.indexOf('- **Human breakpoints**')
  assert.ok(battery >= 0 && battery < s, 'after the review battery bullet')
  assert.ok(e < breakpoints, 'before the human breakpoints bullet')
  assert.match(BUILD.slice(battery, s), /never skip the review\.\n$/, 'directly after the battery bullet ends')
})

test('R17: build.md — the block runs Review → Prove → Verify → Resolve and says what each step does', () => {
  const { text } = block()
  assert.ok(text.includes('Review → Prove → Verify → Resolve'))
  for (const term of ['forge-prove.mjs config', 'forge-prove.mjs run --input', 'forge-prove.mjs check-fix', 'forge-prove.mjs record --input',
    'FORGE-PROOF:<id>', 'prove.max', 'prove.minScore', 'fix-breaker', 'not proved (over cap)', 'set aside (proven, low value)',
    'proven, fix failed', 'one repair round']) {
    assert.ok(text.includes(term), `the block names ${term}`)
  }
  assert.match(text, /twice/)
  assert.match(text, /control/)
  assert.match(text, /base commit/)
  assert.match(text, /sanity/)
  assert.match(text, /never edit[^.\n]*proof test/i)
  assert.match(text, /voted/)
  assert.match(text, /prove\.enabled[^.\n]*false[^.\n]*0\.8\.0/i, 'prove.enabled false keeps the 0.8.0 flow')
})

test('R74: ship.md — prove.* comes from .a5c/forge.json through the workflow; args.prove and --no-prove are documented', () => {
  assert.match(SHIP, /args\.prove|prove: \{ enabled: false \}/)
  assert.ok(SHIP.includes('--no-prove'))
  assert.match(SHIP, /review battery → \*\*prove\*\* → adversarial\s+verify → resolve/)
})

test('R4: README has a "Proven findings" section with the keys, the outputs and the credit', () => {
  const s = section(README, /^## Proven findings/)
  assert.ok(s, 'README has "## Proven findings"')
  for (const term of ['prove.enabled', 'prove.max', 'prove.minScore', 'FORGE-PROOF:<id>', 'fix-breaker', 'Findings: N raised · P proven · F fixed · S set aside · V voted (R refuted)',
    '`finding`', 'not proved (over cap)', 'set aside (proven, low value)', 'proven, fix failed', '--no-prove']) {
    assert.ok(s.includes(term), `README Proven findings names ${term}`)
  }
  assert.match(s, /anthropics\/claude-quickstarts/)
  assert.match(s, /pr-review-crew/)
  assert.match(s, /MIT/)
  assert.ok(s.includes(SOURCE_SHA.slice(0, 7)), 'cites the pinned SHA')
  assert.match(s, /adapted|in our own words/i)
})

test('R4: README Configuration and Helper scripts name prove.* and forge-prove.mjs', () => {
  const cfg = section(README, /^#{1,6} Configuration/)
  for (const k of ['prove.enabled', 'prove.max', 'prove.minScore']) assert.ok(cfg.includes(k), `Configuration names ${k}`)
  assert.ok(section(README, /^## Helper scripts/).includes('forge-prove.mjs'))
})

test('R4: help.md documents proven findings and the prove keys', () => {
  const s = section(HELP, /^## Proven findings/)
  assert.ok(s, 'help has "## Proven findings"')
  for (const term of ['prove.enabled', 'prove.max', 'prove.minScore', 'Review → Prove → Verify → Resolve', '--no-prove']) assert.ok(s.includes(term), `help names ${term}`)
  const cfg = section(HELP, /^## Configuration/)
  assert.ok(cfg.includes('prove.max'), 'help Configuration names prove.max')
})

test('R4: the CHANGELOG 0.9.0 entry describes proven findings and credits the method source with license and SHA', () => {
  const e = changelogEntry('0.9.0')
  assert.ok(e, 'CHANGELOG.md has "## 0.9.0"')
  for (const term of ['forge-prove.mjs', 'prove.enabled', 'prove.max', 'prove.minScore', 'fix-breaker', '`finding`', 'Findings:']) {
    assert.ok(e.includes(term), `CHANGELOG 0.9.0 names ${term}`)
  }
  assert.match(e, /pr-review-crew/)
  assert.match(e, /MIT/)
  assert.ok(e.includes(SOURCE_SHA.slice(0, 7)))
  assert.match(e, /no prompt/i, 'says no prompt was copied')
  assert.match(e, /no (new )?(runtime )?dependenc/i, 'says it adds no dependency')
})

test('R3: package.json still has no runtime dependencies', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.ok(!pkg.dependencies || !Object.keys(pkg.dependencies).length)
  assert.ok(!pkg.devDependencies || !Object.keys(pkg.devDependencies).length)
})
