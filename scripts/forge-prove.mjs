#!/usr/bin/env node
// forge-prove.mjs — proven findings. A reviewer's finding is a claim; this script turns it into a
// proof, or says why it could not, and the caller never types the status.
//
// The method is adapted, in our own words, from anthropics/claude-quickstarts
// pr-review-crew/GUIDE.md (MIT, e8af19b80b483eb805b54e1559a3498a32006535): "Prove each bug",
// "The skeptic", "Fix the code", "Review the fix", "Repair a failed fix". No prompt or code was
// copied; the rules below are Forge's own.
//
//   config     [--reset] print the prove block of .a5c/forge.json, with its defaults ({ enabled,
//              max, minScore, warnings }); --reset first clears the previous run's ledger.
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

// The proof test's failing assertion must carry this marker in its message (never in the test's
// name): it ties the failure to the finding. It is a strong signal, not a proof: a runner that
// prints source around an error (a code frame, a pytest traceback) can show the marker too.
export const proofMarker = (id) => `FORGE-PROOF:${id}`

// Loader and runner errors: the test never ran, whatever else the output shows.
const RUNNER_SETUP_RE = /ERR_MODULE_NOT_FOUND|Cannot find module|Test suite failed to run|ImportError while importing test module|Cannot use import statement outside a module|ERR_UNKNOWN_FILE_EXTENSION|Failed to load url|error TS\d{4}/
// Errors that are usually a load failure but can be the bug itself (a parser throwing on valid
// input): a setup error only when the finding's marker is absent.
const GENERIC_SETUP_RE = /SyntaxError|ModuleNotFoundError|ImportError/

// What one run shows, kept in the record so a reader can recompute the class without the output.
export function observe(r, marker) {
  const out = `${(r && r.stdout) || ''}\n${(r && r.stderr) || ''}`.replace(/\r\n?/g, '\n')
  return {
    code: r && typeof r.code === 'number' ? r.code : null,
    error: (r && r.error) || null,
    setupSeen: RUNNER_SETUP_RE.test(out),
    genericSetupSeen: GENERIC_SETUP_RE.test(out),
    markerSeen: new RegExp(`${escapeRe(marker)}(?![0-9])`).test(out),
    excerpt: out.trim().slice(-1500),
  }
}
export function classOf(o) {
  if (!o || o.error || typeof o.code !== 'number') return 'error'
  if (o.code === 0) return 'pass'
  if (o.setupSeen) return 'setup'
  if (o.markerSeen) return 'assertion'
  return o.genericSetupSeen ? 'setup' : 'other'
}
// pass | assertion (failed on its own marker) | setup (import/setup error) | other | error
export const classifyRun = (r, marker) => classOf(observe(r, marker))

