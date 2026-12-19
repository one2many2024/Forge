// Secondary quality metrics of PROTOCOL v2 §4.3: diff size and unrelated files, security findings
// introduced, mutation score of the tests an arm added, and the frozen edge-case tests. The pure parts
// are exported for tests; the executor parts run inside the run container after the session, with the
// container disconnected from every network.
import { classifyPath, parseDiff } from './blind.mjs'
import { mulberry32 } from './stats.mjs'
import { fileCmd } from './workspace.mjs'

// ── diff size and unrelated files ─────────────────────────────────────────────
// numstat: [{ path, added, deleted }]; refFiles: paths the reference change touched.
// Unrelated = source or tool-copy files the reference did not touch (tests never count). Run state
// under .a5c/ etc., docs and lockfiles are counted apart and are not in diffLines.
export function diffStats(numstat, refFiles = []) {
  const ref = new Set(refFiles)
  const s = { codeFiles: 0, codeFileList: [], diffLines: 0, unrelatedFiles: [], artifactFiles: 0, docFiles: 0, lockFiles: 0, testFilesChanged: [] }
  for (const f of numstat) {
    const cls = classifyPath(f.path)
    if (cls === 'artifact') { s.artifactFiles++; continue }
    if (cls === 'doc') { s.docFiles++; continue }
    if (cls === 'lockfile') { s.lockFiles++; continue }
    s.codeFiles++
    s.codeFileList.push(f.path)
    s.diffLines += (Number(f.added) || 0) + (Number(f.deleted) || 0)
    if (cls === 'test') s.testFilesChanged.push(f.path)
    else if (!ref.has(f.path)) s.unrelatedFiles.push(f.path)
  }
  s.unrelatedFiles.sort()
  s.testFilesChanged.sort()
  return s
}

export function parseNumstat(text) {
  return String(text).replace(/\r\n/g, '\n').split('\n').filter(Boolean).map((l) => {
    const [a, d, ...p] = l.split('\t')
    return { path: p.join('\t'), added: a === '-' ? 0 : Number(a), deleted: d === '-' ? 0 : Number(d) }
  })
}

// addedLines(diff) -> { path: [new-file line numbers added] }
export function addedLines(diff) {
  const out = {}
  for (const sec of parseDiff(diff)) {
    const lines = []
    let n = 0
    let inHunk = false
    for (const l of sec.text.split('\n')) {
      const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l)
      if (h) { n = Number(h[1]); inHunk = true; continue }
      if (!inHunk) continue
      if (l.startsWith('+') && !l.startsWith('+++')) lines.push(n++)
      else if (l.startsWith(' ')) n++
      else if (l.startsWith('\\')) continue
    }
    if (lines.length) out[sec.path] = lines
  }
  return out
}

// ── security findings introduced ──────────────────────────────────────────────
// Findings are { file, ruleId, source } (source = the flagged line's text). Introduced = the multiset of
// result findings minus the base findings, keyed by file, rule and trimmed source line, so moving code
// does not count as new.
export function sastDelta(base, result) {
  const key = (f) => `${f.file}\u0000${f.ruleId}\u0000${String(f.source || '').trim()}`
  const left = new Map()
  for (const f of base) left.set(key(f), (left.get(key(f)) || 0) + 1)
  const out = []
  for (const f of result) {
    const k = key(f)
    if (left.get(k) > 0) left.set(k, left.get(k) - 1)
    else out.push(f)
  }
  return out
}

// ── mutation score ────────────────────────────────────────────────────────────
// A fixed operator set (PROTOCOL v2 §4.3), applied to the first occurrence on a line the arm added in a
// JS/TS source file. Comment and import lines are skipped.
export const MUTATION_OPS = Object.freeze([
  ['===', /===/, '!=='], ['!==', /!==/, '==='],
  ['==', /(?<![=!])==(?!=)/, '!='], ['!=', /(?<![=!])!=(?!=)/, '=='],
  ['>=', /(?<![=>])>=/, '<'], ['<=', /(?<![<=])<=/, '>'],
  [' > ', / > /, ' <= '], [' < ', / < /, ' >= '],
  ['&&', /&&/, '||'], ['||', /\|\|/, '&&'],
  ['true', /\btrue\b/, 'false'], ['false', /\bfalse\b/, 'true'],
  [' + ', / \+ /, ' - '], [' - ', / - /, ' + '],
])
const SKIP_LINE_RE = /^\s*(\/\/|\/\*|\*|import\b|export\s+\*\s+from|export\s+\{[^}]*\}\s+from)/
export const MUTABLE_FILE_RE = /\.[cm]?[jt]sx?$/

