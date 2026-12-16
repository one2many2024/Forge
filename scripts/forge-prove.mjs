#!/usr/bin/env node
// forge-prove.mjs — proven findings. A reviewer's finding is a claim; this script turns it into a
// proof, or says why it could not, and the caller never types the status.
//
// The method is adapted, in our own words, from anthropics/claude-quickstarts
// pr-review-crew/GUIDE.md (MIT, e8af19b80b483eb805b54e1559a3498a32006535): "Prove each bug",
// "The skeptic", "Fix the code", "Review the fix", "Repair a failed fix". No prompt or code was
// copied; the rules below are Forge's own.
//
//   config     print the prove block of .a5c/forge.json, with its defaults ({ enabled, max,
//              minScore, warnings }).
//   run        --input <file> [--min-score n]: run one proof test (written by a verifier agent in the
//              repo's own framework) twice on the head, then a control, and record proven /
//              not-reproduced / invalid, the 1–5 worth-fixing score and fix / set-aside in
//              <dir>/prove/<id>.json.
//   check-fix  --id <id>: after the fix, re-run the UNCHANGED proof test once at HEAD and record
//              fixed / not-fixed / test-changed / not-proven with the commit.
//   record     --input <file>: write the ledger index <dir>/findings.json — every finding's id,
//              path (prove / vote / over-cap) and votes. Proof and fix fields in the input are
//              ignored: they come only from the records `run` and `check-fix` write.
//   line       print the run summary's line: Findings: N raised · P proven · F fixed · S set
//              aside · V voted (R refuted).
//
// forge-evidence.mjs (proof type `finding`, the Proven findings rows) and forge-summary.mjs (the
// Findings line) import loadLedger / gradeFinding / findingsLine from here.
//
// Every subcommand but `line` prints ONE JSON line and exits 0; a usage error exits 2. Zero dependencies.
// Every subprocess runs with shell: false and, for proof tests, without the host's secrets.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// ── the rules (pure) ─────────────────────────────────────────────────────────
export const PROVE_DEFAULTS = Object.freeze({ enabled: true, max: 8, minScore: 3 })
// The reviewers whose CRITICAL/HIGH/MEDIUM findings are bug claims a test can prove. Performance,
// cleanup, design and the cross-model lens keep the skeptic vote.
export const PROVE_REVIEWERS = Object.freeze(['code-reviewer', 'security-reviewer', 'typescript-reviewer',
  'silent-failure-hunter', 'database-reviewer', 'ui-reviewer'])
export const ID_RE = /^F\d{1,4}$/
const MAX_CAP = 50

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// .a5c/forge.json → prove. A bad value is dropped with a warning; the default stands.
export function parseProveConfig(forgeJson) {
  const out = { ...PROVE_DEFAULTS, warnings: [] }
  const p = isObj(forgeJson) ? forgeJson.prove : undefined
  if (p === undefined) return out
  if (!isObj(p)) { out.warnings.push('prove must be an object; using the defaults'); return out }
  if (p.enabled !== undefined) {
    if (typeof p.enabled === 'boolean') out.enabled = p.enabled
    else out.warnings.push(`prove.enabled must be true or false; using ${PROVE_DEFAULTS.enabled}`)
  }
  if (p.max !== undefined) {
    if (Number.isInteger(p.max) && p.max >= 0 && p.max <= MAX_CAP) out.max = p.max
    else out.warnings.push(`prove.max must be an integer from 0 to ${MAX_CAP}; using ${PROVE_DEFAULTS.max}`)
  }
  if (p.minScore !== undefined) {
    if (Number.isInteger(p.minScore) && p.minScore >= 1 && p.minScore <= 5) out.minScore = p.minScore
    else out.warnings.push(`prove.minScore must be an integer from 1 to 5; using ${PROVE_DEFAULTS.minScore}`)
  }
  return out
}

