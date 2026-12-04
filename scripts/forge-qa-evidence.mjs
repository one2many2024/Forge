// forge-qa-evidence.mjs — Preview QA as seen by the PR: the `qa` evidence proof type graded by
// forge-evidence.mjs, the PR body's QA lines (skip / open / not covered, "Refuted QA findings"),
// forge-summary.mjs's `QA:` line, and `forge-qa.mjs open-items` (the SKIPPED.md entry for a skip).
//
// forge-evidence.mjs and forge-summary.mjs load this file lazily, so they still run alone in a
// repo that never enabled QA; it travels with the other scripts/forge-qa*.mjs. Grading reuses
// the result contract in forge-qa-findings.mjs (isFindingFailing, rowStatus, countFindings).
// Dependency-free. Every function is pure apart from cmdOpenItems, whose I/O comes in through
// `io`. Nothing runs on import.

import { prSlug, readQaConfig } from './forge-qa-config.mjs'
import { RESULT_FILE, countFindings, escapeRe, isFindingFailing, rowStatus } from './forge-qa-findings.mjs'

const MISSING = 'QA did not run (qa.result.json missing)'
const UNREADABLE = 'QA did not run (qa.result.json unreadable)'
const DID_NOT_RUN_HERE = 'QA is enabled but did not run on this branch'
const MAX_NOTE_MESSAGE = 200
const oneLine = (s, max = MAX_NOTE_MESSAGE) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max)

// loadQa({ forgeJson, resultText, branch }) → the QA state every renderer reads:
//   { enabled, branch, result | null, problem | null }
// `problem` is why the file cannot stand for this branch: missing, unreadable, another branch,
// or a skip. A skipped result is kept (`result`) so its reason can be shown, but never graded.
export function loadQa({ forgeJson, resultText, branch }) {
  const enabled = readQaConfig(forgeJson).enabled === true
  const state = { enabled, branch: branch || null, result: null, problem: null }
  if (resultText === null || resultText === undefined) return { ...state, problem: MISSING }
  let result
  try { result = JSON.parse(String(resultText).replace(/^﻿/, '')) } catch { return { ...state, problem: UNREADABLE } }
  if (!result || typeof result !== 'object' || Array.isArray(result)) return { ...state, problem: UNREADABLE }
  if (result.branch !== state.branch) return { ...state, problem: `qa.result.json is from branch ${result.branch}` }
  if (result.status !== 'ran') {
    return { ...state, result, problem: `QA skipped — ${oneLine(result.reason) || 'no reason recorded'}` }
  }
  if (!Array.isArray(result.rows)) return { ...state, problem: UNREADABLE }
  return { ...state, result }
}

const isRan = (qa) => Boolean(qa && qa.result && !qa.problem)
const strictOf = (result) => result?.strictThirdParty === true
const findingsOf = (row) => (Array.isArray(row?.findings) ? row.findings : [])

// The screenshot a row cites must be a committed .png one level under docs/pr/<slug>/qa/.
// `committed(path)` is injected (forge-evidence passes `git cat-file -e HEAD:<path>`).
export function screenshotProblem(shot, branch, committed) {
  const slug = prSlug(branch)
  const ok = typeof shot === 'string' && new RegExp(`^docs/pr/${escapeRe(slug)}/qa/[^/\\\\]+\\.png$`).test(shot) && committed(shot)
  return ok ? null : `screenshot not committed under docs/pr/${slug}/qa/`
}

// gradeQaProof(proof, qa, { committed }) → { status, note, strength, refuted, screenshot }.
// The status is computed here from qa.result.json; anything the agent wrote is ignored.
// Checked in order: proof shape, file, branch, skip, row, failing findings, screenshot, refuted.
export function gradeQaProof(proof, qa, { committed }) {
  const strength = ['qa', ...(isRan(qa) && qa.result.source ? [`preview: ${qa.result.source}`] : [])]
  const open = (note) => ({ status: 'open', note, strength, refuted: 0, screenshot: null })
  if (typeof proof?.route !== 'string' || !proof.route || typeof proof?.viewport !== 'string' || !proof.viewport) {
    return open('qa proof needs route and viewport')
  }
  if (!qa) return open(MISSING)
  if (qa.problem) return open(qa.problem)
  const row = qa.result.rows.find((r) => r?.route === proof.route && r?.viewport === proof.viewport)
  if (!row) return open(`no QA row for ${proof.route} × ${proof.viewport}`)
  const strict = strictOf(qa.result)
  const { failing, refuted } = rowStatus(row, strict)
  const shot = typeof row.screenshot === 'string' ? row.screenshot : null
  if (failing) {
    const first = findingsOf(row).find((f) => isFindingFailing(f, strict))
    return { status: 'fail', note: `${failing} finding(s): ${first.type} ${oneLine(first.message)}`, strength, refuted: 0, screenshot: shot }
  }
  const noShot = screenshotProblem(shot, qa.branch, committed)
  if (noShot) return open(noShot)
  if (!refuted) return { status: 'pass', note: '', strength, refuted: 0, screenshot: shot }
  // Only the refutations that kept the row from failing (non-strict third-party ones never could).
  const reasons = findingsOf(row).filter((f) => f?.refuted && (!f.thirdParty || strict)).map((f) => oneLine(f.refuted.reason))
  return { status: 'pass', note: `${refuted} refuted: ${reasons.join('; ')}`, strength, refuted, screenshot: shot }
}

