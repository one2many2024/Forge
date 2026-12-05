// Item 4 review fixes, script half: `forge-qa.mjs table` (the build sign-off's Markdown QA table) and
// `forge-qa.mjs refute --input <file>` (reason and evidence read from a JSON file, never from argv),
// both exercised by spawning the CLI.
//
// @mutation-verified
//   Each mutation was applied to scripts/forge-qa*.mjs, this file was run, and the file restored
//   (all 9 pass again after each restore):
//   - Rendered every pass row as plain "✅ pass" (no "· n refuted"): "table: a ran result renders…"
//     failed.
//   - Dropped the `|` escape in the table cell helper: "table: a ran result renders…" failed (the
//     message split the row into extra cells).
//   - Removed the `table` dispatch from main: all four "table:" tests failed (exit 2, usage).
//   - `if (!roots.some(` -> `if (false && !roots.some(` (any --input path accepted): "refute --input:
//     a file outside the OS tmpdir and the repo's .a5c/ is rejected" failed.
//   - Skipped the argv --id/--votes vs file check: "refute --input: --id/--votes on argv must match…"
//     failed.
//   - Kept the input file after reading (no rmSync): "refute --input: a file under the repo .a5c/
//     records … and deletes the input" failed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const CLI = path.join(ROOT, 'scripts', 'forge-qa.mjs')
const BRANCH = 'feat/x'
const SLUG = 'feat-x'
const PREVIEW = 'https://myapp-1hlb29aad-acme.vercel.app'

function sandbox() {
  const base = mkdtempSync(path.join(os.tmpdir(), 'forge-qa-table-'))
  const tmp = path.join(base, 'tmp')
  const cwd = path.join(base, 'repo')
  mkdirSync(tmp, { recursive: true })
  mkdirSync(path.join(cwd, '.a5c', 'forge'), { recursive: true })
  return { base, tmp, cwd, done: () => rmSync(base, { recursive: true, force: true }) }
}
function cli(box, args) {
  // TMP/TEMP/TMPDIR point os.tmpdir() at the sandbox's own tmp dir, a sibling of the repo.
  const env = { ...process.env, TMP: box.tmp, TEMP: box.tmp, TMPDIR: box.tmp }
  delete env.VERCEL_AUTOMATION_BYPASS_SECRET
  const r = spawnSync(process.execPath, [CLI, ...args, '--cwd', box.cwd, '--branch', BRANCH], { env, encoding: 'utf8' })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}
const enable = (box) => writeFileSync(path.join(box.cwd, '.a5c', 'forge.json'), JSON.stringify({ qa: { enabled: true } }))
const writeResult = (box, result) => writeFileSync(path.join(box.cwd, '.a5c', 'forge', 'qa.result.json'), JSON.stringify(result))
const readResult = (box) => JSON.parse(readFileSync(path.join(box.cwd, '.a5c', 'forge', 'qa.result.json'), 'utf8'))

const f = (o = {}) => ({
  id: 'root-desktop-1', signature: `console-error|${PREVIEW}|boom`, type: 'console-error', severity: 'MEDIUM', origin: PREVIEW,
  thirdParty: false, message: 'boom', selector: null, screenshot: `docs/pr/${SLUG}/qa/root-desktop.png`, ...o,
})
const ranResult = (rows) => ({
  schema: 1, status: 'ran', reason: null, configured: true, branch: BRANCH, testedSha: 'a'.repeat(40), url: PREVIEW,
  origin: PREVIEW, source: 'deployment', strictThirdParty: false, viewports: ['desktop'], routes: ['/'], open: [],
  notCovered: [], screenshotsDir: `docs/pr/${SLUG}/qa`, rows, refutations: [],
})
const REFUTED = { reason: 'extension noise', evidence: 'src/a.ts:1', votes: '2/3' }

// ── table ────────────────────────────────────────────────────────────────────
test('table: not configured prints one line and exits 0', () => {
  const box = sandbox()
  try {
    const r = cli(box, ['table'])
    assert.equal(r.code, 0)
    assert.equal(r.stdout.trim().split('\n').length, 1)
    assert.match(r.stdout, /Preview QA: not configured/)
  } finally { box.done() }
})

test('table: a missing result and a skipped result each print one ⚠️ skipped line, exit 0', () => {
  const box = sandbox()
  try {
    enable(box)
    const missing = cli(box, ['table'])
    assert.equal(missing.code, 0)
    assert.match(missing.stdout, /Preview QA: ⚠️ skipped — QA did not run \(qa\.result\.json missing\)/)
    writeResult(box, { ...ranResult([]), status: 'skipped', reason: 'Playwright not installed in target repo' })
    const skipped = cli(box, ['table'])
    assert.equal(skipped.code, 0)
    assert.equal(skipped.stdout.trim(), 'Preview QA: ⚠️ skipped — Playwright not installed in target repo')
  } finally { box.done() }
})