// Which findings get proved. Must stay identical to splitForProof in workflows/forge-auto.js
// (tests/forge-auto-prove.test.mjs compares the two). Over the cap → "not proved (over cap)".
export function selectForProof(findings, max) {
  const RANK = { CRITICAL: 0, HIGH: 1, MEDIUM: 2 }
  const list = Array.isArray(findings) ? findings : []
  const provable = (f) => !!f && PROVE_REVIEWERS.includes(f.reviewer) && Object.prototype.hasOwnProperty.call(RANK, f.severity)
  const cand = list.filter(provable)
  const ranked = cand.map((f, i) => [f, i]).sort((a, b) => RANK[a[0].severity] - RANK[b[0].severity] || a[1] - b[1]).map((x) => x[0])
  const n = typeof max === 'number' && max > 0 ? Math.floor(max) : 0
  return { prove: ranked.slice(0, n), overCap: ranked.slice(n), vote: list.filter((f) => !provable(f)) }
}

// The proof test's failing assertion must carry this marker in its message: it ties the failure
// to the finding, so a crash, a broken fixture or another bug's assertion never counts.
export const proofMarker = (id) => `FORGE-PROOF:${id}`

// Output that means the test never reached its assertion: it could not load or set up.
const SETUP_RE = /ERR_MODULE_NOT_FOUND|Cannot find module|Test suite failed to run|ModuleNotFoundError|ImportError|SyntaxError|Cannot use import statement outside a module|ERR_UNKNOWN_FILE_EXTENSION|Failed to load url|error TS\d{4}/

// What one run shows, kept in the record so a reader can recompute the class without the output.
export function observe(r, marker) {
  const out = `${(r && r.stdout) || ''}\n${(r && r.stderr) || ''}`.replace(/\r\n?/g, '\n')
  return {
    code: r && typeof r.code === 'number' ? r.code : null,
    error: (r && r.error) || null,
    setupSeen: SETUP_RE.test(out),
    markerSeen: new RegExp(`${escapeRe(marker)}(?![0-9])`).test(out),
    excerpt: out.trim().slice(-1500),
  }
}
export function classOf(o) {
  if (!o || o.error || typeof o.code !== 'number') return 'error'
  if (o.code === 0) return 'pass'
  if (o.setupSeen) return 'setup'
  return o.markerSeen ? 'assertion' : 'other'
}
// pass | assertion (failed on its own marker) | setup (import/setup error) | other | error
export const classifyRun = (r, marker) => classOf(observe(r, marker))

// head: the two head runs' classes; base: the class at the base commit, or null when the finding's
// file does not exist there; sanity: the sanity case's class at the head, or null when none.
export function decideProof({ head, base, sanity }) {
  const h = Array.isArray(head) ? head : []
  if (h.length !== 2) return { status: 'invalid', reason: 'the proof test did not run twice on the head', control: null }
  if (h.includes('setup')) return { status: 'invalid', reason: 'an import or setup error on the head, not an assertion failure', control: null }
  if (h.includes('error')) return { status: 'invalid', reason: 'the proof test errored or timed out on the head', control: null }
  if (h.includes('other')) return { status: 'invalid', reason: 'the proof test failed without its FORGE-PROOF assertion', control: null }
  if (h[0] !== h[1]) return { status: 'not-reproduced', reason: 'flaky: the two runs on the head differ', control: null }
  if (h[0] === 'pass') return { status: 'not-reproduced', reason: 'the proof test passes on the head', control: null }
  if (base === 'pass') return { status: 'proven', reason: 'fails twice on the head for its assertion and passes at the base commit', control: 'base' }
  if (base !== null && base !== undefined && base !== 'setup') {
    return { status: 'invalid', reason: `failing control: the proof test does not pass at the base commit (${base})`, control: 'base' }
  }
  if (sanity === null || sanity === undefined) {
    return { status: 'invalid', reason: 'no control: the test cannot run at the base commit and no sanity case was given', control: null }
  }
  if (sanity !== 'pass') return { status: 'invalid', reason: `failing control: the sanity case does not pass on the head (${sanity})`, control: 'sanity' }
  return { status: 'proven', reason: 'fails twice on the head for its assertion; the finding\'s code is new and its sanity case passes', control: 'sanity' }
}

