// forge-qa-evidence.mjs — Preview QA as seen by the PR: the `qa` evidence proof type graded by
// forge-evidence.mjs, the PR body's QA lines (skip / open / not covered, "Refuted QA findings"),
// forge-summary.mjs's `QA:` line, and `forge-qa.mjs open-items` (the SKIPPED.md entry for a skip).
//
// forge-evidence.mjs and forge-summary.mjs load this file lazily, so they still run alone in a
// repo that never enabled QA; it travels with the other scripts/forge-qa*.mjs. Grading reuses
// the result contract in forge-qa-findings.mjs (isFindingFailing, rowStatus, countFindings) and
// verify-head from forge-qa-head.mjs. Dependency-free. Git and file I/O come in through `git` /
// `io` (loadQa, cmdOpenItems); everything else is pure. Nothing runs on import.

import { isObj, prSlug, readQaConfig } from './forge-qa-config.mjs'
import { RESULT_FILE, countFindings, isFindingFailing, refutationProblem, rowStatus, screenshotPattern } from './forge-qa-findings.mjs'
import { TESTED_RE, verifyHead } from './forge-qa-head.mjs'

const MISSING = 'QA did not run (qa.result.json missing)'
const UNREADABLE = 'QA did not run (qa.result.json unreadable)'
const NO_ROWS = 'QA ran but recorded no rows'
const DID_NOT_RUN_HERE = 'QA is enabled but did not run on this branch'
const MAX_NOTE_MESSAGE = 200
const oneLine = (s, max = MAX_NOTE_MESSAGE) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const sha7 = (s) => String(s ?? '').slice(0, 7)

// ── markdown safety ──────────────────────────────────────────────────────────
// Anything GitHub would render as more than text: emphasis, code, tables, HTML/autolinks, links
// and images (`](`, `![`, `]:` definitions), bare URLs, @mentions, emoji shortcodes, entities.
const MD_RISKY = /[<>*_`|\\@~!]|\]\s*[([:]|:\/\/|www\.|:[a-z0-9_+-]+:|&#?[a-z0-9]+;/i

// mdInline(s) → page-controlled text (a console message, a refutation reason, an open entry) made
// safe for one line of the PR body: whitespace collapsed to one line, and anything markdown could
// act on wrapped in a code span whose fence is longer than any backtick run inside it. Plain text
// is returned unchanged.
export function mdInline(s, max = MAX_NOTE_MESSAGE) {
  const text = oneLine(s, max)
  if (!MD_RISKY.test(text)) return text
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = '`'.repeat(longest + 1)
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
  return `${fence}${pad}${text}${pad}${fence}`
}
// A well-formed origin (scheme://host[:port]) cannot carry markup and stays readable.
const mdOrigin = (o) => (typeof o === 'string' && /^https?:\/\/[a-z0-9.-]+(:\d+)?$/i.test(o) ? o : mdInline(o))

// ── loading ──────────────────────────────────────────────────────────────────
// Every row a plain object with a string route and viewport and an array of findings, and every
// finding an object. Anything else is unreadable: never graded, never allowed to crash a renderer.
const rowsWellFormed = (rows) => rows.every((r) => isObj(r) && typeof r.route === 'string' && typeof r.viewport === 'string'
  && Array.isArray(r.findings) && r.findings.every(isObj))

// A refutation that does not re-validate is dropped, so the finding fails again, and the
// reason is kept for the note. Every grader reads the rows this returns.
const withCheckedRefutations = (rows, slug) => rows.map((row) => ({
  ...row,
  findings: row.findings.map((f) => {
    const problem = f.refuted ? refutationProblem(f.refuted, slug) : null
    return problem ? { ...f, refuted: null, refutationProblem: problem } : f
  }),
}))