// head: the two head runs' classes. base: the class at the base commit; null when the finding's
// file does not exist there; 'error' when the base run could not be set up. sanity: the sanity
// case's class at the head, or null when none. A base run that cannot load the test ('setup') or
// fails without the marker ('other') means the code is new on the branch: the sanity case decides.
export function decideProof({ head, base, sanity }) {
  const h = Array.isArray(head) ? head : []
  if (h.length !== 2) return { status: 'invalid', reason: 'the proof test did not run twice on the head', control: null }
  if (h.includes('setup')) return { status: 'invalid', reason: 'an import or setup error on the head, not an assertion failure', control: null }
  if (h.includes('error')) return { status: 'invalid', reason: 'the proof test errored or timed out on the head', control: null }
  if (h.includes('other')) return { status: 'invalid', reason: 'the proof test failed without its FORGE-PROOF assertion', control: null }
  if (h[0] !== h[1]) return { status: 'not-reproduced', reason: 'flaky: the two runs on the head differ', control: null }
  if (h[0] === 'pass') return { status: 'not-reproduced', reason: 'the proof test passes on the head', control: null }
  if (base === 'pass') return { status: 'proven', reason: 'fails twice on the head for its assertion and passes at the base commit', control: 'base' }
  if (base === 'error') return { status: 'invalid', reason: 'control unavailable: the run at the base commit could not be set up, errored or timed out', control: 'base' }
  if (base === 'assertion') return { status: 'invalid', reason: 'failing control: the proof test fails at the base commit too (the bug is not this change\'s)', control: 'base' }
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

// The proof test runs without secret-named environment variables: anything named like a key,
// token, password or certificate is dropped, and the run is marked as CI. Secrets kept in files
// (an .env in the repo) are out of its reach only for the base run, not for the head runs.
const SECRET_ENV_RE = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|CREDENTIAL|PRIVATE|SESSION|COOKIE|AUTH|DSN|CONNECTION_?STRING|DATABASE_URL|WEBHOOK|(^|_)(PAT|CERT|SIGNING)(_|$)/i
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

// git output, trimmed; null when git fails (kept apart from an empty answer).
function makeGit(cwd) {
  return (...a) => { try { return execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return null } }
}
function gitOk(cwd, ...a) {
  try { execFileSync('git', a, { cwd, stdio: 'ignore' }); return true } catch { return false }
}
function gitErr(cwd, ...a) {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8' })
  return r.status === 0 ? null : (String(r.stderr || '').trim().split(/\r?\n/)[0] || (r.error && r.error.message) || `git exit ${r.status}`)
}
function mergeBase(cwd, base) {
  const git = makeGit(cwd)
  const ref = /^origin\//.test(base) ? base : (git('rev-parse', '--verify', '--quiet', `origin/${base}`) ? `origin/${base}` : base)
  return git('merge-base', ref, 'HEAD') || null
}
const setupError = (why) => ({ code: null, error: why, stdout: '', stderr: '' })

// Run the proof test at the base commit, in a throwaway worktree that holds the base's files plus
// the proof test. node_modules is linked in (never copied); the link is removed before the
// worktree is, so nothing behind it is ever deleted. A worktree or link that cannot be set up is
// returned as an error run (control unavailable), never as "the code is new".
function runAtBase(cwd, mb, testFile, cmd, timeoutMs, id) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-prove-'))
  const wt = path.join(tmp, `base-${id}`)
  const link = path.join(wt, 'node_modules')
  let linked = false
  try {
    const addErr = gitErr(cwd, 'worktree', 'add', '--detach', wt, mb)
    if (addErr) return setupError(`base worktree could not be created: ${addErr}`)
    fs.mkdirSync(path.dirname(path.join(wt, testFile)), { recursive: true })
    fs.copyFileSync(path.join(cwd, testFile), path.join(wt, testFile))
    const nm = path.join(cwd, 'node_modules')
    if (fs.existsSync(nm) && !fs.existsSync(link)) {
      try { fs.symlinkSync(nm, link, process.platform === 'win32' ? 'junction' : 'dir'); linked = true } catch (e) {
        return setupError(`node_modules could not be linked into the base worktree: ${String(e.message).split(/\r?\n/)[0]}`)
      }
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
// <dir>/findings.json is the index (`record`): only these fields are read from it, and it carries
// the branch it was recorded on. Each <dir>/prove/<id>.json is a record written by `run` and
// `check-fix`; a finding's proof, score and fix come only from there, and its proof status is
// recomputed from the raw runs. Both are working-tree files: the checks here (a recomputed status,
// the proof test's hash, a command that must name the test, a fresh re-run, the branch) catch
// drift, stale data and a changed test, not a deliberate forgery of a record; the record is in
// the PR diff for a reviewer to see.
const PATHS = ['prove', 'vote', 'over-cap']
const oneLine = (s, n) => String(s ?? '').replace(/[\r\n]+/g, ' ').slice(0, n)
function indexEntry(x) {
  if (!isObj(x) || !ID_RE.test(String(x.id || ''))) return null
  return {
    id: x.id,
    severity: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'].includes(x.severity) ? x.severity : 'LOW',
    file: safeRelPath(x.file) ? posix(x.file) : '',
    line: Number.isInteger(x.line) && x.line >= 0 ? x.line : 0,
    summary: oneLine(x.summary, 300),
    reviewer: oneLine(x.reviewer, 60),
    path: PATHS.includes(x.path) ? x.path : 'vote',
    votes: Number.isInteger(x.votes) && x.votes >= 0 ? x.votes : 0,
    real: x.real === true,
  }
}
const sameFinding = (e, rec) => isObj(rec.finding) && posix(rec.finding.file || '') === e.file && Number(rec.finding.line) === e.line

// The ledger, or null when nothing was recorded: { entries, warnings, indexed, records }. A record
// joins an index entry only when it names the same file:line. An index or record from another
// branch, a record the index does not list and an unreadable file are left out, and said so in
// `warnings`. Without an index there are no entries: the counts would be wrong, not just smaller.
export function loadLedger(dir, { branch = null, since = null } = {}) {
  const warnings = []
  let index = null
  let stamp = null
  const indexFile = path.join(dir, 'findings.json')
  if (fs.existsSync(indexFile)) {
    try {
      const j = readJson(indexFile)
      stamp = { recordedAt: typeof j.recordedAt === 'string' ? j.recordedAt : null, head: typeof j.head === 'string' ? j.head : null }
      if (branch && j.branch && j.branch !== branch) warnings.push(`ledger index from branch ${oneLine(j.branch, 100)} ignored`)
      else if (since && stamp.recordedAt && Date.parse(stamp.recordedAt) < Date.parse(since)) {
        return { entries: [], warnings: [], indexed: false, records: 0, stale: stamp }
      } else index = (Array.isArray(j.findings) ? j.findings : []).map(indexEntry).filter(Boolean)
    } catch (e) { warnings.push(`findings.json unreadable (${oneLine(e.message, 80)})`) }
  }
  const records = new Map()
  let names = []
  try { names = fs.readdirSync(path.join(dir, 'prove')).filter((n) => /^F\d{1,4}\.json$/.test(n)) } catch { /* no prove dir: no records */ }
  for (const n of names) {
    let r
    try { r = readJson(path.join(dir, 'prove', n)) } catch (e) { warnings.push(`${n} unreadable (${oneLine(e.message, 80)})`); continue }
    if (!isObj(r) || r.id !== n.slice(0, -5)) { warnings.push(`${n} is not a proof record`); continue }
    if (branch && r.branch && r.branch !== branch) { warnings.push(`${n} from branch ${oneLine(r.branch, 100)} ignored`); continue }
    records.set(r.id, r)
  }
  if (!index) return records.size || warnings.length ? { entries: [], warnings, indexed: false, records: records.size } : null
  const entries = index.map((e) => {
    const r = records.get(e.id)
    if (r && !sameFinding(e, r)) warnings.push(`${e.id}.json names another finding (stale) and is ignored`)
    return { ...e, record: r && sameFinding(e, r) ? r : null }
  })
  const listed = new Set(index.map((e) => e.id))
  const stray = [...records.keys()].filter((id) => !listed.has(id))
  if (stray.length) warnings.push(`${stray.length} stale proof record(s) not in the index ignored (${stray.join(', ')})`)
  return { entries, warnings, indexed: true, records: records.size, ...(stamp || {}) }
}
export const isProven = (e) => !!(e && e.record && recomputeProof(e.record).status === 'proven')
export const lastFix = (e) => (e && e.record && Array.isArray(e.record.fix) && e.record.fix.length ? e.record.fix[e.record.fix.length - 1] : null)
const decisionOf = (e) => worthFixing(e.record.score, e.record.minScore).decision
// Fixed means: worth fixing, check-fix said fixed, and the fix was committed when it did.
export const isFixed = (e) => { const f = lastFix(e); return isProven(e) && decisionOf(e) === 'fix' && !!f && f.status === 'fixed' && f.uncommitted === false }

// The run summary's line. Accepts the ledger from loadLedger, or a plain list of entries.
export function findingsLine(ledger) {
  if (!ledger) return 'Findings: not recorded'
  const l = Array.isArray(ledger) ? { entries: ledger, warnings: [], indexed: true, records: 0 } : ledger
  const warnings = Array.isArray(l.warnings) ? l.warnings : []
  if (l.stale) return `Findings: not recorded in this run (the ledger on disk was recorded ${l.stale.recordedAt}${l.stale.head ? ` at ${String(l.stale.head).slice(0, 7)}` : ''})`
  if (!l.indexed) {
    const why = [l.records ? `no ledger index; ${l.records} proof record(s) on disk` : '', ...warnings].filter(Boolean).join('; ')
    return `Findings: not recorded (${why || 'no ledger index'})`
  }
  const list = l.entries
  const proven = list.filter(isProven)
  const setAside = proven.filter((e) => decisionOf(e) === 'set-aside')
  const voted = list.filter((e) => e.votes > 0)
  return `Findings: ${list.length} raised · ${proven.length} proven · ${list.filter(isFixed).length} fixed · ${setAside.length} set aside · ` +
    `${voted.length} voted (${voted.filter((e) => !e.real).length} refuted)${warnings.length ? ` (⚠️ ${warnings.join('; ')})` : ''}`
}

// A recorded proof command must be an argv array that names the proof test file.
export const cmdNamesTest = (cmd, file) => isArgv(cmd) && safeRelPath(file) && cmd.some((a) => posix(a).includes(posix(file)))
// Re-run a record's proof test once at the head (scrubbed env, no shell) and classify it. A record
// whose command is malformed or does not name its test is an 'error', never a throw.
export function rerunProof(rec, { cwd, timeoutMs = 300000 }) {
  if (!isObj(rec) || !isObj(rec.test) || !cmdNamesTest(rec.cmd, rec.test.file)) return 'error'
  return classOf(observe(runArgv(rec.cmd, { cwd, timeoutMs }), proofMarker(rec.id)))
}
// Paths with uncommitted changes right now; null when git cannot tell.
function dirtyNow(cwd, files) {
  const ok = files.filter((f) => safeRelPath(f)).map(posix)
  if (!ok.length) return null
  const out = makeGit(cwd)('status', '--porcelain', '--', ...ok)
  return out === null ? null : !!out
}

// The `finding` evidence type. ✅ pass: proven (recomputed), the unchanged proof test passes now
// and the fix is committed. ❌ fail: proven and not fixed (set aside, the fix failed, or the test
// changed). ⚠️ open: not proven, or fixed only in the working tree. A status an agent wrote (in
// evidence.json, or a proof or fix field in the index) is never read.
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
  if (decisionOf(e) === 'set-aside') return { status: 'fail', note: `${e.id}: proven and not fixed (set aside (proven, low value))` }
  if (!isObj(rec.test) || !safeRelPath(rec.test.file) || sha256File(path.join(cwd, rec.test.file)) !== rec.test.sha256) {
    return { status: 'fail', note: `${e.id}: proven; the proof test changed since the proof (or is missing)` }
  }
  const cls = rerun(rec, { cwd, timeoutMs })
  const fix = lastFix(e)
  if (cls !== 'pass') return { status: 'fail', note: `${e.id}: proven and not fixed${fix && fix.status !== 'fixed' ? ' (proven, fix failed)' : ''}` }
  const dirty = dirtyNow(cwd, [rec.finding && rec.finding.file, rec.test.file])
  if (dirty !== false) return { status: 'open', note: `${e.id}: fixed only in the working tree (${dirty === null ? 'git could not tell' : 'not committed'})` }
  return { status: 'pass', note: `${e.id}: proven and fixed` }
}

// ── CLI ──────────────────────────────────────────────────────────────────────
function cliContext(argv) {
  const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d }
  const cwd = path.resolve(arg('--cwd', process.cwd()))
  const dir = path.resolve(cwd, arg('--dir', path.join('.a5c', 'forge')))
  const secs = Math.min(3600, Math.max(1, Math.floor(Number(arg('--timeout', '300')) || 300)))
  return { arg, flag: (k) => argv.includes(k), cwd, dir, proveDir: path.join(dir, 'prove'), timeoutMs: secs * 1000 }
}
function loadForgeJson(cwd) { try { return readJson(path.join(cwd, '.a5c', 'forge.json')) } catch { return null } }
const recordPath = (ctx, id) => path.join(ctx.proveDir, `${id}.json`)
const currentBranch = (cwd) => makeGit(cwd)('rev-parse', '--abbrev-ref', 'HEAD') || null
function writeRecord(ctx, rec) {
  fs.mkdirSync(ctx.proveDir, { recursive: true })
  fs.writeFileSync(recordPath(ctx, rec.id), JSON.stringify(rec, null, 2) + '\n')
}

// Start of a run: drop the previous run's ledger, records, inputs and parked tests (ids restart at
// F1 every run, so leftovers would be joined to unrelated findings). Nothing else is touched.
function resetLedger(ctx) {
  for (const d of [ctx.dir, ctx.proveDir]) {
    let st = null
    try { st = fs.lstatSync(d) } catch { /* absent: nothing to reset there */ }
    if (st && st.isSymbolicLink()) return { reset: 0, resetError: `refused: ${posix(path.relative(ctx.cwd, d))} is a symbolic link or junction` }
  }
  let n = 0
  const rm = (p) => { if (fs.existsSync(p)) { fs.rmSync(p, { recursive: true, force: true }); n += 1 } }
  rm(path.join(ctx.dir, 'findings.json'))
  let names = []
  try { names = fs.readdirSync(ctx.proveDir) } catch { /* no prove dir yet */ }
  for (const nm of names) if (/^(F\d{1,4}(\.input\.json|\.json|\.parked)|record\.input\.json)$/.test(nm)) rm(path.join(ctx.proveDir, nm))
  return { reset: n }
}

// Where a proof test may live: a regular file (not a directory or link), inside the repo, not in
// .git, node_modules or the ledger dir, not gitignored, and new to git. Only such a file is ever run
// as a proof or moved by park(). null when it is fine.
function testPathProblem(ctx, file) {
  const abs = path.join(ctx.cwd, file)
  const fold = (x) => (process.platform === 'win32' || process.platform === 'darwin' ? x.toLowerCase() : x)
  const rel = fold(posix(path.relative(ctx.cwd, abs)))
  const ledger = fold(posix(path.relative(ctx.cwd, ctx.dir)))
  if (rel.split('/').some((seg) => seg === '.git' || seg === 'node_modules') || (ledger && (rel === ledger || rel.startsWith(`${ledger}/`)))) {
    return 'bad input: the proof test must not live in .git, node_modules or the ledger dir'
  }
  let st = null
  try { st = fs.lstatSync(abs) } catch { return null } // absent: the head runs report "not found"
  if (!st.isFile()) return 'bad input: the proof test must be a regular file (not a directory or a link)'
  try {
    const real = fs.realpathSync(path.dirname(abs))
    const root = fs.realpathSync(ctx.cwd)
    const inside = path.relative(root, real)
    if (inside.startsWith('..') || path.isAbsolute(inside)) return 'bad input: the proof test resolves outside the repo'
  } catch { return 'bad input: the proof test\'s folder cannot be resolved' }
  if (gitOk(ctx.cwd, 'check-ignore', '-q', '--', rel)) return 'bad input: the proof test is gitignored'
  if (gitOk(ctx.cwd, 'ls-files', '--error-unmatch', '--', rel)) return 'bad input: the proof test must be a new file git does not know yet (it is tracked or staged)'
  return null
}

function validateRunInput(x) {
  if (!isObj(x)) return 'bad input: not a JSON object'
  if (!ID_RE.test(String(x.id || ''))) return 'bad input: id must look like F1'
  if (!isObj(x.finding) || !safeRelPath(x.finding.file)) return 'bad input: finding.file must be a path inside the repo'
  if (!isObj(x.test) || !safeRelPath(x.test.file) || typeof x.test.name !== 'string' || !x.test.name) return 'bad input: test.file must be a path inside the repo, with a test.name'
  if (!isArgv(x.cmd)) return 'bad input: cmd must be an argv array of strings (no shell)'
  if (!cmdNamesTest(x.cmd, x.test.file)) return 'bad input: cmd must name the proof test file'
  if (x.sanityCmd !== undefined && x.sanityCmd !== null && !isArgv(x.sanityCmd)) return 'bad input: sanityCmd must be an argv array of strings (no shell)'
  return null
}

// A proof test that will not be fixed (not proven, or set aside) is moved out of the working tree,
// so a deliberately failing test never turns the gate red; it is kept under <dir>/prove/<id>.parked.
// The parked copy ends in .parked so no test runner or linter glob picks it up. Never throws: a move
// that fails is reported in the record, and the record is still written.
function park(ctx, id, file) {
  const from = path.join(ctx.cwd, file)
  if (!fs.existsSync(from)) return { parked: null, parkError: null }
  const to = path.join(ctx.proveDir, `${id}.parked`, `${file}.parked`)
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true })
    try { fs.renameSync(from, to) } catch { fs.copyFileSync(from, to); fs.unlinkSync(from) }
    return { parked: posix(path.relative(ctx.cwd, to)), parkError: null }
  } catch (e) {
    return { parked: null, parkError: `the proof test could not be moved out of the tree (${oneLine(e.message, 120)}); delete ${file} by hand` }
  }
}