// Worth fixing, 1–5: below minScore a proven finding is set aside (proven, low value) and listed.
// A missing or out-of-range score never sets a proven bug aside.
export function worthFixing(score, minScore) {
  const min = Number.isInteger(minScore) && minScore >= 1 && minScore <= 5 ? minScore : PROVE_DEFAULTS.minScore
  if (!(Number.isInteger(score) && score >= 1 && score <= 5)) return { decision: 'fix', score: null, note: 'no valid score (1–5): a proven bug is fixed' }
  return score >= min ? { decision: 'fix', score, note: '' } : { decision: 'set-aside', score, note: `set aside (proven, low value): score ${score} < minScore ${min}` }
}

// The proof status, recomputed from a record's raw runs: a status or class written into the record
// is never read.
export function recomputeProof(rec) {
  const runs = rec && rec.proof && rec.proof.runs
  if (!runs || !Array.isArray(runs.head)) return { status: 'invalid', reason: 'no proof runs recorded', control: null }
  return decideProof({ head: runs.head.map(classOf), base: runs.base ? classOf(runs.base) : null, sanity: runs.sanity ? classOf(runs.sanity) : null })
}

// ── I/O helpers ──────────────────────────────────────────────────────────────
const readText = (p) => fs.readFileSync(p, 'utf8').replace(/^﻿/, '')
const readJson = (p) => JSON.parse(readText(p))
const posix = (p) => String(p).replace(/\\/g, '/')
export const sha256File = (p) => { try { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex') } catch { return null } }

// A relative path that stays inside the repo: no absolute path, no "..", no leading dash.
export function safeRelPath(p) {
  if (typeof p !== 'string' || !p || p.length > 300 || /[\0\r\n]/.test(p)) return false
  const f = posix(p)
  if (f.startsWith('/') || f.startsWith('-') || /^[A-Za-z]:/.test(f)) return false
  return !f.split('/').some((s) => s === '..')
}
const isArgv = (a) => Array.isArray(a) && a.length > 0 && a.length <= 64 && a.every((x) => typeof x === 'string' && x.length > 0 && x.length < 4096 && !/[\0\r\n]/.test(x))

// The proof test sees no host secret: anything that looks like a key, token or password is
// dropped, and the run is marked as CI.
const SECRET_ENV_RE = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|PRIVATE|SESSION|COOKIE|AUTH|DSN|CONNECTION_?STRING|DATABASE_URL|WEBHOOK/i
export function scrubbedEnv(env = process.env) {
  const out = {}
  for (const [k, v] of Object.entries(env)) if (!SECRET_ENV_RE.test(k)) out[k] = v
  delete out.NODE_TEST_CONTEXT // a child `node --test` would otherwise talk the parent runner's protocol
  return { ...out, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1', FORGE_PROVE: '1' }
}

// Spawn without a shell. On Windows a bare npm/npx is a .cmd shim Node will not spawn without a
// shell, so those two are re-pointed at npm's own JS entry under this Node.
export function runArgv(argv, { cwd, timeoutMs }) {
  let file = argv[0]
  let rest = argv.slice(1)
  if (process.platform === 'win32' && (file === 'npm' || file === 'npx')) {
    const cli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', `${file}-cli.js`)
    if (fs.existsSync(cli)) { rest = [cli, ...rest]; file = process.execPath }
  }
  const r = spawnSync(file, rest, { cwd, env: scrubbedEnv(), shell: false, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 * 1024 * 1024, windowsHide: true })
  return {
    code: typeof r.status === 'number' ? r.status : null,
    error: r.error ? (r.error.code === 'ETIMEDOUT' ? `timed out after ${Math.round(timeoutMs / 1000)}s` : r.error.message) : (r.signal ? `killed by ${r.signal}` : null),
    stdout: String(r.stdout || ''),
    stderr: String(r.stderr || ''),
  }
}

function makeGit(cwd) {
  return (...a) => { try { return execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return '' } }
}
function gitOk(cwd, ...a) {
  try { execFileSync('git', a, { cwd, stdio: 'ignore' }); return true } catch { return false }
}
function mergeBase(cwd, base) {
  const git = makeGit(cwd)
  const ref = /^origin\//.test(base) ? base : (git('rev-parse', '--verify', '--quiet', `origin/${base}`) ? `origin/${base}` : base)
  return git('merge-base', ref, 'HEAD') || null
}

// Run the proof test at the base commit, in a throwaway worktree that holds the base's files plus
// the proof test. node_modules is linked in (never copied); the link is removed before the
// worktree is, so nothing behind it is ever deleted. null = could not set up the worktree.
function runAtBase(cwd, mb, testFile, cmd, timeoutMs) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-prove-'))
  const wt = path.join(tmp, 'base')
  const link = path.join(wt, 'node_modules')
  let linked = false
  try {
    if (!gitOk(cwd, 'worktree', 'add', '--detach', wt, mb)) return null
    fs.mkdirSync(path.dirname(path.join(wt, testFile)), { recursive: true })
    fs.copyFileSync(path.join(cwd, testFile), path.join(wt, testFile))
    const nm = path.join(cwd, 'node_modules')
    if (fs.existsSync(nm) && !fs.existsSync(link)) {
      try { fs.symlinkSync(nm, link, process.platform === 'win32' ? 'junction' : 'dir'); linked = true } catch { /* runs without */ }
    }
    return runArgv(cmd, { cwd: wt, timeoutMs })
  } finally {
    let safe = true
    if (linked) {
      try { fs.unlinkSync(link) } catch { /* checked below */ }
      try { fs.lstatSync(link); safe = false } catch { /* gone */ }
    }
    if (safe) {
      gitOk(cwd, 'worktree', 'remove', '--force', wt)
      gitOk(cwd, 'worktree', 'prune')
      try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { /* best effort */ }
    } else {
      console.error(`[forge-prove] left ${wt} in place: its node_modules link could not be removed safely`)
    }
  }
}

// ── the ledger ───────────────────────────────────────────────────────────────
// <dir>/findings.json is the index (`record`): only these fields are read from it. Each
// <dir>/prove/<id>.json is a record written by `run` and `check-fix`; a finding's proof, score and
// fix come only from there, and its proof status is recomputed from the raw runs.
const PATHS = ['prove', 'vote', 'over-cap']
function indexEntry(x) {
  if (!isObj(x) || !ID_RE.test(String(x.id || ''))) return null
  return {
    id: x.id,
    severity: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(x.severity) ? x.severity : 'LOW',
    file: safeRelPath(x.file) ? posix(x.file) : '',
    line: Number.isInteger(x.line) && x.line >= 0 ? x.line : 0,
    summary: String(x.summary || '').slice(0, 300),
    reviewer: String(x.reviewer || '').slice(0, 60),
    path: PATHS.includes(x.path) ? x.path : 'vote',
    votes: Number.isInteger(x.votes) && x.votes >= 0 ? x.votes : 0,
    real: x.real === true,
  }
}
// null when nothing was recorded; otherwise every finding, index order first.
export function loadLedger(dir) {
  let index = []
  try { index = (readJson(path.join(dir, 'findings.json')).findings || []).map(indexEntry).filter(Boolean) } catch { /* none */ }
  const records = new Map()
  let names = []
  try { names = fs.readdirSync(path.join(dir, 'prove')).filter((n) => /^F\d{1,4}\.json$/.test(n)) } catch { /* none */ }
  for (const n of names) {
    try {
      const r = readJson(path.join(dir, 'prove', n))
      if (isObj(r) && r.id === n.slice(0, -5)) records.set(r.id, r)
    } catch { /* an unreadable record proves nothing */ }
  }
  if (!index.length && !records.size) return null
  const seen = new Set(index.map((e) => e.id))
  const extra = [...records.keys()].filter((id) => !seen.has(id)).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))
    .map((id) => indexEntry({ ...records.get(id).finding, id, path: 'prove' }))
  return [...index, ...extra].map((e) => ({ ...e, record: records.get(e.id) || null }))
}
export const isProven = (e) => !!(e && e.record && recomputeProof(e.record).status === 'proven')
export const lastFix = (e) => (e && e.record && Array.isArray(e.record.fix) && e.record.fix.length ? e.record.fix[e.record.fix.length - 1] : null)
const decisionOf = (e) => worthFixing(e.record.score, e.record.minScore).decision