test('table: a ran result renders route, viewport, status (pass · n refuted), escaped failing findings and screenshot', () => {
  const box = sandbox()
  try {
    enable(box)
    writeResult(box, ranResult([
      { route: '/', viewport: 'desktop', httpStatus: 200, screenshot: `docs/pr/${SLUG}/qa/root-desktop.png`, findings: [f({ message: 'a | b <img src=x>' })] },
      { route: '/settings', viewport: 'mobile', httpStatus: 200, screenshot: `docs/pr/${SLUG}/qa/settings-mobile.png`, findings: [f({ id: 's-1', refuted: REFUTED })] },
      { route: '/about', viewport: 'desktop', httpStatus: 200, screenshot: null, findings: [] },
    ]))
    const r = cli(box, ['table'])
    assert.equal(r.code, 0)
    const lines = r.stdout.trim().split('\n')
    assert.match(lines[0], /^\| Route \| Viewport \| Status \| Failing findings \| Screenshot \|$/)
    assert.match(lines[1], /^\|( ?-+ ?\|){5}$/)
    const cells = (l) => l.replace(/\\\|/g, '\u0000').split('|').slice(1, -1).map((c) => c.trim())
    for (const l of lines.slice(2)) assert.equal(cells(l).length, 5, `five cells: ${l}`)
    const [fail, refuted, clean] = lines.slice(2).map(cells)
    assert.equal(fail[2], '❌ fail')
    assert.ok(fail[3].includes('a \u0000 b'), 'the pipe in the message is escaped')
    assert.ok(fail[3].startsWith('`'), 'markup in the message is a code span')
    assert.equal(fail[4], `docs/pr/${SLUG}/qa/root-desktop.png`)
    assert.equal(refuted[2], '✅ pass · 1 refuted')
    assert.equal(refuted[3], '—')
    assert.equal(clean[2], '✅ pass')
    assert.equal(clean[4], '—')
  } finally { box.done() }
})

test('table: a ran result with no rows is a one-line ⚠️ open, exit 0', () => {
  const box = sandbox()
  try {
    enable(box)
    writeResult(box, ranResult([]))
    const r = cli(box, ['table'])
    assert.equal(r.code, 0)
    assert.equal(r.stdout.trim(), 'Preview QA: ⚠️ open — QA ran but recorded no rows')
  } finally { box.done() }
})

// ── refute --input ───────────────────────────────────────────────────────────
function refuteBox() {
  const box = sandbox()
  enable(box)
  mkdirSync(path.join(box.cwd, 'src'), { recursive: true })
  writeFileSync(path.join(box.cwd, 'src', 'a.ts'), 'x\ny\n')
  writeResult(box, ranResult([{ route: '/', viewport: 'desktop', httpStatus: 200, screenshot: null, findings: [f()] }]))
  return box
}
const input = (dir, name, obj) => { const p = path.join(dir, name); writeFileSync(p, typeof obj === 'string' ? obj : JSON.stringify(obj)); return p }
const GOOD = { id: 'root-desktop-1', reason: 'noise $(env) `id` "q"', evidence: 'src/a.ts:1', votes: '2/3' }

test('refute --input: a file under the repo .a5c/ records the refutation verbatim and deletes the input', () => {
  const box = refuteBox()
  try {
    const p = input(path.join(box.cwd, '.a5c', 'forge'), 'qa.refute.root-desktop-1.json', GOOD)
    const r = cli(box, ['refute', '--phase', 'verify', '--input', p, '--id', 'root-desktop-1', '--votes', '2/3'])
    assert.equal(r.code, 0, r.stdout + r.stderr)
    assert.equal(JSON.parse(r.stdout.trim()).ok, true)
    const got = readResult(box).rows[0].findings[0].refuted
    assert.deepEqual(got, { reason: GOOD.reason, evidence: 'src/a.ts:1', votes: '2/3' })
    assert.ok(!existsSync(p), 'the input file is removed after reading')
  } finally { box.done() }
})

test('refute --input: a file under the OS tmpdir works without --id/--votes on argv', () => {
  const box = refuteBox()
  try {
    const p = input(box.tmp, 'refute.json', GOOD)
    const r = cli(box, ['refute', '--phase', 'verify', '--input', p])
    assert.equal(r.code, 0, r.stdout + r.stderr)
    assert.equal(readResult(box).rows[0].findings[0].refuted.reason, GOOD.reason)
  } finally { box.done() }
})

test('refute --input: a file outside the OS tmpdir and the repo\'s .a5c/ is rejected', () => {
  const box = refuteBox()
  try {
    const before = readFileSync(path.join(box.cwd, '.a5c', 'forge', 'qa.result.json'), 'utf8')
    const p = input(box.cwd, 'refute.json', GOOD)
    const r = cli(box, ['refute', '--phase', 'verify', '--input', p])
    assert.equal(r.code, 2)
    assert.match(JSON.parse(r.stdout.trim()).reason, /--input must be under/)
    assert.equal(readFileSync(path.join(box.cwd, '.a5c', 'forge', 'qa.result.json'), 'utf8'), before)
  } finally { box.done() }
})

test('refute --input: --id/--votes on argv must match the file; bad JSON and missing fields are rejected', () => {
  const box = refuteBox()
  try {
    const cases = [
      [['--id', 'other-1'], GOOD, /--id/],
      [['--votes', '3/3'], GOOD, /--votes/],
      [[], 'not json {', /not a JSON object/],
      [[], { ...GOOD, evidence: undefined }, /--evidence/],
      [[], { ...GOOD, reason: 7 }, /must be strings/],
    ]
    for (const [extra, body, re] of cases) {
      const p = input(box.tmp, 'refute.json', body)
      const r = cli(box, ['refute', '--phase', 'verify', '--input', p, ...extra])
      assert.equal(r.code, 2, `${re}: ${r.stdout}`)
      assert.match(JSON.parse(r.stdout.trim()).reason, re)
    }
    assert.ok(!readResult(box).rows[0].findings[0].refuted, 'nothing recorded')
  } finally { box.done() }
})

test('refute --input still requires --phase verify on argv', () => {
  const box = refuteBox()
  try {
    const p = input(box.tmp, 'refute.json', { ...GOOD, phase: 'verify' })
    const r = cli(box, ['refute', '--input', p])
    assert.equal(r.code, 2)
    assert.match(JSON.parse(r.stdout.trim()).reason, /Verify phase/)
  } finally { box.done() }
})