function cmdRun(ctx) {
  const inArg = ctx.arg('--input', null)
  if (!inArg) return { usage: 'run needs --input <file>' }
  const inPath = path.resolve(ctx.cwd, inArg)
  let x
  try { x = readJson(inPath) } catch (e) { return { status: 'invalid', reason: `bad input: unreadable (${oneLine(e.message, 120)})` } }
  const okId = isObj(x) && ID_RE.test(String(x.id || '')) ? x.id : null
  const okFile = isObj(x) && isObj(x.test) && safeRelPath(x.test.file) ? posix(x.test.file) : null
  const unsafe = okFile ? testPathProblem(ctx, okFile) : null
  if (unsafe) return { id: okId, status: 'invalid', reason: unsafe }
  const named = path.dirname(inPath) !== ctx.proveDir || path.basename(inPath) === `${okId}.input.json`
  const bad = validateRunInput(x) || (!named ? `bad input: ${path.basename(inPath)} must be named after its id (${okId}.input.json)` : null)
  if (bad) {
    // A safe, new proof test rejected for another reason is still moved out of the tree.
    const pk = okId && okFile ? park(ctx, okId, okFile) : { parked: null, parkError: null }
    return { id: okId, status: 'invalid', reason: bad, parked: pk.parked, ...(pk.parkError ? { parkError: pk.parkError } : {}) }
  }
  const id = x.id
  const marker = proofMarker(id)
  const testFile = posix(x.test.file)
  const once = (cmd, cwd) => observe(runArgv(cmd, { cwd, timeoutMs: ctx.timeoutMs }), marker)
  const head = fs.existsSync(path.join(ctx.cwd, testFile)) ? [once(x.cmd, ctx.cwd), once(x.cmd, ctx.cwd)]
    : [observe(setupError(`proof test not found: ${testFile}`), marker), observe(setupError('not run'), marker)]
  let base = null
  let sanity = null
  if (head.every((o) => classOf(o) === 'assertion')) {
    const baseRef = ctx.arg('--base', 'main')
    const mb = mergeBase(ctx.cwd, baseRef)
    if (!mb) base = observe(setupError(`no merge base with ${baseRef}`), marker)
    else if (gitOk(ctx.cwd, 'cat-file', '-e', `${mb}:${posix(x.finding.file)}`)) base = observe(runAtBase(ctx.cwd, mb, testFile, x.cmd, ctx.timeoutMs, id), marker)
    const bc = base ? classOf(base) : null
    if ((bc === null || bc === 'setup' || bc === 'other') && x.sanityCmd) sanity = once(x.sanityCmd, ctx.cwd)
  }
  const proof = decideProof({ head: head.map(classOf), base: base ? classOf(base) : null, sanity: sanity ? classOf(sanity) : null })
  const tag = (o) => (o ? { class: classOf(o), ...o } : null)
  const ms = Number(ctx.arg('--min-score', NaN))
  const minScore = Number.isInteger(ms) && ms >= 1 && ms <= 5 ? ms : parseProveConfig(loadForgeJson(ctx.cwd)).minScore
  const worth = proof.status === 'proven' ? worthFixing(x.score, minScore) : null
  const rec = {
    schema: 1, id, branch: currentBranch(ctx.cwd), finding: x.finding,
    test: { file: testFile, name: x.test.name, sha256: sha256File(path.join(ctx.cwd, testFile)) },
    cmd: x.cmd, sanityCmd: x.sanityCmd || null,
    proof: { ...proof, runs: { head: head.map(tag), base: tag(base), sanity: tag(sanity) } },
    score: Number.isInteger(x.score) ? x.score : null, scoreReason: oneLine(x.scoreReason, 300), minScore,
    decision: worth ? worth.decision : null,
  }
  if (proof.status !== 'proven' || rec.decision === 'set-aside') {
    const pk = park(ctx, id, testFile)
    rec.test.parked = pk.parked
    if (pk.parkError) rec.test.parkError = pk.parkError
  }
  writeRecord(ctx, rec)
  // The input is consumed when it lives in the prove dir (where the agent is told to write it).
  if (path.dirname(inPath) === ctx.proveDir) { try { fs.unlinkSync(inPath) } catch { /* already gone */ } }
  return { id, status: proof.status, reason: proof.reason, control: proof.control, score: rec.score, decision: rec.decision, parked: rec.test.parked || null, ...(rec.test.parkError ? { parkError: rec.test.parkError } : {}) }
}