export function findingsLine(ledger) {
  if (!Array.isArray(ledger)) return 'Findings: not recorded'
  const proven = ledger.filter(isProven)
  const setAside = proven.filter((e) => decisionOf(e) === 'set-aside')
  const fixed = proven.filter((e) => decisionOf(e) === 'fix' && (lastFix(e) || {}).status === 'fixed')
  const voted = ledger.filter((e) => e.votes > 0)
  return `Findings: ${ledger.length} raised · ${proven.length} proven · ${fixed.length} fixed · ${setAside.length} set aside · ` +
    `${voted.length} voted (${voted.filter((e) => !e.real).length} refuted)`
}

// Re-run a record's proof test once at the head (scrubbed env, no shell) and classify it.
export function rerunProof(rec, { cwd, timeoutMs = 300000 }) {
  return classOf(observe(runArgv(rec.cmd, { cwd, timeoutMs }), proofMarker(rec.id)))
}

// The `finding` evidence type. ✅ pass: proven (recomputed) and the unchanged proof test passes
// now. ❌ fail: proven and it does not. ⚠️ open: anything not proven. Nothing an agent wrote — a
// status in evidence.json, a proof or fix in the index — is read.
export function gradeFinding(e, { cwd, timeoutMs, rerun = rerunProof } = {}) {
  if (!e) return { status: 'open', note: 'not in the findings ledger' }
  const rec = e.record
  const proof = rec ? recomputeProof(rec) : null
  if (!proof || proof.status !== 'proven') {
    const why = proof ? (proof.status === 'not-reproduced' ? 'not reproduced' : 'invalid test')
      : e.path === 'over-cap' ? 'not proved (over cap)' : e.path === 'prove' ? 'no proof recorded'
        : e.votes > 0 ? (e.real ? 'voted real' : 'voted (refuted)') : 'not voted'
    return { status: 'open', note: `${e.id}: ${why}` }
  }
  if (!rec.test || sha256File(path.join(cwd, rec.test.file)) !== rec.test.sha256) {
    return { status: 'fail', note: `${e.id}: proven; the proof test changed since the proof (or is missing)` }
  }
  if (rerun(rec, { cwd, timeoutMs }) === 'pass') return { status: 'pass', note: `${e.id}: proven and fixed` }
  const fix = lastFix(e)
  const why = decisionOf(e) === 'set-aside' ? ' (set aside (proven, low value))' : fix && fix.status !== 'fixed' ? ' (proven, fix failed)' : ''
  return { status: 'fail', note: `${e.id}: proven and not fixed${why}` }
}

