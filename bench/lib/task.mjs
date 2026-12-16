// Task corpus: schema check and helpers. Pure except loadTasks (reads bench/tasks/*/task.json).
import fs from 'node:fs'
import path from 'node:path'

export const TYPES = ['feature', 'bugfix', 'refactor', 'security']
export const SIZES = ['S', 'M', 'L']
export const LICENSES = ['MIT', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', 'ISC', '0BSD']
const SHA_RE = /^[0-9a-f]{40}$/
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

// Size bucket by non-test files changed (PROTOCOL §3): S 1-2, M 3-5, L 6+.
export function sizeBucket(files) {
  const n = Number(files)
  if (!Number.isInteger(n) || n < 1) return null
  return n <= 2 ? 'S' : n <= 5 ? 'M' : 'L'
}

// A path that does not count towards size: tests, fixtures of tests, lockfiles, changelogs.
const NON_SOURCE_RE = /(^|\/)(__tests__|tests?|spec|__snapshots__)\/|\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|CHANGELOG(\.md)?|HISTORY\.md)$/i
export function isSourceFile(p) { return !NON_SOURCE_RE.test(String(p).replace(/\\/g, '/')) }
export function countSourceFiles(paths) { return paths.filter(isSourceFile).length }

export function isPostCutoff(mergedAt, cutoff) {
  // cutoff is "YYYY-MM" (end of that month) or "YYYY-MM-DD"
  if (!DATE_RE.test(String(mergedAt)) || !cutoff) return false
  const end = /^\d{4}-\d{2}$/.test(cutoff) ? `${cutoff}-31` : cutoff
  return mergedAt > end
}

// checkTask(task) -> list of problems (empty = valid). Does not touch the file system.
export function checkTask(t) {
  const p = []
  if (!t || typeof t !== 'object') return ['task is not an object']
  if (!/^[a-z0-9][a-z0-9-]*$/.test(t.id || '')) p.push('id must be lowercase kebab-case')
  if (!['real', 'fixture'].includes(t.kind)) p.push('kind must be real or fixture')
  if (!TYPES.includes(t.type)) p.push(`type must be one of ${TYPES.join(', ')}`)
  if (!SIZES.includes(t.size)) p.push('size must be S, M or L')
  if (sizeBucket(t.filesChanged) !== t.size) p.push(`size ${t.size} does not match filesChanged ${t.filesChanged}`)
  if (typeof t.testCmd !== 'string' || !t.testCmd.includes('{file}')) p.push('testCmd must contain {file}')
  if (typeof t.install !== 'string' || !/--ignore-scripts/.test(t.install)) p.push('install must use --ignore-scripts')
  if (!Array.isArray(t.checks)) p.push('checks must be an array')
  else for (const c of t.checks) if (!c || !['build', 'lint', 'typecheck'].includes(c.name) || typeof c.cmd !== 'string') p.push('each check needs name build|lint|typecheck and cmd')
  if (!Array.isArray(t.hiddenTests) || !t.hiddenTests.length) p.push('hiddenTests must be a non-empty array')
  else for (const h of t.hiddenTests) if (!h || typeof h.path !== 'string' || !/^[0-9a-f]{64}$/.test(h.sha256 || '')) p.push('each hidden test needs path and sha256')
  if (!Array.isArray(t.preTests)) p.push('preTests must be an array')
  const hidden = new Set((t.hiddenTests || []).map((h) => h.path))
  if ((t.preTests || []).some((x) => hidden.has(x))) p.push('a preTest is also a hidden test')
  const s = t.source || {}
  if (t.kind === 'real') {
    if (!/^[\w.-]+\/[\w.-]+$/.test(s.repo || '')) p.push('source.repo must be owner/name')
    if (!LICENSES.includes(s.license)) p.push(`source.license must be permissive (${LICENSES.join(', ')})`)
    if (!SHA_RE.test(s.parentSha || '') || !SHA_RE.test(s.mergeSha || '')) p.push('source.parentSha and mergeSha must be full SHAs')
    if (!Number.isInteger(s.pr)) p.push('source.pr must be an integer')
    if (!DATE_RE.test(s.mergedAt || '')) p.push('source.mergedAt must be YYYY-MM-DD')
  } else if (t.kind === 'fixture') {
    if (typeof s.fixture !== 'string') p.push('source.fixture must name the fixture app')
    if (typeof s.solution !== 'string') p.push('source.solution must name the reference solution patch')
  }
  if (typeof t.postCutoff !== 'boolean') p.push('postCutoff must be a boolean')
  return p
}

export function loadTasks(dir) {
  const out = []
  for (const name of fs.readdirSync(dir).sort()) {
    const f = path.join(dir, name, 'task.json')
    if (!fs.existsSync(f)) continue
    const t = JSON.parse(fs.readFileSync(f, 'utf8'))
    t.statement = fs.readFileSync(path.join(dir, name, 'statement.md'), 'utf8').replace(/\r\n/g, '\n').trim()
    out.push(t)
  }
  return out
}
