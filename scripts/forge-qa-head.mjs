// forge-qa-head.mjs — Preview QA's two gates after a run: `refute` (a Verify-phase skeptic
// majority marks one finding as not real, with evidence) and `verify-head` (the commit QA
// tested is still what the PR head ships, apart from QA's own artifacts).
//
// Imported by forge-qa.mjs (the CLI, which dispatches here and re-exports the public surface).
// Dependency-free: git and the file reads come in through `io`, so tests pass fakes or a
// throwaway repo. Nothing runs on import.

import { prSlug } from './forge-qa-config.mjs'
import { RESULT_FILE, applyRefutation, escapeRe, isMajority, parseVotes, validateEvidenceRef } from './forge-qa-findings.mjs'

const TESTED_RE = /^[0-9a-f]{7,40}$/i
const ARTIFACT_FILES = Object.freeze([
  RESULT_FILE,
  '.a5c/forge/evidence.md',
  '.a5c/forge/evidence.result.json',
  '.a5c/forge/pr-body.md',
  '.a5c/forge/gaps.md',
])

// ── verify-head (Q4, R12) ────────────────────────────────────────────────────
// qaAllowlist(slug) → the exact paths a commit after QA may touch: one level of .png under
// docs/pr/<slug>/qa/, plus the five generated files. Nothing else, requirements.json and
// evidence.json included.
export function qaAllowlist(slug) {
  return { screenshots: new RegExp(`^docs/pr/${escapeRe(slug)}/qa/[^/]+\\.png$`), files: [...ARTIFACT_FILES] }
}

export function isAllowlisted(file, slug) {
  const { screenshots, files } = qaAllowlist(slug)
  const p = String(file ?? '').replace(/\\/g, '/')
  return files.includes(p) || screenshots.test(p)
}

const sha7 = (s) => String(s ?? '').slice(0, 7)

// verifyHead({ tested, slug }, { git }) → { ok: true, tested, head, changed } |
// { ok: false, reason, offending }. git(args[]) → { code, stdout } (sync or async).
export async function verifyHead({ tested, slug }, { git }) {
  const anc = await git(['merge-base', '--is-ancestor', tested, 'HEAD'])
  if (anc.code !== 0) return { ok: false, reason: `tested ${sha7(tested)} is not an ancestor of HEAD`, offending: [] }
  const head = await git(['rev-parse', 'HEAD'])
  if (head.code !== 0) return { ok: false, reason: 'could not read HEAD', offending: [] }
  // --no-renames: with rename detection a rename lists only its destination, so renaming
  // evidence.json → evidence.result.json would pass. -z: names are NUL-terminated, never
  // quoted, never split on newlines.
  const diff = await git(['-c', 'core.quotepath=off', 'diff', '--name-only', '--no-renames', '-z', `${tested}..HEAD`])
  if (diff.code !== 0) return { ok: false, reason: `git diff ${sha7(tested)}..HEAD failed`, offending: [] }
  const changed = diff.stdout.split('\0').filter(Boolean)
  const offending = changed.filter((p) => !isAllowlisted(p, slug))
  if (offending.length) return { ok: false, reason: `changed since QA: ${offending.join(', ')}`, offending }
  return { ok: true, tested, head: head.stdout.trim(), changed }
}

// verify-head CLI: 0 ok · 1 not ok · 2 bad args.
export async function cmdVerifyHead({ tested, branch }, io) {
  if (!tested || !TESTED_RE.test(tested)) {
    io.emit({ ok: false, reason: 'verify-head needs --tested <sha> (7-40 hex)', offending: [] })
    return 2
  }
  if (!branch) {
    io.emit({ ok: false, reason: 'could not determine the branch; pass --branch', offending: [] })
    return 2
  }
  const r = await verifyHead({ tested, slug: prSlug(branch) }, io)
  io.emit(r)
  return r.ok ? 0 : 1
}

// ── refute (Q3, R11) ─────────────────────────────────────────────────────────
const VERIFY_ONLY = 'refute is only allowed from the Verify phase (--phase verify)'

function refuteProblem({ phase, id, reason, evidence, votes }, result, exists) {
  if (phase !== 'verify') return VERIFY_ONLY
  if (!id) return 'refute needs --id <findingId>'
  if (!reason || !reason.trim()) return 'refute needs --reason <text>'
  if (!evidence) return 'refute needs --evidence <file:line | URL | screenshot path>'
  if (!votes) return 'refute needs --votes <k>/<n> from the Verify skeptics'
  const v = parseVotes(votes)
  if (!v) return `--votes must be <k>/<n> with k <= n; got ${JSON.stringify(votes)}`
  if (!isMajority(v)) return `--votes ${votes} is not a majority of the skeptics`
  if (!result || result.status !== 'ran' || !Array.isArray(result.rows)) return `no ran QA result in ${RESULT_FILE}`
  if (!validateEvidenceRef(evidence, { exists, slug: prSlug(result.branch) })) {
    return `--evidence ${JSON.stringify(evidence)} is not an existing file:line, an http(s) URL or a screenshot under docs/pr/<slug>/qa/`
  }
  return null
}

// refute CLI: 0 recorded · 2 rejected (qa.result.json unchanged).
export function cmdRefute(args, io) {
  const result = io.readJson(RESULT_FILE)
  const reject = (reason) => { io.emit({ ok: false, reason }); return 2 }
  const problem = refuteProblem(args, result, io.exists)
  if (problem) return reject(problem)
  const next = applyRefutation(result, {
    id: args.id, reason: args.reason.trim(), evidence: args.evidence.trim(), votes: args.votes.trim(),
  })
  if (!next) return reject(`no finding with id ${JSON.stringify(args.id)} in ${RESULT_FILE}`)
  const failed = io.writeJson(RESULT_FILE, next)
  if (failed) return reject(`could not write ${RESULT_FILE}: ${failed}`)
  const signature = next.refutations[next.refutations.length - 1].signature
  io.emit({ ok: true, id: args.id, signature })
  return 0
}