// ── CLI ──────────────────────────────────────────────────────────────────────
function cliContext(argv) {
  const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d }
  const cwd = path.resolve(arg('--cwd', process.cwd()))
  const dir = path.resolve(cwd, arg('--dir', path.join('.a5c', 'forge')))
  return { arg, cwd, dir, proveDir: path.join(dir, 'prove'), timeoutMs: (Number(arg('--timeout', '300')) || 300) * 1000 }
}
function loadForgeJson(cwd) { try { return readJson(path.join(cwd, '.a5c', 'forge.json')) } catch { return null } }
const recordPath = (ctx, id) => path.join(ctx.proveDir, `${id}.json`)
function writeRecord(ctx, rec) {
  fs.mkdirSync(ctx.proveDir, { recursive: true })
  fs.writeFileSync(recordPath(ctx, rec.id), JSON.stringify(rec, null, 2) + '\n')
}

function validateRunInput(x) {
  if (!isObj(x)) return 'bad input: not a JSON object'
  if (!ID_RE.test(String(x.id || ''))) return 'bad input: id must look like F1'
  if (!isObj(x.finding) || !safeRelPath(x.finding.file)) return 'bad input: finding.file must be a path inside the repo'
  if (!isObj(x.test) || !safeRelPath(x.test.file) || typeof x.test.name !== 'string' || !x.test.name) return 'bad input: test.file must be a path inside the repo, with a test.name'
  if (!isArgv(x.cmd)) return 'bad input: cmd must be an argv array of strings (no shell)'
  if (x.sanityCmd !== undefined && x.sanityCmd !== null && !isArgv(x.sanityCmd)) return 'bad input: sanityCmd must be an argv array of strings (no shell)'
  return null
}

