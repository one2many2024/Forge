// Item 5 of Forge 0.8.0 (Preview QA) — version and docs. The version is 0.8.0 everywhere and the
// CHANGELOG, README, help and SKIPPED.md say what the code does. Text-contract tests over shipped
// files; zero dependencies; CRLF-normalised reads. Every test name starts with "R8: ".
//
// Only text that is TRUE of the code is pinned: the skip reasons below are the strings the
// scripts and the workflow emit (forge-qa-resolve.mjs, forge-qa-run.mjs, forge-auto.js).
//
// @mutation-verified (2026-12-05, Windows, after the docs landed). Each mutation was applied alone,
// this file was run, and the file was restored; after all six the file passes 18/18 again.
// - plugin.json "version" 0.8.0 -> 0.7.0: "R8: plugin.json, marketplace.json (entry and top
//   level) and the top CHANGELOG heading are all 0.8.0" failed. Restored: passed.
// - marketplace.json plugins[0].version 0.8.0 -> 0.7.0: the same test failed. Restored: passed.
// - README: every "deploymentCreators" renamed (removing only the "qa.deploymentCreators" spelling
//   would not fail, because the section also names the bare key in the JSON block and the table):
//   "R8: the README has a Preview QA section with the qa config block, every key and the default
//   creators" failed. Restored: passed.
// - SKIPPED.md: the "Local Network Access" Open item deleted: "R8: SKIPPED.md Open items cover
//   the skipped Playwright integration test, the Local Network Access failure, and no CI" failed.
//   Restored: passed.
// - README: "An agent failure is not a skip:" -> "An agent failure counts as a skip:": "R8: the
//   README Preview QA section lists every skip reason, the draft-then-ready flow and the ready
//   rules" failed. Restored: passed.
// - README "Helper scripts": the `forge-qa-routes.mjs` entry renamed away: "R8: the README
//   "Helper scripts" section lists forge-qa.mjs, forge-qa-run.mjs and forge-qa-routes.mjs" failed.
//   Restored: passed.
// @mutation-verified (2026-12-18, Windows, Part II final step; each mutation applied alone, both version-docs files run, then restored: 39/39 pass)
// - SKIPPED.md title "(Forge 0.10.0)" -> "(Forge 0.8.0)": 2 failed, "R13: SKIPPED.md is retitled for the current version"
//   and "R8: SKIPPED.md is titled for the current version and says the node --test count".
// - SKIPPED.md title with the "(Forge 0.10.0)" suffix removed: the same 2 failed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const json = (p) => JSON.parse(read(p))

const PLUGIN = json('.claude-plugin/plugin.json')
const MARKET = json('.claude-plugin/marketplace.json')
const README = read('README.md')
const HELP = read('commands/help.md')
const CHANGELOG = read('CHANGELOG.md')
const SKIPPED = read('SKIPPED.md')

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

// Every key of the qa block (design section 2, plus qa.deploymentCreators).
const QA_KEYS = ['enabled', 'previewUrl', 'fromGithubDeployments', 'environment', 'waitSeconds', 'runTimeoutSeconds',
  'routes', 'viewports', 'ignoreRequests', 'ignore', 'strictThirdParty', 'maxScreenshots', 'shaProbe', 'deploymentCreators']

// Every skip reason, as a fragment of the string the code emits.
const SKIP_REASONS = [
  'enabled but no preview URL source',
  'never ready within',
  'only stale deployments',
  'cannot confirm preview is built from',
  'preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET',
  'preview rejected the bypass secret',
  'Playwright not installed in target repo',
  'npx playwright install chromium',
  'run timed out after',
  'no routes to visit',
  'preview redirected off-origin',
]

const has = (doc, term, where) => assert.ok(doc.includes(term), `${where} contains ${JSON.stringify(term)}`)

// ---------------------------------------------------------------- versions