// The commit QA tested must still be what HEAD ships, apart from QA's own artifacts (verify-head).
// → { problem } | { warning } | {}. A testedSha this clone does not have (shallow clone, rewritten
// history) cannot be checked here: that is a visible warning, not a pass and not a failure.
async function headCheck(testedSha, slug, { git, verify }) {
  const stale = (why) => ({ problem: `QA tested ${sha7(testedSha) || 'unknown'}; HEAD changed since: ${why}` })
  if (typeof testedSha !== 'string' || !TESTED_RE.test(testedSha)) return stale('qa.result.json records no testedSha')
  if (!git) return stale('HEAD could not be checked')
  try {
    const known = await git(['cat-file', '-e', `${testedSha}^{commit}`])
    if (known.code !== 0) return { warning: `Preview QA ⚠️ tested commit ${sha7(testedSha)} is not in this clone; HEAD could not be checked against it` }
    const r = await verify({ tested: testedSha, slug }, { git })
    if (r && r.ok) return {}
    return stale(r && Array.isArray(r.offending) && r.offending.length ? r.offending.join(', ') : (r && r.reason) || 'verify-head failed')
  } catch (e) {
    return stale(`HEAD could not be checked (${oneLine(e?.message ?? e, 100)})`)
  }
}

// loadQa({ forgeJson, resultText, branch, git, verify }) → the QA state every renderer reads:
//   { enabled, branch, result | null, problem | null, kind: 'skip' | 'open' | null, warning }
// `problem` is why the file cannot stand for this branch. kind 'skip': missing, unreadable,
// another branch, or a skip (a skipped result is kept so its reason can be shown, never graded).
// kind 'open': it ran, but recorded no rows, or HEAD moved past the tested commit. `git(args)` →
// { code, stdout } runs in the repo; `verify` defaults to verify-head (a test seam).
export async function loadQa({ forgeJson, resultText, branch, git, verify = verifyHead }) {
  const enabled = readQaConfig(forgeJson).enabled === true
  const state = { enabled, branch: branch || null, result: null, problem: null, kind: null, warning: null }
  const skip = (problem, result = null) => ({ ...state, result, problem, kind: 'skip' })
  if (resultText === null || resultText === undefined) return skip(MISSING)
  let result
  try { result = JSON.parse(String(resultText).replace(/^﻿/, '')) } catch { return skip(UNREADABLE) }
  if (!isObj(result)) return skip(UNREADABLE)
  if (result.branch !== state.branch) return skip(`qa.result.json is from branch ${result.branch}`)
  if (result.status !== 'ran') return skip(`QA skipped — ${oneLine(result.reason) || 'no reason recorded'}`, result)
  if (!Array.isArray(result.rows) || !rowsWellFormed(result.rows)) return skip(UNREADABLE)
  if (!result.rows.length) return { ...state, result, problem: NO_ROWS, kind: 'open' }
  const slug = prSlug(state.branch)
  const head = await headCheck(result.testedSha, slug, { git, verify })
  if (head.problem) return { ...state, result, problem: head.problem, kind: 'open' }
  return { ...state, result: { ...result, rows: withCheckedRefutations(result.rows, slug) }, warning: head.warning ?? null }
}

const isRan = (qa) => Boolean(qa && qa.result && !qa.problem)
const strictOf = (result) => result?.strictThirdParty === true

// The screenshot a row cites must be a committed .png one level under docs/pr/<slug>/qa/.
// `committed(path)` is injected (forge-evidence passes `git cat-file -e HEAD:<path>`).
function screenshotProblem(shot, branch, committed) {
  const slug = prSlug(branch)
  const ok = typeof shot === 'string' && screenshotPattern(slug).test(shot) && committed(shot)
  return ok ? null : `screenshot not committed under docs/pr/${slug}/qa/`
}