function cmdRun(ctx) {
  const inArg = ctx.arg('--input', null)
  if (!inArg) return { usage: 'run needs --input <file>' }
  const inPath = path.resolve(ctx.cwd, inArg)
  let x
  try { x = readJson(inPath) } catch (e) { return { status: 'invalid', reason: `bad input: unreadable (${String(e.message).split('\n')[0]})` } }
  const bad = validateRunInput(x)
  if (bad) return { id: x && ID_RE.test(String(x.id || '')) ? x.id : null, status: 'invalid', reason: bad }
  const id = x.id
  const marker = proofMarker(id)
  const testFile = posix(x.test.file)
  const once = (cmd, cwd) => observe(runArgv(cmd, { cwd, timeoutMs: ctx.timeoutMs }), marker)
  const head = fs.existsSync(path.join(ctx.cwd, testFile)) ? [once(x.cmd, ctx.cwd), once(x.cmd, ctx.cwd)]
    : [{ code: null, error: `proof test not found: ${testFile}`, setupSeen: false, markerSeen: false, excerpt: '' }, { code: null, error: 'not run', setupSeen: false, markerSeen: false, excerpt: '' }]
  let base = null
  let sanity = null
  const failingTwice = head.every((o) => classOf(o) === 'assertion')
  if (failingTwice) {
    const mb = mergeBase(ctx.cwd, ctx.arg('--base', 'main'))
    if (mb && gitOk(ctx.cwd, 'cat-file', '-e', `${mb}:${posix(x.finding.file)}`)) {
      const r = runAtBase(ctx.cwd, mb, testFile, x.cmd, ctx.timeoutMs)
      if (r) base = observe(r, marker)
    }
    const baseClass = base ? classOf(base) : null
    if ((baseClass === null || baseClass === 'setup') && x.sanityCmd) sanity = once(x.sanityCmd, ctx.cwd)
  }
  const proof = decideProof({ head: head.map(classOf), base: base ? classOf(base) : null, sanity: sanity ? classOf(sanity) : null })
  const tag = (o) => (o ? { class: classOf(o), ...o } : null)
  const ms = Number(ctx.arg('--min-score', NaN))
  const minScore = Number.isInteger(ms) && ms >= 1 && ms <= 5 ? ms : parseProveConfig(loadForgeJson(ctx.cwd)).minScore
  const worth = proof.status === 'proven' ? worthFixing(x.score, minScore) : null
  const rec = {
    schema: 1, id, finding: x.finding, test: { file: testFile, name: x.test.name, sha256: sha256File(path.join(ctx.cwd, testFile)) },
    cmd: x.cmd, sanityCmd: x.sanityCmd || null,
    proof: { ...proof, runs: { head: head.map(tag), base: tag(base), sanity: tag(sanity) } },
    score: Number.isInteger(x.score) ? x.score : null, scoreReason: String(x.scoreReason || '').slice(0, 300), minScore,
    decision: worth ? worth.decision : null,
  }
  writeRecord(ctx, rec)
  // The input is consumed when it lives in the prove dir (where the agent is told to write it).
  if (path.dirname(inPath) === ctx.proveDir) { try { fs.unlinkSync(inPath) } catch { /* already gone */ } }
  return { id, status: proof.status, reason: proof.reason, control: proof.control, score: rec.score, decision: rec.decision }
}