// Re-run the UNCHANGED proof test once at HEAD. A test edited since the proof is never "fixed".
function cmdCheckFix(ctx) {
  const id = ctx.arg('--id', '')
  if (!ID_RE.test(id)) return { usage: 'check-fix needs --id F<n>' }
  let rec
  try { rec = readJson(recordPath(ctx, id)) } catch { return { id, status: 'not-proven', commit: null, reason: `no proof record for ${id}` } }
  if (recomputeProof(rec).status !== 'proven') return { id, status: 'not-proven', commit: null, reason: `${id} was not proven` }
  let status
  let reason
  if (!isObj(rec.test) || !cmdNamesTest(rec.cmd, rec.test.file)) {
    status = 'not-fixed'
    reason = 'the recorded proof command is malformed or does not name the proof test'
  } else if (sha256File(path.join(ctx.cwd, rec.test.file)) !== rec.test.sha256) {
    status = 'test-changed'
    reason = 'the proof test changed since the proof (or is missing): a fix never edits it'
  } else {
    const cls = rerunProof(rec, { cwd: ctx.cwd, timeoutMs: ctx.timeoutMs })
    status = cls === 'pass' ? 'fixed' : 'not-fixed'
    reason = cls === 'pass' ? 'the unchanged proof test passes' : `the proof test still does not pass (${cls})`
  }
  const commit = makeGit(ctx.cwd)('rev-parse', 'HEAD') || null
  const dirty = dirtyNow(ctx.cwd, [rec.finding && rec.finding.file, rec.test && rec.test.file])
  const uncommitted = dirty !== false
  rec.fix = [...(Array.isArray(rec.fix) ? rec.fix : []), { status, commit, uncommitted, at: new Date().toISOString() }]
  writeRecord(ctx, rec)
  if (status === 'fixed' && uncommitted) reason += dirty === null ? '; git could not tell whether the fix is committed' : '; the fix or the proof test is not committed yet'
  return { id, status, commit: status === 'fixed' ? commit : null, reason }
}

