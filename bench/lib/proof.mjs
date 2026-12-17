// The proof requirement of the primary metric (PROTOCOL v2 §4.1). Pure except proveClaims, which runs
// through two injected executors (in the benchmark: one container with no network holding the arm's
// result and the reference solution, each with its dependencies installed).
//
// A claimed defect counts only when its test FAILS on the arm's result and PASSES on the task's
// reference solution. Everything else is unproven: recorded with its reason, never scored.
import { safeRel } from './container.mjs'
import { fileCmd } from './workspace.mjs'

// A failure that only says the result lacks a module or an export the test imports: the arm put the
// code somewhere else. That is a difference in layout, not a proven defect in behaviour.
const STRUCTURAL_RE = /Cannot find module|ERR_MODULE_NOT_FOUND|does not provide an export named|Failed to resolve import|has no exported member|is not exported|\(0\s*,\s*[\w$.]+\) is not a function/i
const MAX_TEST_BYTES = 20_000

export function judgeClaim({ onResult, onReference }) {
  if (!onReference || onReference.timedOut) return { proven: false, reason: 'the proof test times out on the reference' }
  if (!onReference.ok) return { proven: false, reason: 'the proof test fails on the reference, so it proves nothing' }
  if (!onResult) return { proven: false, reason: 'the proof test did not run on the result' }
  if (onResult.ok) return { proven: false, reason: 'the proof test passes on the result: no defect shown' }
  if (onResult.timedOut) return { proven: false, reason: 'the proof test times out on the result: no defect shown' }
  if (STRUCTURAL_RE.test(String(onResult.tail || ''))) return { proven: false, reason: 'structural: the result lacks a module or export the test imports' }
  return { proven: true, reason: 'fails on the result, passes on the reference' }
}

const suffixOf = (p) => { const m = /\.(test|spec)\.[cm]?[jt]sx?$/.exec(p); return m ? m[0] : (/\.[^./]+$/.exec(p) || [''])[0] }
const dirOf = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i) }

// checkClaimShape(claim, { task, existing }) -> problems (empty = may be run).
// The test must be a NEW file in the directory of one of the task's hidden tests, with that test's
// suffix, so the task's own test command runs it.
export function checkClaimShape(claim, { task, existing = new Set() }) {
  const p = []
  if (!claim || typeof claim !== 'object') return ['claim is not an object']
  if (typeof claim.summary !== 'string' || !claim.summary.trim()) p.push('no summary')
  if (typeof claim.testContent !== 'string' || !claim.testContent.trim()) p.push('empty test')
  else if (Buffer.byteLength(claim.testContent) > MAX_TEST_BYTES) p.push(`test over ${MAX_TEST_BYTES} bytes`)
  let rel
  try { rel = safeRel(claim.testPath) } catch { p.push(`unsafe test path ${String(claim.testPath).slice(0, 100)}`); return p }
  if (existing.has(rel)) p.push(`a file already exists at ${rel}`)
  const hidden = (task.hiddenTests || []).map((h) => h.path)
  if (!hidden.some((h) => dirOf(h) === dirOf(rel) && rel.endsWith(suffixOf(h)))) p.push(`test path must sit beside a task test with its suffix (${hidden.map((h) => `${dirOf(h) || '.'}/*${suffixOf(h)}`).join(', ')})`)
  return p
}

const pick = (r) => ({ ok: !!r.ok, code: r.code, timedOut: !!r.timedOut, tail: String(r.tail || '').slice(-1500) })

// proveClaims({ claims, resultEx, referenceEx, task, opts }) -> { proven, unproven }
export async function proveClaims({ claims, resultEx, referenceEx, task, opts = { timeoutMs: 5 * 60_000 } }) {
  const proven = []
  const unproven = []
  for (const claim of claims) {
    let rel = null
    try { rel = safeRel(claim && claim.testPath) } catch { /* reported by checkClaimShape */ }
    const existing = new Set(rel && (resultEx.read(rel) !== null || referenceEx.read(rel) !== null) ? [rel] : [])
    const problems = checkClaimShape(claim, { task, existing })
    if (problems.length) { unproven.push({ ...claim, reason: `rejected before running: ${problems.join('; ')}` }); continue }
    const cmd = fileCmd(task.testCmd, rel)
    let onResult, onReference
    try {
      resultEx.write(rel, Buffer.from(claim.testContent))
      referenceEx.write(rel, Buffer.from(claim.testContent))
      onResult = pick(resultEx.sh(cmd, opts))
      onReference = pick(referenceEx.sh(cmd, opts))
    } finally { resultEx.rm(rel); referenceEx.rm(rel) }
    const j = judgeClaim({ onResult, onReference })
    const rec = { ...claim, testPath: rel, onResult, onReference, reason: j.reason }
    if (j.proven) proven.push(rec)
    else unproven.push(rec)
  }
  return { proven, unproven }
}

// The primary metric for one graded result: the number of PROVEN defects. Unproven claims have zero weight.
export function defectScore(r) {
  if (!r || !Array.isArray(r.proven)) throw new Error('defectScore needs the proven list')
  return r.proven.length
}