// Re-run the UNCHANGED proof test once at HEAD. A test edited since the proof is never "fixed".
function cmdCheckFix(ctx) {
  const id = ctx.arg('--id', '')
  if (!ID_RE.test(id)) return { usage: 'check-fix needs --id F<n>' }
  let rec
  try { rec = readJson(recordPath(ctx, id)) } catch { return { id, status: 'not-proven', commit: null, reason: `no proof record for ${id}` } }
  if (recomputeProof(rec).status !== 'proven') return { id, status: 'not-proven', commit: null, reason: `${id} was not proven` }
  const git = makeGit(ctx.cwd)
  let status
  let reason
  if (!rec.test || sha256File(path.join(ctx.cwd, rec.test.file)) !== rec.test.sha256) {
    status = 'test-changed'
    reason = 'the proof test changed since the proof (or is missing): a fix never edits it'
  } else {
    const cls = rerunProof(rec, { cwd: ctx.cwd, timeoutMs: ctx.timeoutMs })
    status = cls === 'pass' ? 'fixed' : 'not-fixed'
    reason = cls === 'pass' ? 'the unchanged proof test passes' : `the proof test still does not pass (${cls})`
  }
  const commit = git('rev-parse', 'HEAD') || null
  const paths = [rec.finding && rec.finding.file, rec.test && rec.test.file].filter((f) => safeRelPath(f)).map(posix)
  const uncommitted = paths.length ? !!git('status', '--porcelain', '--', ...paths) : false
  rec.fix = [...(Array.isArray(rec.fix) ? rec.fix : []), { status, commit, uncommitted, at: new Date().toISOString() }]
  writeRecord(ctx, rec)
  if (status === 'fixed' && uncommitted) reason += '; the fix or the proof test is not committed yet'
  return { id, status, commit: status === 'fixed' ? commit : null, reason }
}

// The ledger index. Only whitelisted fields are kept: a proof, fix or status in the input is dropped.
function cmdRecord(ctx) {
  const inArg = ctx.arg('--input', null)
  if (!inArg) return { usage: 'record needs --input <file>' }
  const inPath = path.resolve(ctx.cwd, inArg)
  let x
  try { x = readJson(inPath) } catch (e) { return { ok: false, recorded: 0, reason: `unreadable input (${String(e.message).split(/\r?\n/)[0]})`, line: findingsLine(loadLedger(ctx.dir)) } }
  const list = isObj(x) && Array.isArray(x.findings) ? x.findings : []
  const kept = []
  const ids = new Set()
  for (const f of list) {
    const e = indexEntry(f)
    if (e && !ids.has(e.id)) { ids.add(e.id); kept.push(e) }
  }
  fs.mkdirSync(ctx.dir, { recursive: true })
  fs.writeFileSync(path.join(ctx.dir, 'findings.json'), JSON.stringify({ schema: 1, recordedAt: new Date().toISOString(), findings: kept }, null, 2) + '\n')
  if (path.dirname(inPath) === ctx.proveDir) { try { fs.unlinkSync(inPath) } catch { /* already gone */ } }
  return { ok: true, recorded: kept.length, rejected: list.length - kept.length, line: findingsLine(loadLedger(ctx.dir)) }
}

function main(argv) {
  const sub = argv[0] && !argv[0].startsWith('--') ? argv[0] : null
  const ctx = cliContext(argv.slice(1))
  let out
  try {
    if (sub === 'config') out = parseProveConfig(loadForgeJson(ctx.cwd))
    else if (sub === 'run') out = cmdRun(ctx)
    else if (sub === 'check-fix') out = cmdCheckFix(ctx)
    else if (sub === 'record') out = cmdRecord(ctx)
    else if (sub === 'line') { console.log(findingsLine(loadLedger(ctx.dir))); return 0 }
    else out = { usage: `unknown subcommand "${sub}" (want: config | run | check-fix | record | line)` }
  } catch (e) {
    out = { status: 'invalid', reason: `forge-prove failed: ${String((e && e.message) || e).split('\n')[0]}` }
  }
  if (out && out.usage) { console.error(`[forge-prove] ${out.usage}`); return 2 }
  console.log(JSON.stringify(out))
  return 0
}

const self = fileURLToPath(import.meta.url)
const invoked = process.argv[1] ? path.resolve(process.argv[1]) : ''
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)
if (invoked && same(invoked, self)) process.exitCode = main(process.argv.slice(2))