// The ledger index. Only whitelisted fields are kept: a proof, fix or status in the input is dropped.
function cmdRecord(ctx) {
  const inArg = ctx.arg('--input', null)
  if (!inArg) return { usage: 'record needs --input <file>' }
  const inPath = path.resolve(ctx.cwd, inArg)
  const branch = currentBranch(ctx.cwd)
  let x
  try { x = readJson(inPath) } catch (e) { return { ok: false, recorded: 0, reason: `unreadable input (${oneLine(e.message, 120)})`, line: findingsLine(loadLedger(ctx.dir, { branch })) } }
  const list = isObj(x) && Array.isArray(x.findings) ? x.findings : []
  const kept = []
  const ids = new Set()
  for (const f of list) {
    const e = indexEntry(f)
    if (e && !ids.has(e.id)) { ids.add(e.id); kept.push(e) }
  }
  fs.mkdirSync(ctx.dir, { recursive: true })
  fs.writeFileSync(path.join(ctx.dir, 'findings.json'), JSON.stringify({ schema: 1, branch, head: makeGit(ctx.cwd)('rev-parse', 'HEAD') || null, recordedAt: new Date().toISOString(), findings: kept }, null, 2) + '\n')
  if (path.dirname(inPath) === ctx.proveDir) { try { fs.unlinkSync(inPath) } catch { /* already gone */ } }
  return { ok: true, recorded: kept.length, rejected: list.length - kept.length, line: findingsLine(loadLedger(ctx.dir, { branch })) }
}