// gradeQaProof(proof, qa, { committed }) → { status, note, strength, refuted, screenshot }.
// The status is computed here from qa.result.json; anything the agent wrote is ignored.
// Checked in order: proof shape, file, branch, skip, shape, rows, HEAD, row, failing findings
// (a refutation that does not re-validate counts as failing), screenshot, refuted.
export function gradeQaProof(proof, qa, { committed }) {
  const strength = ['qa', ...(isRan(qa) && qa.result.source ? [`preview: ${qa.result.source}`] : [])]
  const open = (note) => ({ status: 'open', note, strength, refuted: 0, screenshot: null })
  if (typeof proof?.route !== 'string' || !proof.route || typeof proof?.viewport !== 'string' || !proof.viewport) {
    return open('qa proof needs route and viewport')
  }
  if (!qa) return open(MISSING)
  if (qa.problem) return open(qa.problem)
  const row = qa.result.rows.find((r) => r.route === proof.route && r.viewport === proof.viewport)
  if (!row) return open(`no QA row for ${proof.route} × ${proof.viewport}`)
  const strict = strictOf(qa.result)
  const { failing, refuted } = rowStatus(row, strict)
  const shot = typeof row.screenshot === 'string' ? row.screenshot : null
  const noShot = screenshotProblem(shot, qa.branch, committed)
  if (failing) {
    const first = row.findings.find((f) => isFindingFailing(f, strict))
    const why = first.refutationProblem ? ` (${first.refutationProblem})` : ''
    const note = `${failing} finding(s): ${mdInline(first.type)} ${mdInline(first.message)}${why}`
    return { status: 'fail', note, strength, refuted: 0, screenshot: noShot ? null : shot }
  }
  if (noShot) return open(noShot)
  if (!refuted) return { status: 'pass', note: '', strength, refuted: 0, screenshot: shot }
  // Only the refutations that kept the row from failing (non-strict third-party ones never could).
  const reasons = row.findings.filter((f) => f.refuted && (!f.thirdParty || strict)).map((f) => mdInline(f.refuted.reason))
  return { status: 'pass', note: `${refuted} refuted: ${reasons.join('; ')}`, strength, refuted, screenshot: shot }
}

// qaPrItems(qa) → lines for the PR's Open items AND "Not covered by this PR". Only when
// qa.enabled is true: "not configured" adds nothing. A skip (or no current result) is one
// "Preview QA ⚠️ skipped — <reason>" line; a ran result that cannot be graded (no rows, HEAD
// moved) is one "Preview QA ⚠️ open — <why>" line; a ran result adds its open[] and notCovered[].
export function qaPrItems(qa) {
  if (!qa || !qa.enabled) return []
  if (qa.kind === 'open') return [`Preview QA ⚠️ open — ${qa.problem}`]
  if (!isRan(qa)) {
    const reason = qa.result && qa.result.status !== 'ran' && qa.result.branch === qa.branch
      ? oneLine(qa.result.reason) || 'no reason recorded'
      : qa.problem
    return [`Preview QA ⚠️ skipped — ${reason}`]
  }
  const strings = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string' && s.trim()).map((s) => mdInline(s, 300)) : [])
  return [
    ...(qa.warning ? [qa.warning] : []),
    ...strings(qa.result.open),
    ...strings(qa.result.notCovered).map((f) => `Not covered by preview QA: ${f}`),
  ]
}

// refutedQaLines(qa) → one line per refuted finding in a current ran result, for the PR body's
// "### Refuted QA findings" section. Empty when nothing is refuted (the section is then omitted).
// A refutation that did not re-validate is not listed: its finding fails instead.
export function refutedQaLines(qa) {
  if (!isRan(qa)) return []
  return qa.result.rows.flatMap((row) => row.findings.filter((f) => f.refuted).map((f) => {
    const r = f.refuted
    return `- ${mdInline(row.route)} × ${mdInline(row.viewport)} — ${mdInline(f.type)} (${mdOrigin(f.origin)}) "${mdInline(f.message, 300)}" — refuted: ${mdInline(r.reason)} · evidence: ${mdInline(r.evidence)} · votes ${mdInline(r.votes)}`
  }))
}

