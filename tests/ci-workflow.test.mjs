// Owner amendment A1 (Forge 0.8.0 sign-off): CI for this repository. .github/workflows/ci.yml
// runs `npm test` on pull requests and on pushes to main, and a second job, browser-qa, installs
// Playwright + Chromium IN CI ONLY (X5 holds: package.json gains no dependency) and runs both
// Playwright integration files, which skip locally. Text contracts only; zero dependencies, so
// the YAML is read as text, not parsed.
//
// Test names start with "A1: " (the amendment in .a5c/processes/forge-0.8.decisions.md).
//
// @mutation-verified
//   Each mutation was applied, this file was run, and the file restored (all pass again after
//   each restore):
//   - Renamed .github/workflows/ci.yml to ci.yml.off: "A1: the CI workflow exists…" failed (and
//     every other test, which reads the file, failed with it).
//   - Replaced `run: npm test` with `run: node --test tests/version-docs.test.mjs`: "A1: the test
//     job runs npm test…" failed.
//   - Dropped `--no-save` from the `npm i … playwright@1.58.2` step: "A1: browser-qa
//     installs Playwright without saving it…" failed.
//   - Added `"dependencies": { "playwright": "1.58.2" }` to package.json: "A1: browser-qa installs
//     Playwright without saving it…" failed.
//   - Dropped tests/forge-qa-integration-lna.test.mjs from the browser-qa run line: "A1: browser-qa
//     installs Chromium and runs both integration files" failed.
//   - Changed `contents: read` to `contents: write`: "A1: the workflow is read-only…" failed.
//   - Deleted the `grep -qx '# skipped 0' qa.tap` step, and separately the `shell: bash` line:
//     "A1: browser-qa installs Chromium and runs both integration files" failed each time.
//   - Changed `playwright@1.58.2` to `playwright@1.58`, and separately to `playwright@^1.58.2`:
//     "A1: browser-qa installs exactly playwright@1.58.2" failed each time.
//   - Changed the first checkout's `persist-credentials: false` to `true`; deleted that line alone;
//     and separately deleted the second checkout's whole `with:` block: "A1: every
//     actions/checkout step sets persist-credentials: false" failed each time.
//   - Deleted the `grep -Eqx '# pass [1-9][0-9]*' qa.tap` step; widened it to `'# pass [0-9]*'`
//     (accepts 0); moved it before the `node --test` step; and separately deleted the
//     `grep -qx '# todo 0' qa.tap` step: "A1: browser-qa requires a non-zero pass count and no
//     todo…" failed each time.
//
// @mutation-verified (0.9.0, 2026-12-16, Windows): deleting the test job's `fetch-depth: 0` line made "A1: the test job
//   checks out the full history (fetch-depth: 0)…" fail. Restored; the file passes again.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const WORKFLOW = join(ROOT, '.github', 'workflows', 'ci.yml')
const read = (p) => readFileSync(p, 'utf8').replace(/\r\n/g, '\n')

// The lines of one top-level job under `jobs:` (two-space-indented key), up to the next job.
function job(yml, name) {
  const lines = yml.split('\n')
  const start = lines.findIndex((l) => l === `  ${name}:`)
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) if (/^ {2}\S/.test(lines[i]) || /^\S/.test(lines[i])) { end = i; break }
  return lines.slice(start, end).join('\n')
}

// `run:` commands of a job, with comment lines dropped so a commented-out step never counts.
const runs = (block) => block.split('\n').filter((l) => !/^\s*#/.test(l)).filter((l) => /^\s*(- )?run: /.test(l)).map((l) => l.replace(/^\s*(- )?run: /, '').trim())

test('A1: the CI workflow exists and triggers on pull requests and on pushes to main', () => {
  assert.ok(existsSync(WORKFLOW), '.github/workflows/ci.yml is missing')
  const yml = read(WORKFLOW)
  assert.match(yml, /^on:\n(?: {2}.*\n)*? {2}pull_request:/m, 'triggers on pull_request')
  assert.match(yml, /^on:\n(?: {2}.*\n)*? {2}push:\n {4}branches: \[main\]/m, 'triggers on push to main')
  assert.ok(!/\t/.test(yml), 'YAML must not contain tabs')
})

test('A1: the workflow is read-only and uses no secrets', () => {
  const yml = read(WORKFLOW)
  assert.match(yml, /^permissions:\n {2}contents: read$/m)
  assert.ok(!/\bsecrets\./.test(yml), 'no secret is referenced')
  assert.ok(!/contents: write|pull-requests: write/.test(yml))
})

test('A1: the test job runs npm test on ubuntu-latest with Node 24 majors of checkout and setup-node', () => {
  const t = job(read(WORKFLOW), 'test')
  assert.ok(t, 'no `test` job')
  assert.match(t, /runs-on: ubuntu-latest/)
  assert.match(t, /uses: actions\/checkout@v5\b/)
  assert.match(t, /uses: actions\/setup-node@v5\b/)
  assert.ok(runs(t).includes('npm test'), `runs: ${JSON.stringify(runs(t))}`)
})

test('A1: browser-qa installs Playwright without saving it, and package.json still has zero dependencies (X5)', () => {
  const b = job(read(WORKFLOW), 'browser-qa')
  assert.ok(b, 'no `browser-qa` job')
  const install = runs(b).filter((r) => /\bnpm (i|install)\b.*\bplaywright@/.test(r))
  assert.equal(install.length, 1, `exactly one Playwright install: ${JSON.stringify(runs(b))}`)
  assert.match(install[0], /--no-save\b/)
  assert.ok(!/--save(?!-)|--save-dev|-D\b|-S\b/.test(install[0].replace('--no-save', '')), install[0])
  const pkg = JSON.parse(read(join(ROOT, 'package.json')))
  for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    assert.equal(Object.keys(pkg[k] ?? {}).length, 0, `package.json ${k} must stay empty`)
  }
})