export function mutantsFor(source, lines, { max = 20, seed = 1 } = {}) {
  const text = String(source).replace(/\r\n/g, '\n').split('\n')
  const all = []
  for (const ln of [...new Set(lines)].sort((a, b) => a - b)) {
    const original = text[ln - 1]
    if (original === undefined || SKIP_LINE_RE.test(original)) continue
    MUTATION_OPS.forEach(([name, re, to], k) => {
      if (!re.test(original)) return
      all.push({ line: ln, op: `${name.trim()} -> ${to.trim()}`, opIndex: k, original, mutated: original.replace(re, to) })
    })
  }
  if (all.length <= max) return all
  const rng = mulberry32(seed)
  const idx = all.map((_, i) => i)
  for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]] }
  return idx.slice(0, max).sort((a, b) => a - b).map((i) => all[i])
}

export function mutationScore({ mutants, killed, testsAdded, baselineFails = false }) {
  if (baselineFails) return { score: null, noTestsAdded: false, reason: 'the added tests fail on the unmutated result' }
  if (!mutants) return { score: null, noTestsAdded: testsAdded === 0, reason: 'no mutable added source line' }
  if (!testsAdded) return { score: 0, noTestsAdded: true, reason: 'no tests added' }
  return { score: killed / mutants, noTestsAdded: false, reason: null }
}

// ── executor parts (inside the run container, no network) ─────────────────────
const pick = (r) => ({ ok: !!r.ok, code: r.code, timedOut: !!r.timedOut, tail: r.ok ? '' : String(r.tail || '').slice(-800) })

// Frozen edge-case tests: written in, run one by one, removed again.
export function runEdgeTests(ex, task, edges, opts = {}) {
  return edges.map((e) => {
    try { ex.write(e.path, e.buf); return { path: e.path, ...pick(ex.sh(fileCmd(task.testCmd, e.path), opts)) } } finally { ex.rm(e.path) }
  })
}

// The arm's tests against each mutant; a mutant is killed when any of them fails or times out.
export function runMutation(ex, task, { diff, testFiles, max = 20, seed = 20261218, opts = {} }) {
  const runTests = () => testFiles.every((f) => ex.sh(fileCmd(task.testCmd, f), opts).ok)
  const per = addedLines(diff)
  const mutants = []
  for (const [file, lines] of Object.entries(per)) {
    if (classifyPath(file) !== 'source' || !MUTABLE_FILE_RE.test(file)) continue
    const buf = ex.read(file)
    if (!buf) continue
    for (const m of mutantsFor(buf.toString('utf8'), lines, { max: Number.MAX_SAFE_INTEGER })) mutants.push({ file, ...m })
  }
  const chosen = mutants.length > max ? (() => {
    const rng = mulberry32(seed); const idx = mutants.map((_, i) => i)
    for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]] }
    return idx.slice(0, max).sort((a, b) => a - b).map((i) => mutants[i])
  })() : mutants
  if (!testFiles.length || !chosen.length) return { ...mutationScore({ mutants: chosen.length, killed: 0, testsAdded: testFiles.length }), mutants: chosen.length, killed: 0 }
  if (!runTests()) return { ...mutationScore({ mutants: chosen.length, killed: 0, testsAdded: testFiles.length, baselineFails: true }), mutants: chosen.length, killed: 0 }
  let killed = 0
  for (const m of chosen) {
    const orig = ex.read(m.file)
    const lines = orig.toString('utf8').split('\n')
    const eol = lines[m.line - 1].endsWith('\r') ? '\r' : ''
    lines[m.line - 1] = m.mutated + (eol && !m.mutated.endsWith('\r') ? eol : '')
    try { ex.write(m.file, Buffer.from(lines.join('\n'))); if (!runTests()) killed++ } finally { ex.write(m.file, orig) }
  }
  return { ...mutationScore({ mutants: chosen.length, killed, testsAdded: testFiles.length }), mutants: chosen.length, killed }
}