// qaPrItems(qa) → lines for the PR's Open items AND "Not covered by this PR". Only when
// qa.enabled is true: "not configured" adds nothing. A skip (or no current result) is one
// "Preview QA ⚠️ skipped — <reason>" line; a ran result adds its open[] and notCovered[].
export function qaPrItems(qa) {
  if (!qa || !qa.enabled) return []
  if (!isRan(qa)) {
    const reason = qa.result && qa.result.status !== 'ran' && qa.result.branch === qa.branch
      ? oneLine(qa.result.reason) || 'no reason recorded'
      : qa.problem
    return [`Preview QA ⚠️ skipped — ${reason}`]
  }
  const strings = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string' && s.trim()).map((s) => oneLine(s, 300)) : [])
  return [...strings(qa.result.open), ...strings(qa.result.notCovered).map((f) => `Not covered by preview QA: ${f}`)]
}

// refutedQaLines(qa) → one line per refuted finding in a current ran result, for the PR body's
// "### Refuted QA findings" section. Empty when nothing is refuted (the section is then omitted).
export function refutedQaLines(qa) {
  if (!isRan(qa)) return []
  return qa.result.rows.flatMap((row) => findingsOf(row).filter((f) => f?.refuted).map((f) => {
    const r = f.refuted
    return `- ${row.route} × ${row.viewport} — ${f.type} (${f.origin}) "${oneLine(f.message, 300)}" — refuted: ${oneLine(r.reason)} · evidence: ${oneLine(r.evidence)} · votes ${oneLine(r.votes)}`
  }))
}

// qaSummaryLine(qa) → forge-summary.mjs's QA line.
export function qaSummaryLine(qa) {
  if (!qa || !qa.enabled) return 'QA: not configured'
  if (qa.result && qa.result.branch === qa.branch && qa.result.status !== 'ran') {
    return `QA: ⚠️ skipped — ${oneLine(qa.result.reason) || 'no reason recorded'}`
  }
  if (!isRan(qa)) return `QA: ⚠️ skipped — ${DID_NOT_RUN_HERE}`
  const { rows } = qa.result
  const routes = new Set(rows.map((r) => r?.route)).size
  const viewports = Array.isArray(qa.result.viewports) ? qa.result.viewports.length : new Set(rows.map((r) => r?.viewport)).size
  const c = countFindings(rows, strictOf(qa.result))
  const extra = c.refuted || c.thirdParty ? ` (${c.refuted} refuted, ${c.thirdParty} third-party)` : ''
  return `QA: ${routes}×${viewports}, ${c.failing} findings${extra}`
}

// ── open-items: SKIPPED.md gets the skip, nothing else ───────────────────────
// addOpenItem(text, line) → text with `line` under "## Open items" (the section is created at
// the end when absent). Idempotent: a line already in the section is not added again.
export function addOpenItem(text, line) {
  const src = String(text ?? '')
  const eol = src.includes('\r\n') ? '\r\n' : '\n'
  const ls = src.split(/\r?\n/)
  const start = ls.findIndex((l) => /^##\s+Open items\s*$/i.test(l))
  if (start < 0) {
    const body = src.replace(/(\r?\n)*$/, '')
    return `${body ? `${body}${eol}${eol}` : ''}## Open items${eol}${eol}${line}${eol}`
  }
  const nextHeading = ls.findIndex((l, i) => i > start && /^#{1,2}\s/.test(l))
  const end = nextHeading < 0 ? ls.length : nextHeading
  if (ls.slice(start + 1, end).some((l) => l.trim() === line)) return src
  let at = end
  while (at > start + 1 && !ls[at - 1].trim()) at -= 1
  const padded = at === start + 1 ? ['', line] : [line]
  return [...ls.slice(0, at), ...padded, ...ls.slice(at)].join(eol)
}

// open-items CLI: always exits 0. Adds `- [ ] Preview QA ⚠️ skipped — <reason> (<sha7>)` to
// SKIPPED.md (or --skipped <file>, inside --cwd) only when qa.result.json says skipped. A ran
// result, not-covered files included, stays in the PR body: SKIPPED.md is outside the
// verify-head allowlist, so writing it after QA would force a re-run.
export function cmdOpenItems({ skipped }, io) {
  const result = io.readJson(RESULT_FILE)
  if (!result || result.status !== 'skipped') return io.emit({ added: [] })
  const rel = skipped || 'SKIPPED.md'
  if (!io.inside(rel)) return io.emit({ added: [], warnings: [`--skipped ${rel} is outside --cwd`] })
  const sha = String(result.sha ?? result.testedSha ?? '').slice(0, 7) || 'unknown sha'
  const line = `- [ ] Preview QA ⚠️ skipped — ${oneLine(result.reason, 300) || 'no reason recorded'} (${sha})`
  const before = io.readText(rel) ?? '# Skipped\n'
  const after = addOpenItem(before, line)
  if (after === before) return io.emit({ added: [] })
  const failed = io.writeText(rel, after)
  if (failed) return io.emit({ added: [], warnings: [`could not write ${rel}: ${failed}`] })
  return io.emit({ added: [line] })
}
