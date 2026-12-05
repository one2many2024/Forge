// forge-qa-findings.mjs — Preview QA's result contract: the qa.result.json shape, finding
// signatures, which findings fail a row, and refutations (apply one, carry them over a re-run).
//
// Imported by forge-qa.mjs (the CLI, which re-exports the public surface), forge-qa-run.mjs and
// forge-qa-head.mjs. Dependency-free, no I/O, nothing runs on import. Every function that takes
// a result returns a NEW one; inputs are never mutated.

import { isObj } from './forge-qa-config.mjs'

export const RESULT_FILE = '.a5c/forge/qa.result.json'
// resolve's record of the preview it confirmed ({ url, origin, sha, source }). run refuses a
// --url on another origin or a --sha other than this one. Local only: never committed.
export const RESOLVE_FILE = '.a5c/forge/qa.resolve.json'

const MAX_SIGNATURE_MESSAGE = 300
const URL_QUERY_RE = /(https?:\/\/[^\s?#]+)[?#][^\s]*/g

// The message part of a signature: whitespace collapsed, query strings stripped from URLs,
// cut to 300 characters. A re-run that only changes a cache-busting query keeps its signature.
export function normaliseMessage(message) {
  return String(message ?? '').replace(URL_QUERY_RE, '$1').replace(/\s+/g, ' ').trim().slice(0, MAX_SIGNATURE_MESSAGE)
}

// findingSignature(f) → "type|origin|message|route|viewport". The identity a refutation is
// carried over by (owner amendment A4): refuting one occurrence never clears the same error on
// another route or viewport. A finding inside a row takes route and viewport from its row.
export function findingSignature(f) {
  return `${f?.type ?? ''}|${f?.origin ?? ''}|${normaliseMessage(f?.message)}|${f?.route ?? ''}|${f?.viewport ?? ''}`
}

// The signature of a finding as it sits in a result row: always recomputed from the row's route
// and viewport, so a stored signature cannot widen what a refutation matches.
const rowSignature = (f, row) => findingSignature({ ...f, route: row?.route, viewport: row?.viewport })

// A finding fails its row unless refuted, and a third-party one only in strict mode.
export function isFindingFailing(f, strict) {
  return !f?.refuted && (!f?.thirdParty || strict === true)
}

// rowStatus(row, strict) → { status: 'fail' | 'pass', failing, refuted }. A pass with refuted > 0
// is rendered "pass · n refuted", never a plain pass (that is the renderer's job).
export function rowStatus(row, strict) {
  const findings = Array.isArray(row?.findings) ? row.findings : []
  const failing = findings.filter((f) => isFindingFailing(f, strict)).length
  const refuted = findings.filter((f) => f?.refuted && (!f.thirdParty || strict === true)).length
  return { status: failing ? 'fail' : 'pass', failing, refuted }
}

export function countFindings(rows, strict, ignored = 0) {
  const all = rows.flatMap((r) => (Array.isArray(r.findings) ? r.findings : []))
  return {
    rows: rows.length,
    findings: all.length,
    failing: all.filter((f) => isFindingFailing(f, strict)).length,
    refuted: all.filter((f) => f.refuted).length,
    thirdParty: all.filter((f) => f.thirdParty).length,
    ignored,
  }
}

const validRefutations = (list) => (Array.isArray(list) ? list : []).filter((r) => isObj(r) && typeof r.signature === 'string')

// The skipped contract (X2): status skipped, a reason, ZERO rows, so evidence never reads a
// skip as a pass. The attempted sha is kept under `sha`; testedSha stays null. Prior
// refutations are kept, so a re-run after a skip still carries them over.
export function skippedResult({ branch, sha, reason, qa, refutations }) {
  return {
    schema: 1, status: 'skipped', reason, configured: true,
    branch: branch ?? null, testedSha: null, sha: sha ?? null, url: null, origin: null, source: null,
    generatedAt: new Date().toISOString(), strictThirdParty: qa.strictThirdParty,
    viewports: qa.viewports, routes: [], open: [], notCovered: [], screenshotsDir: null,
    rows: [], refutations: validRefutations(refutations),
    counts: countFindings([], qa.strictThirdParty),
  }
}

// ── refutations ──────────────────────────────────────────────────────────────
// parseVotes("k/n") → { k, n } | null. A refutation needs a strict majority of the skeptics.
export function parseVotes(s) {
  const m = typeof s === 'string' ? s.trim().match(/^(\d{1,3})\/(\d{1,3})$/) : null
  if (!m) return null
  const k = Number(m[1])
  const n = Number(m[2])
  return n >= 1 && k <= n ? { k, n } : null
}

export const isMajority = (v) => v !== null && v.k * 2 > v.n

// screenshotPattern(slug) → the one shape a QA screenshot path may have: a .png one level under
// docs/pr/<slug>/qa/, no backslash in its name. Shared by refute evidence, graded screenshots
// and the verify-head allowlist, so the three cannot drift.
export function screenshotPattern(slug) {
  return new RegExp(`^docs/pr/${escapeRe(slug)}/qa/[^/\\\\]+\\.png$`)
}

// evidenceRefTarget(ref, slug) → the shape of a refutation's evidence, without touching disk:
//   { url } for an http(s) URL, { path } for a screenshot or the file of `<file>:<line>`, or
//   null when it is none of those. Grading uses it to re-check a refutation; refute adds exists().
export function evidenceRefTarget(ref, slug) {
  if (typeof ref !== 'string' || !ref.trim()) return null
  const s = ref.trim()
  if (/^https?:\/\//i.test(s)) {
    try { return new URL(s).hostname ? { url: s } : null } catch { return null }
  }
  // No leading / or \ (which also rules out UNC \\server and //server), no drive, no `..`
  // segment; the CLI's `exists` refuses anything resolving outside --cwd as well.
  const isRepoRelative = (p) => !/^[\\/]/.test(p) && !/^[A-Za-z]:/.test(p) && !p.split(/[\\/]/).includes('..')
  if (screenshotPattern(slug).test(s)) return { path: s }
  const m = s.match(/^(.+):(\d+)$/)
  if (!m || Number(m[2]) < 1 || !isRepoRelative(m[1])) return null
  return { path: m[1] }
}

// validateEvidenceRef(ref, { exists, slug }) → bool. Evidence is one of:
//   an http(s) URL; `<repo-relative file>:<line>` for a file that exists; or a screenshot
//   `docs/pr/<slug>/qa/<name>.png` that exists. `exists(rel)` is injected (repo-relative).
export function validateEvidenceRef(ref, { exists, slug }) {
  const target = evidenceRefTarget(ref, slug)
  if (!target) return false
  return target.url ? true : Boolean(exists(target.path))
}

// refutationProblem(refuted, slug) → null for a refutation that may stand, else why not. Grading
// re-checks what refute checked (a reason, a skeptic majority, a well-formed evidence ref), so a
// hand-edited `refuted: true` never clears a finding. Whether the evidence still exists is
// refute's check, not grading's.
export function refutationProblem(refuted, slug) {
  if (!isObj(refuted)) return 'malformed refutation'
  if (typeof refuted.reason !== 'string' || !refuted.reason.trim()) return 'malformed refutation'
  if (!isMajority(parseVotes(refuted.votes))) return 'malformed refutation'
  if (!evidenceRefTarget(refuted.evidence, slug)) return 'malformed refutation'
  return null
}

export function escapeRe(s) {
  return String(s ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const mapFindings = (result, fn) => ({
  ...result,
  rows: (result.rows ?? []).map((row) => ({ ...row, findings: (row.findings ?? []).map((f) => fn(f, row)) })),
})

const mergeRefutations = (list, entry) => [...list.filter((r) => r.signature !== entry.signature), entry]

const withCounts = (result) => ({
  ...result,
  counts: countFindings(result.rows ?? [], result.strictThirdParty === true, result.counts?.ignored ?? 0),
})

// applyRefutation(result, { id, reason, evidence, votes }) → a new result with the finding
// marked refuted and the refutation recorded by signature, or null when no finding has that id.
export function applyRefutation(result, { id, reason, evidence, votes }) {
  const row = (result.rows ?? []).find((r) => (r.findings ?? []).some((f) => f.id === id))
  if (!row) return null
  const signature = rowSignature(row.findings.find((f) => f.id === id), row)
  const refuted = { reason, evidence, votes }
  const next = mapFindings(result, (f) => (f.id === id ? { ...f, refuted } : f))
  const prior = Array.isArray(result.refutations) ? result.refutations : []
  return withCounts({ ...next, refutations: mergeRefutations(prior, { signature, ...refuted }) })
}

// carryRefutations(newResult, prevRefutations) → a new result where every finding whose
// signature was refuted before comes back refuted, and the refutations are kept.
export function carryRefutations(newResult, prevRefutations) {
  const prev = validRefutations(prevRefutations)
  const bySig = new Map(prev.map((r) => [r.signature, r]))
  const next = mapFindings(newResult, (f, row) => {
    const r = f.refuted ? null : bySig.get(rowSignature(f, row))
    return r ? { ...f, refuted: { reason: r.reason, evidence: r.evidence, votes: r.votes } } : f
  })
  const own = Array.isArray(newResult.refutations) ? newResult.refutations : []
  const refutations = prev.reduce((acc, r) => mergeRefutations(acc, {
    signature: r.signature, reason: r.reason, evidence: r.evidence, votes: r.votes,
  }), own)
  return withCounts({ ...next, refutations })
}