// Static analysis with the pinned tool in the image (PROTOCOL v2 §4.3): ESLint + eslint-plugin-security
// + typescript-eslint's parser, under a config of our own (the repository's own config is not used).
export const SAST_DIR = '/opt/sast'
export const SAST_FILE_RE = /\.[cm]?[jt]sx?$/
const SAST_CONFIG = `import security from '${SAST_DIR}/node_modules/eslint-plugin-security/index.js'
import tseslint from '${SAST_DIR}/node_modules/typescript-eslint/dist/index.js'
export default [
  { files: ['**/*.{js,mjs,cjs,jsx,ts,tsx,mts,cts}'], languageOptions: { parser: tseslint.parser, ecmaVersion: 'latest', sourceType: 'module' },
    plugins: { security }, rules: { ...security.configs.recommended.rules, 'no-eval': 'error', 'no-implied-eval': 'error', 'no-new-func': 'error' } },
]
`
export function sastFindings(ex, { files, baseSha }) {
  const targets = files.filter((f) => SAST_FILE_RE.test(f) && classifyPath(f) === 'source')
  const dir = '.bench-sast'
  const lint = (paths) => {
    if (!paths.length) return []
    const r = ex.sh(`${SAST_DIR}/node_modules/.bin/eslint --no-warn-ignored -c ${dir}/eslint.config.mjs -f json ${paths.map((p) => JSON.stringify(p)).join(' ')} > ${dir}/out.json; test -s ${dir}/out.json`, { timeoutMs: 10 * 60_000 })
    if (!r.ok) throw new Error(`static analysis failed: ${r.tail.slice(-300)}`)
    return JSON.parse(String(ex.read(`${dir}/out.json`)))
  }
  try {
    ex.write(`${dir}/eslint.config.mjs`, Buffer.from(SAST_CONFIG))
    const toFindings = (results, mapPath) => results.flatMap((r) => {
      const rel = mapPath(r.filePath)
      const buf = ex.read(r.filePath.startsWith('/') ? r.filePath.replace(/^\/work\/repo\//, '') : r.filePath)
      const text = buf ? buf.toString('utf8').split('\n') : []
      return (r.messages || []).filter((m) => m.ruleId).map((m) => ({ file: rel, ruleId: m.ruleId, line: m.line, source: text[m.line - 1] || '' }))
    })
    const strip = (p) => String(p).replace(/\\/g, '/').replace(/^.*?\/work\/repo\//, '')
    const result = toFindings(lint(targets.filter((f) => ex.read(f) !== null)), strip)
    const basePaths = []
    for (const f of targets) {
      let buf = null
      try { buf = Buffer.from(ex.git(['show', `${baseSha}:${f}`]) + '\n') } catch { /* new file */ }
      if (buf) { ex.write(`${dir}/base/${f}`, buf); basePaths.push(`${dir}/base/${f}`) }
    }
    const base = toFindings(lint(basePaths), (p) => strip(p).replace(new RegExp(`^${dir}/base/`), ''))
    return { base, result, introduced: sastDelta(base, result) }
  } finally { ex.sh(`rm -rf ${dir}`) }
}

// qualityOf(ex, { task, baseSha, edges, refFiles, sast, opts }) -> the secondary metrics of one finished
// run, measured on the tree the arm left (after hidden-test grading has rolled back). `edges` are the
// frozen edge tests ([{ path, buf }]); `sast` defaults to the pinned tool in the image.
export function qualityOf(ex, { task, baseSha, edges = [], refFiles = [], sast = sastFindings, opts = { timeoutMs: 10 * 60_000 } }) {
  ex.git(['add', '-A', '-N', '.'])
  const diff = ex.git(['diff', '--binary', baseSha])
  const stats = diffStats(parseNumstat(ex.git(['diff', '--numstat', baseSha])), refFiles)
  const graderOnly = new Set([...(task.hiddenTests || []).map((h) => h.path), ...edges.map((e) => e.path)])
  const edgeResults = runEdgeTests(ex, task, edges, opts)
  const security = sast(ex, { files: stats.codeFileList, baseSha })
  const testFiles = stats.testFilesChanged.filter((f) => !graderOnly.has(f) && ex.read(f) !== null)
  const mutation = runMutation(ex, task, { diff, testFiles, opts })
  return {
    edgeResults, edgePassRate: edges.length ? edgeResults.filter((r) => r.ok).length / edges.length : null,
    securityIntroduced: security.introduced.length, securityFindings: security.introduced,
    mutationScore: mutation.score, noTestsAdded: mutation.noTestsAdded, mutation: { mutants: mutation.mutants, killed: mutation.killed, reason: mutation.reason },
    unrelatedFiles: stats.unrelatedFiles.length, unrelatedFileList: stats.unrelatedFiles, diffLines: stats.diffLines,
    artifactFiles: stats.artifactFiles, docFiles: stats.docFiles, testFilesChanged: stats.testFilesChanged,
    finalDiff: diff,
  }
}