// Moved with the 0.9.0 release (disclosed in its own commit): the current version itself is pinned
// once, as CURRENT in tests/version-docs.test.mjs. Here: every manifest and the top CHANGELOG
// heading agree, the 0.8.0 entry is still there, and the version never goes below 0.8.0.
const semver = (v) => String(v).split('.').map(Number)
const atLeast = (v, min) => { const a = semver(v), b = semver(min); for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i]; return true }
test('R8: plugin.json, marketplace.json (entry and top level) and the top CHANGELOG heading all carry one version, at least 0.8.0, and the 0.8.0 entry stays', () => {
  const top = CHANGELOG.match(/^## (\d+\.\d+\.\d+)\s*$/m)
  assert.ok(top, 'CHANGELOG.md has a "## x.y.z" heading')
  assert.ok(atLeast(PLUGIN.version, '0.8.0'), `plugin.json ${PLUGIN.version} is at least 0.8.0`)
  assert.equal(top[1], PLUGIN.version)
  assert.equal(MARKET.plugins[0].version, PLUGIN.version)
  if ('version' in MARKET) assert.equal(MARKET.version, PLUGIN.version)
  if (MARKET.metadata && 'version' in MARKET.metadata) assert.equal(MARKET.metadata.version, PLUGIN.version)
  assert.ok(changelogEntry('0.8.0'), 'CHANGELOG.md still has "## 0.8.0"')
})

// ---------------------------------------------------------------- CHANGELOG 0.8.0

test('R8: the CHANGELOG 0.8.0 entry names Preview QA, draft-then-ready, the origin-scoped bypass, SHA binding, refutations and verify-head', () => {
  const e = changelogEntry('0.8.0')
  assert.ok(e, 'CHANGELOG.md has "## 0.8.0"')
  assert.match(e, /Preview QA/i)
  assert.match(e, /draft[^.\n]*ready|ready[^.\n]*draft/i, 'draft-then-ready PR')
  assert.ok(e.includes('gh pr ready'), 'names gh pr ready')
  assert.match(e, /origin-scoped|exact(ly)? (the )?preview origin|only (to|for) the preview origin/i, 'origin-scoped bypass')
  assert.ok(e.includes('VERCEL_AUTOMATION_BYPASS_SECRET'))
  assert.match(e, /head SHA|SHA binding|bound to the (PR )?head/i, 'SHA binding')
  assert.ok(e.includes('qa.shaProbe'), 'names qa.shaProbe')
  assert.ok(e.includes('qa.deploymentCreators'), 'names qa.deploymentCreators')
  assert.match(e, /refut/i, 'refutations')
  assert.ok(e.includes('forge-qa.mjs refute') || e.includes('refute --input'), 'names the refute command')
  assert.ok(e.includes('verify-head'), 'names verify-head')
  assert.ok(e.includes('qa.resolve.json'), 'names the run binding file')
  assert.ok(e.includes('forge-qa.mjs table') || /QA table/i.test(e), 'names the table subcommand')
})

test('R8: the CHANGELOG 0.8.0 entry lists every skip reason and says a skip is never a pass', () => {
  const e = changelogEntry('0.8.0')
  assert.ok(e, 'CHANGELOG.md has "## 0.8.0"')
  for (const r of SKIP_REASONS) has(e, r, 'CHANGELOG 0.8.0')
  assert.match(e, /never a pass/i)
})

test('R8: the CHANGELOG 0.8.0 entry states the real node --test count', () => {
  const e = changelogEntry('0.8.0')
  assert.ok(e, 'CHANGELOG.md has "## 0.8.0"')
  assert.match(e, /node --test/, 'names node --test')
  assert.match(e, /\b\d{3,4}\s+tests\b|\b\d{3,4}\s+(passing|pass)\b/i, 'carries a test count')
})

test('R8: the CHANGELOG 0.8.0 entry says G4, the ready rules, and that an agent failure is not a skip', () => {
  const e = changelogEntry('0.8.0')
  assert.ok(e, 'CHANGELOG.md has "## 0.8.0"')
  assert.match(e, /8000/, 'screenshots are clipped at 8000 CSS px')
  assert.match(e, /failing finding[^.\n]*(always|screenshot)|(always|screenshot)[^.\n]*failing finding/i, 'G4: a failing finding always gets a screenshot')
  assert.match(e, /skip[^.\n]*(does not|doesn't) block[^.\n]*ready|ready[^.\n]*not blocked by[^.\n]*skip/i, 'a skip does not block ready')
  assert.match(e, /skip[^.\n]*after a (failing|failure)|after a failing[^.\n]*skip/i, 'a skip after a failure does')
  assert.match(e, /agent failure[^.\n]*(not|never)[^.\n]*skip|(failed|failing) agent[^.\n]*(not|never)[^.\n]*skip/i, 'agent failure is not a skip')
})

test('R8: the CHANGELOG 0.8.0 Open items list agent-driven interactive flows and the Chromium Local Network Access failure of the frozen integration test', () => {
  const e = changelogEntry('0.8.0')
  assert.ok(e, 'CHANGELOG.md has "## 0.8.0"')
  assert.match(e, /Open items/i, 'has an Open items part')
  const open = e.slice(e.search(/Open items/i))
  assert.match(open, /agent-driven interactive flows|interactive flows/i)
  assert.match(open, /out of scope/i)
  assert.match(open, /Local Network Access/i, 'names Chromium Local Network Access')
  assert.ok(open.includes('forge-qa-integration.test.mjs'), 'names the frozen integration test')
  assert.ok(open.includes('forge-qa-integration-lna.test.mjs'), 'names the LNA-workaround test as the live proof')
})

// ---------------------------------------------------------------- README

test('R8: the README has a Preview QA section with the qa config block, every key and the default creators', () => {
  const s = section(README, /^#{1,6} Preview QA/)
  assert.ok(s, 'README has a "Preview QA" section')
  assert.ok(s.includes('"qa"') && s.includes('.a5c/forge.json'), 'shows the qa block in .a5c/forge.json')
  for (const k of QA_KEYS) has(s, k, 'README Preview QA')
  assert.ok(s.includes('"vercel[bot]"'), 'shows the default deploymentCreators value')
  assert.ok(s.includes('shaProbe') && s.includes('strictThirdParty') && s.includes('ignore'))
})

test('R8: the README Preview QA section says the bypass secret is env-only and sent only to the preview origin', () => {
  const s = section(README, /^#{1,6} Preview QA/)
  assert.ok(s, 'README has a "Preview QA" section')
  has(s, 'VERCEL_AUTOMATION_BYPASS_SECRET', 'README Preview QA')
  assert.match(s, /environment[^.\n]*only|only[^.\n]*environment|env(ironment)?[- ]only/i, 'environment only')
  assert.match(s, /preview origin/i, 'preview origin')
  assert.match(s, /only[^.\n]*(exact )?preview origin|exact(ly)?[^.\n]*preview origin/i, 'sent only to the preview origin')
  assert.match(s, /never[^.\n]*argv|argv[^.\n]*never/i, 'never in argv')
  assert.match(s, /never[^.\n]*disk|disk[^.\n]*never|not[^.\n]*written to disk/i, 'never on disk')
  assert.match(s, /trac(ing|e)[\s\S]{0,80}video|video[\s\S]{0,80}HAR/i, 'tracing, video and HAR are off')
})

test('R8: the README Preview QA section lists every skip reason, the draft-then-ready flow and the ready rules', () => {
  const s = section(README, /^#{1,6} Preview QA/)
  assert.ok(s, 'README has a "Preview QA" section')
  for (const r of SKIP_REASONS) has(s, r, 'README Preview QA')
  assert.match(s, /draft[^.\n]*ready|ready[^.\n]*draft/i)
  assert.ok(s.includes('gh pr ready'))
  assert.match(s, /skip[^.\n]*(does not|doesn't) block[^.\n]*ready/i, 'a skip does not block ready')
  assert.match(s, /skip[^.\n]*after a (failing|failure)|after a failing[^.\n]*skip/i, 'a skip after a failure does block')
  assert.match(s, /agent failure[^.\n]*(not|never)[^.\n]*skip|(failed|failing) agent[^.\n]*(not|never)[^.\n]*skip/i, 'agent failure is not a skip')
  assert.match(s, /never a pass|not a pass/i)
})

test('R8: the README Preview QA section carries the branch-alias truncation warning and the Ignored Build Step tip', () => {
  const s = section(README, /^#{1,6} Preview QA/)
  assert.ok(s, 'README has a "Preview QA" section')
  assert.match(s, /63/, 'the 63-character DNS label limit')
  assert.match(s, /truncat/i, 'Vercel truncates long branch aliases')
  assert.match(s, /deployment URL[^.\n]*(preferred|first|wins)|prefer[^.\n]*deployment URL/i, 'the deployment URL is preferred')
  assert.match(s, /Ignored Build Step/)
  assert.ok(s.includes('docs/pr/**') && s.includes('.a5c/**'), 'the tip names docs/pr/** and .a5c/**')
})

test('R8: the README Preview QA section says screenshots are committed, can show app data, and the scrubber does not touch images', () => {
  const s = section(README, /^#{1,6} Preview QA/)
  assert.ok(s, 'README has a "Preview QA" section')
  assert.ok(s.includes('docs/pr/<branch-slug>/qa/'), 'names the screenshot directory')
  assert.match(s, /committed/i)
  assert.match(s, /app data|application data/i, 'can show app data')
  assert.match(s, /scrubber[^.\n]*(does not|doesn't|never)[^.\n]*(touch|sanitis|sanitiz)[^.\n]*image|image[^.\n]*not[^.\n]*scrub/i, 'the scrubber does not touch images')
})

test('R8: the README Preview QA section documents the run binding, refute --input, forge-qa.mjs table and verify-head', () => {
  const s = section(README, /^#{1,6} Preview QA/)
  assert.ok(s, 'README has a "Preview QA" section')
  has(s, '.a5c/forge/qa.resolve.json', 'README Preview QA')
  assert.match(s, /qa\.resolve\.json[^.\n]*(local|never committed)|(local|never committed)[^.\n]*qa\.resolve\.json/i)
  has(s, 'refute --input', 'README Preview QA')
  has(s, 'forge-qa.mjs table', 'README Preview QA')
  has(s, 'verify-head', 'README Preview QA')
  assert.match(s, /third-party/i, 'third-party rules')
  assert.match(s, /refuted/i, 'refuted rows')
})

test('R8: the README "Helper scripts" section lists forge-qa.mjs, forge-qa-run.mjs and forge-qa-routes.mjs', () => {
  const s = section(README, /^#{1,6} Helper scripts/)
  assert.ok(s, 'README has "## Helper scripts"')
  for (const f of ['forge-qa.mjs', 'forge-qa-run.mjs', 'forge-qa-routes.mjs']) has(s, `\`${f}\``, 'README Helper scripts')
})

// ---------------------------------------------------------------- help.md

test('R8: commands/help.md has a short Preview QA section with the same keys, secret rules and skip reasons', () => {
  const s = section(HELP, /^#{1,6} Preview QA/)
  assert.ok(s, 'help has a "Preview QA" section')
  for (const k of QA_KEYS) has(s, k, 'help Preview QA')
  has(s, 'VERCEL_AUTOMATION_BYPASS_SECRET', 'help Preview QA')
  assert.match(s, /preview origin/i)
  assert.match(s, /env(ironment)?[- ]only|only[^.\n]*environment|environment[^.\n]*only/i)
  for (const r of SKIP_REASONS) has(s, r, 'help Preview QA')
  assert.match(s, /draft[^.\n]*ready|ready[^.\n]*draft/i)
  assert.ok(s.includes('gh pr ready'))
})

test('R8: commands/help.md Preview QA covers truncation, the Ignored Build Step tip, committed screenshots, verify-head and refutations', () => {
  const s = section(HELP, /^#{1,6} Preview QA/)
  assert.ok(s, 'help has a "Preview QA" section')
  assert.match(s, /truncat/i)
  assert.match(s, /Ignored Build Step/)
  assert.match(s, /committed/i)
  assert.match(s, /app data|application data/i)
  has(s, 'verify-head', 'help Preview QA')
  assert.match(s, /refut/i)
  assert.match(s, /skip[^.\n]*(does not|doesn't) block[^.\n]*ready/i, 'a skip does not block ready')
  assert.match(s, /agent failure[^.\n]*(not|never)[^.\n]*skip|(failed|failing) agent[^.\n]*(not|never)[^.\n]*skip/i, 'agent failure is not a skip')
})

// ---------------------------------------------------------------- SKIPPED.md

// Retitled at the audit-gap-closure final step (disclosed test change): the title follows
// plugin.json's version instead of pinning 0.8.0.
test('R8: SKIPPED.md is titled for the current version and says the node --test count', () => {
  const title = SKIPPED.split('\n').find((l) => l.startsWith('# '))
  assert.ok(title, 'SKIPPED.md has a title')
  assert.ok(title.includes(`Forge ${PLUGIN.version}`), `the title names Forge ${PLUGIN.version}`)
  assert.doesNotMatch(title, /0\.[78]\.0/)
  assert.match(SKIPPED, /node --test/)
})

test('R8: SKIPPED.md has a table row for every suite that does not exist in Forge', () => {
  for (const suite of ['Build', 'Lint', 'TypeCheck', 'RALPH', 'Supabase', 'Playwright', 'E2E']) {
    assert.match(SKIPPED, new RegExp(`^\\|\\s*${suite}\\b[^|]*\\|`, 'm'), `SKIPPED.md has a "${suite}" row`)
  }
})

test('R8: SKIPPED.md Open items cover the skipped Playwright integration test, the Local Network Access failure, and no CI', () => {
  const open = section(SKIPPED, /^## Open items/)
  assert.ok(open, 'SKIPPED.md has "## Open items"')
  const items = open.split('\n').filter((l) => /^- \[[ x]\] /.test(l))
  const integration = items.find((l) => l.includes('forge-qa-integration.test.mjs'))
  assert.ok(integration, 'an Open item names tests/forge-qa-integration.test.mjs')
  assert.match(integration, /Playwright/)
  assert.match(integration, /skip/i)
  const lna = items.find((l) => /Local Network Access/i.test(l))
  assert.ok(lna, 'an Open item names Chromium Local Network Access')
  assert.ok(lna.includes('forge-qa-integration.test.mjs'), 'it says the frozen test fails')
  assert.ok(lna.includes('forge-qa-integration-lna.test.mjs'), 'it names the LNA-workaround test as the live proof')
  // Owner amendment (2026-12-05, PR #6): CI exists and browser-qa ran green, so the CI item is checked.
  assert.ok(items.some((l) => /^- \[x\] /.test(l) && /CI/.test(l) && /\.github\/workflows/.test(l) && /green/i.test(l)), 'the CI Open item is checked and records the green run')
})
