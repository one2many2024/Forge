// Blinding for the grader and the human check (PROTOCOL v2 §4.2). Pure.
//
// The grader sees a NORMALISED diff: only code and test files, sorted by path, with no commit metadata
// (messages, authors, trailers, branch names — a `git diff` of the working tree has none, and anything
// before the first `diff --git` is dropped), no index hashes or modes, and every string that could name
// the tool that produced it scrubbed. The same rule applies to both arms.
//
// What is dropped, by path (classifyPath):
//   artifact  .a5c/, .claude/, .babysitter/ — run state (plans, frozen requirements, findings, evidence)
//   tooling   any path naming forge, babysitter or claude, and Forge's helper scripts copied into a
//             repository (scripts/forge-*.mjs, scripts/gate-summary.sh) with the tests written for them
//   doc       *.md, *.mdx, *.txt, *.rst, LICENSE, HISTORY, CHANGELOG
//   lockfile  package-lock.json, pnpm-lock.yaml, yarn.lock, bun.lock(b)
// What the grader sees: `source` and `test` files.

const ARTIFACT_RE = /^(\.a5c|\.claude|\.babysitter)\//i
const TOOLING_RE = /(forge|babysitter|claude)/i
const TOOL_FILES = new Set(['scripts/gate-summary.sh'])
const LOCK_RE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?)$/i
const DOC_RE = /\.(md|mdx|markdown|txt|rst)$|(^|\/)(LICENSE|LICENCE|HISTORY|CHANGELOG|AUTHORS)(\.[a-z]+)?$/i
const TEST_RE = /(^|\/)(__tests__|tests?|spec|__snapshots__)\/|\.(test|spec)\.[cm]?[jt]sx?$/i

export function classifyPath(p) {
  const s = String(p).replace(/\\/g, '/').replace(/^\.\//, '')
  if (ARTIFACT_RE.test(s)) return 'artifact'
  if (TOOLING_RE.test(s) || TOOL_FILES.has(s)) return 'tooling'
  if (LOCK_RE.test(s)) return 'lockfile'
  if (DOC_RE.test(s)) return 'doc'
  if (TEST_RE.test(s)) return 'test'
  return 'source'
}
export const isGradedPath = (p) => ['source', 'test'].includes(classifyPath(p))

// Markers that would reveal the arm. normaliseDiff's output must match none of them (tested on real
// diffs of both arms).
export const ARM_MARKERS = Object.freeze([
  /forge/i, /babysitter/i, /a5c/i, /claude/i, /anthropic/i,
  /co-authored-by/i, /claude-session/i, /generated with/i,
  /\b[RF]\d{1,3}\b/, // Forge requirement and finding ids (R1, F6) in test names, comments, proof markers
  /\b(requirements|findings|evidence)\.(json|md)\b/i,
  /^(From [0-9a-f]{7,}|From: |Subject: |Date: )/m,
])

export function findMarkers(text) {
  const out = []
  for (const re of ARM_MARKERS) {
    const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)
    for (const m of String(text).matchAll(g)) out.push(m[0])
  }
  return out
}

// Markers are REMOVED, never replaced by a placeholder: a placeholder would appear only where one arm
// left markers and would itself identify that arm.
const SCRUB = [
  [/(co-authored-by|claude-session|signed-off-by)\s*:.*$/gi, ''],
  [/generated with.*$/gi, ''],
  [/https?:\/\/claude\.ai\S*/gi, ''],
  [/\/forge:[\w-]+/gi, ''],
  [/\b(feat|fix|chore|refactor|forge)\/[\w./-]+/gi, ''],
  [/forge|babysitter|claude|anthropic|a5c/gi, ''],
  [/\b(requirements|findings|evidence)\.(json|md)\b/gi, ''],
  [/\b[RF]\d{1,3}\b:?\s?/g, ''],
]
const scrub = (line) => SCRUB.reduce((l, [re, to]) => l.replace(re, to), line)
const DROP_LINE_RE = /^(index [0-9a-f]+\.\.[0-9a-f]+|similarity index|dissimilarity index|old mode|new mode|deleted file mode|new file mode|rename from|rename to|copy from|copy to)/

// parseDiff(text) -> [{ path, text }] one entry per `diff --git` section (CRLF normalised).
export function parseDiff(text) {
  const t = String(text).replace(/\r\n/g, '\n')
  const at = t.search(/^diff --git /m)
  if (at < 0) return []
  return t.slice(at).split(/(?=^diff --git )/m).filter((s) => s.startsWith('diff --git ')).map((sec) => {
    const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(sec)
    return { path: m ? m[2] : sec.split('\n')[0], text: sec.endsWith('\n') ? sec : `${sec}\n` }
  })
}

export function normaliseDiff(text) {
  return parseDiff(text)
    .filter((s) => isGradedPath(s.path))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((s) => s.text.split('\n').filter((l) => !DROP_LINE_RE.test(l)).map(scrub).join('\n'))
    .join('')
}