function main(argv) {
  const sub = argv[0] && !argv[0].startsWith('--') ? argv[0] : null
  const ctx = cliContext(argv.slice(1))
  let out
  try {
    if (sub === 'config') {
      const cfg = parseProveConfig(loadForgeJson(ctx.cwd))
      const rs = ctx.flag('--reset') ? resetLedger(ctx) : null
      out = { ...cfg, ...(rs || {}), warnings: [...cfg.warnings, ...(rs && rs.resetError ? [`reset refused: ${rs.resetError}`] : [])] }
    }
    else if (sub === 'run') out = cmdRun(ctx)
    else if (sub === 'check-fix') out = cmdCheckFix(ctx)
    else if (sub === 'record') out = cmdRecord(ctx)
    else if (sub === 'line') { console.log(findingsLine(loadLedger(ctx.dir, { branch: currentBranch(ctx.cwd) }))); return 0 }
    else out = { usage: `unknown subcommand "${sub}" (want: config | run | check-fix | record | line)` }
  } catch (e) {
    console.error(`[forge-prove] ${sub || '(no subcommand)'} failed: ${(e && e.stack) || e}`)
    out = { status: 'invalid', reason: `forge-prove ${sub || ''} failed: ${oneLine((e && e.message) || e, 200)}`, code: (e && e.code) || null }
  }
  if (out && out.usage) { console.error(`[forge-prove] ${out.usage}`); return 2 }
  console.log(JSON.stringify(out))
  return 0
}

// Run as a CLI only when this file is the entry point (other scripts import it). Both sides are
// resolved through realpath, so a symlinked or junctioned path still counts.
const real = (p) => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }
const same = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b)
if (process.argv[1] && same(real(process.argv[1]), real(fileURLToPath(import.meta.url)))) process.exitCode = main(process.argv.slice(2))