test('A1: browser-qa installs Chromium and runs both integration files', () => {
  const b = job(read(WORKFLOW), 'browser-qa')
  const r = runs(b)
  assert.ok(r.some((x) => /^npx playwright install --with-deps chromium$/.test(x)), JSON.stringify(r))
  const qa = r.find((x) => x.startsWith('node --test '))
  assert.ok(qa, 'no node --test step')
  for (const f of ['tests/forge-qa-integration.test.mjs', 'tests/forge-qa-integration-lna.test.mjs']) assert.ok(qa.includes(f), `${f} is not run`)
  // A skip is not a pass: the job must fail when the files skip (Playwright not resolved).
  assert.match(qa, /--test-reporter=tap .*\| tee qa\.tap$/)
  assert.match(b, /\| tee qa\.tap\n\s+shell: bash\n/, 'shell: bash gives pipefail, so a failing test fails the step')
  assert.ok(r.includes("grep -qx '# skipped 0' qa.tap"), JSON.stringify(r))
})

// Owner sign-off hardening (the three CI LOWs): an exact Playwright pin, no persisted checkout
// token, and a browser-qa run that must have actually passed something.

// Each `uses: actions/checkout@…` step: its own lines, from the `- uses:` line up to the next step
// or the end of the job, comment lines dropped.
function checkoutSteps(yml) {
  const lines = yml.split('\n').filter((l) => !/^\s*#/.test(l))
  const steps = []
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)- uses: actions\/checkout@/.exec(lines[i])
    if (!m) continue
    const indent = m[1].length
    const body = [lines[i]]
    for (let j = i + 1; j < lines.length; j++) {
      const lead = /^(\s*)/.exec(lines[j])[1].length
      if (lines[j].trim() === '' || lead <= indent) break
      body.push(lines[j])
    }
    steps.push(body.join('\n'))
  }
  return steps
}

test('A1: browser-qa installs exactly playwright@1.58.2', () => {
  const b = job(read(WORKFLOW), 'browser-qa')
  const install = runs(b).filter((r) => /\bnpm (i|install)\b.*\bplaywright@/.test(r))
  assert.equal(install.length, 1, JSON.stringify(runs(b)))
  assert.match(install[0], /(?:^|\s)playwright@1\.58\.2(?:\s|$)/, `not an exact pin: ${install[0]}`)
})

test('A1: every actions/checkout step sets persist-credentials: false', () => {
  const yml = read(WORKFLOW)
  const uses = yml.split('\n').filter((l) => !/^\s*#/.test(l) && /uses: actions\/checkout@/.test(l)).length
  const steps = checkoutSteps(yml)
  assert.ok(steps.length >= 2, `expected a checkout in each job, found ${steps.length}`)
  assert.equal(steps.length, uses, 'every checkout must be a `- uses:` step')
  for (const s of steps) {
    assert.match(s, /\n\s+with:\n(?:\s+.*\n)*?\s+persist-credentials: false(?:\n|$)/, `checkout keeps its token:\n${s}`)
  }
})

test('A1: browser-qa requires a non-zero pass count and no todo, not only zero skips', () => {
  const r = runs(job(read(WORKFLOW), 'browser-qa'))
  assert.ok(r.includes("grep -Eqx '# pass [1-9][0-9]*' qa.tap"), `no non-zero pass check: ${JSON.stringify(r)}`)
  assert.ok(r.includes("grep -qx '# todo 0' qa.tap"), `no todo check: ${JSON.stringify(r)}`)
  const qa = r.findIndex((x) => x.startsWith('node --test '))
  for (const check of ["grep -Eqx '# pass [1-9][0-9]*' qa.tap", "grep -qx '# todo 0' qa.tap"]) {
    assert.ok(r.indexOf(check) > qa, `${check} must run after the test step`)
  }
})

// ubuntu-latest moved to Ubuntu 26.04, where Playwright 1.58.2 has no Chromium build
// (`npx playwright install --with-deps chromium` fails there; seen on PR #6's first run).
// @mutation-verified: setting browser-qa back to `runs-on: ubuntu-latest` fails this test; restored, it passes.
test('A1: browser-qa runs on ubuntu-24.04, a runner Playwright 1.58.2 supports', () => {
  const block = job(read(WORKFLOW), 'browser-qa')
  assert.match(block, /^\s*runs-on: ubuntu-24\.04$/m)
})

// Review finding (WS-II1, 0.9.0): the parity tests read old revisions with `git show <sha>:<file>`
// and skip when the commit is absent, which a depth-1 checkout guarantees. The test job fetches the
// full history so they run in CI.
test('A1: the test job checks out the full history (fetch-depth: 0) so the git-show parity tests run in CI', () => {
  const yml = read(WORKFLOW)
  const job = yml.slice(yml.indexOf('\n  test:'), yml.indexOf('\n  browser-qa:'))
  assert.match(job, /- uses: actions\/checkout@v5\n\s+with:\n(?:\s+[\w-]+: [^\n]+\n)*\s+fetch-depth: 0\n/)
})