// qaSummaryLine(qa) → forge-summary.mjs's QA line. Refuted is counted per row with rowStatus's
// rule, so a non-strict third-party refutation (which never kept a row from failing) is not.
export function qaSummaryLine(qa) {
  if (!qa || !qa.enabled) return 'QA: not configured'
  if (qa.result && qa.result.branch === qa.branch && qa.result.status !== 'ran') {
    return `QA: ⚠️ skipped — ${oneLine(qa.result.reason) || 'no reason recorded'}`
  }
  if (qa.kind === 'open') return `QA: ⚠️ open — ${qa.problem}`
  if (qa.problem === UNREADABLE) return `QA: ⚠️ skipped — ${UNREADABLE}`
  if (!isRan(qa)) return `QA: ⚠️ skipped — ${DID_NOT_RUN_HERE}`
  const { rows } = qa.result
  const strict = strictOf(qa.result)
  const routes = new Set(rows.map((r) => r.route)).size
  const viewports = Array.isArray(qa.result.viewports) ? qa.result.viewports.length : new Set(rows.map((r) => r.viewport)).size
  const c = countFindings(rows, strict)
  const refuted = rows.reduce((n, r) => n + rowStatus(r, strict).refuted, 0)
  const extra = refuted || c.thirdParty ? ` (${refuted} refuted, ${c.thirdParty} third-party)` : ''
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
// SKIPPED.md (or --skipped <file>, inside --cwd) only when qa.result.json says skipped, on the
// current branch (a file from another branch adds nothing). A ran
// result, not-covered files included, stays in the PR body: SKIPPED.md is outside the
// verify-head allowlist, so writing it after QA would force a re-run.
export function cmdOpenItems({ skipped, branch }, io) {
  const result = io.readJson(RESULT_FILE)
  if (!result || result.status !== 'skipped') return io.emit({ added: [] })
  // `branch` is the current branch (forge-qa.mjs passes --branch or git's). When it cannot be
  // determined (no git), the file's word stands.
  if (branch && result.branch !== branch) {
    return io.emit({ added: [], warnings: [`qa.result.json is from branch ${result.branch}, not ${branch}`] })
  }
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

// ── table: the build sign-off's Markdown QA table ────────────────────────────
// qaTable({ enabled, result, branch }) → Markdown text, never JSON: one row per route × viewport
// (status via rowStatus, "pass · n refuted" never a plain pass; failing findings mdInline-escaped,
// with `|` escaped too because GFM splits a cell on it even inside a code span), or ONE line for
// not configured / skipped / unreadable / no rows. Refutations are re-validated like grading.
const cell = (s) => mdInline(s, 300).replace(/\|/g, '\\|')
export function qaTable({ enabled, result, branch }) {
  if (!enabled) return 'Preview QA: not configured (qa.enabled is not true in .a5c/forge.json)'
  if (result === null || result === undefined) return `Preview QA: ⚠️ skipped — ${MISSING}`
  if (!isObj(result)) return `Preview QA: ⚠️ skipped — ${UNREADABLE}`
  if (branch && result.branch !== branch) return `Preview QA: ⚠️ skipped — qa.result.json is from branch ${cell(result.branch)}`
  if (result.status !== 'ran') return `Preview QA: ⚠️ skipped — ${oneLine(result.reason) || 'no reason recorded'}`
  if (!Array.isArray(result.rows) || !rowsWellFormed(result.rows)) return `Preview QA: ⚠️ skipped — ${UNREADABLE}`
  if (!result.rows.length) return `Preview QA: ⚠️ open — ${NO_ROWS}`
  const strict = strictOf(result)
  const rows = withCheckedRefutations(result.rows, prSlug(branch || result.branch))
  const lines = rows.map((row) => {
    const { status, refuted } = rowStatus(row, strict)
    const label = status === 'fail' ? '❌ fail' : refuted ? `✅ pass · ${refuted} refuted` : '✅ pass'
    const failing = row.findings.filter((f) => isFindingFailing(f, strict)).map((f) => cell(`${f.type}: ${f.message}`))
    const shot = typeof row.screenshot === 'string' && row.screenshot ? cell(row.screenshot) : '—'
    return `| ${cell(row.route)} | ${cell(row.viewport)} | ${label} | ${failing.join('; ') || '—'} | ${shot} |`
  })
  return ['| Route | Viewport | Status | Failing findings | Screenshot |', '| --- | --- | --- | --- | --- |', ...lines].join('\n')
}

// table CLI: always exits 0; prints Markdown (not JSON) through io.print.
export function cmdTable({ branch }, cfg, io) {
  const text = io.readText(RESULT_FILE)
  let result = null
  if (text !== null) { try { result = JSON.parse(text.replace(/^﻿/, '')) } catch { result = 'unreadable' } }
  io.print(qaTable({ enabled: cfg.enabled === true, result, branch }))
  return 0
}
