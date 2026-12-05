// forge-qa-routes.mjs — Preview QA's route derivation (R14, X3): which routes to visit, which
// changed pages cannot be visited (dynamic segments → open items), and which changed UI files
// map to no visited route (→ "not covered by preview QA").
//
// Imported by forge-qa.mjs (the CLI, which dispatches `routes` here and re-exports the pure
// functions). Dependency-free: git comes in through `io`. Nothing runs on import.

const PAGE_RE = /^(?:src\/)?app\/(?:(.+)\/)?page\.(?:tsx|jsx|ts|js)$/
const SPECIAL_RE = /^(?:src\/)?app\/(?:(.+)\/)?(?:layout|template|loading|error|not-found)\.(?:tsx|jsx|ts|js)$/
const UI_EXT_RE = /\.(?:tsx|jsx|css|scss|mdx)$/
const NOT_UI_RE = /(?:^|\/)__tests__\/|\.(?:test|spec|stories)\.[^/]+$/
const GROUP_RE = /^\((?!\.)[^)]*\)$/
const INTERCEPT_RE = /^\(\.{1,3}\)/

// segmentsToRoute('users/[id]') → { kind: 'static' | 'dynamic' | 'unroutable', route }.
// (group) and @slot segments are dropped; _private folders and intercepting (.) / (..) / (...)
// segments produce no route; a segment with [ makes the route dynamic.
function segmentsToRoute(dir) {
  const kept = []
  let dynamic = false
  for (const seg of (dir ?? '').split('/').filter(Boolean)) {
    if (INTERCEPT_RE.test(seg) || seg.startsWith('_')) return { kind: 'unroutable', route: null }
    if (GROUP_RE.test(seg) || seg.startsWith('@')) continue
    if (seg.includes('[')) dynamic = true
    kept.push(seg)
  }
  return { kind: dynamic ? 'dynamic' : 'static', route: `/${kept.join('/')}` }
}

const norm = (p) => String(p ?? '').replace(/\\/g, '/')

// pageFileToRoute('app/settings/page.tsx') → '/settings'. null for a non-page or unroutable file;
// a dynamic page returns its bracketed route (deriveRoutes lists it as open, never visits it).
export function pageFileToRoute(file) {
  const m = norm(file).match(PAGE_RE)
  if (!m) return null
  return segmentsToRoute(m[1]).route
}

const isUiFile = (p) => UI_EXT_RE.test(p) && !NOT_UI_RE.test(p)
const covers = (segment, routes) => segment === '/' ? routes.length > 0 : routes.some((r) => r === segment || r.startsWith(`${segment}/`))
const dedupe = (list) => [...new Set(list)]

// deriveRoutes({ configRoutes, changed: [{ status: 'A'|'M'|'D'|'R', path }] }) →
// { routes, open, notCovered }. Config routes come first; the list is deduplicated in order.
export function deriveRoutes({ configRoutes = [], changed = [] }) {
  const routes = [...configRoutes]
  const open = []
  const notCovered = []
  const deferred = []
  for (const c of changed) {
    const file = norm(c?.path)
    const status = String(c?.status ?? 'M').charAt(0)
    const page = file.match(PAGE_RE)
    if (page) {
      if (status === 'D') { notCovered.push(`deleted page ${file}`); continue }
      const { kind, route } = segmentsToRoute(page[1])
      if (kind === 'static') routes.push(route)
      else if (kind === 'dynamic') open.push(`dynamic route ${route} not visited (${file})`)
      else notCovered.push(file)
      continue
    }
    const special = file.match(SPECIAL_RE)
    if (special) deferred.push({ file, segment: segmentsToRoute(special[1]) })
    else if (isUiFile(file)) notCovered.push(file)
  }
  const visited = dedupe(routes)
  for (const { file, segment } of deferred) {
    if (segment.kind !== 'static' || !covers(segment.route, visited)) notCovered.push(file)
  }
  return { routes: visited, open: dedupe(open), notCovered: dedupe(notCovered) }
}

// parseNameStatus(git diff --name-status output) → [{ status, path }]; renames and copies take
// their new path.
export function parseNameStatus(text) {
  return String(text ?? '').split(/\r?\n/).filter(Boolean).map((line) => {
    const parts = line.split('\t')
    return { status: parts[0].charAt(0), path: parts[parts.length - 1] }
  }).filter((c) => c.path)
}

async function mergeBase(git, base) {
  for (const ref of [`origin/${base}`, base]) {
    const r = await git(['merge-base', ref, 'HEAD'])
    if (r.code === 0 && r.stdout.trim()) return r.stdout.trim()
  }
  return null
}

// routes CLI: `routes --base <ref> [--out <file>]`. Always exits 0; a git failure keeps the
// config routes and says why in `warnings`.
export async function cmdRoutes({ base, out }, cfg, io) {
  const warnings = []
  let changed = []
  const mb = base ? await mergeBase(io.git, base) : null
  if (!base) warnings.push('no --base given; using the config routes only')
  else if (!mb) warnings.push(`could not find the merge-base of ${base} and HEAD; using the config routes only`)
  else {
    const diff = await io.git(['-c', 'core.quotepath=off', 'diff', '--name-status', `${mb}...HEAD`])
    if (diff.code === 0) changed = parseNameStatus(diff.stdout)
    else warnings.push(`git diff ${mb}...HEAD failed; using the config routes only`)
  }
  const result = { ...deriveRoutes({ configRoutes: cfg.qa.routes, changed }), warnings }
  if (!out) return io.emit(result)
  if (!io.inside(out)) return io.emit({ ...result, warnings: [...warnings, `--out ${out} is outside --cwd; not written`] })
  const failed = io.writeJson(out, result)
  return io.emit(failed ? { ...result, warnings: [...warnings, `could not write ${out}: ${failed}`] } : result)
}
