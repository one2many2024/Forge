// forge-qa-config.mjs — Preview QA's pure helpers: the `qa` block of .a5c/forge.json, the
// branch / route slugs, the previewUrl template and the bypass-secret scrubber.
//
// Imported by forge-qa.mjs (the CLI, which re-exports the public surface) and
// forge-qa-resolve.mjs. Dependency-free, no I/O, nothing runs on import.

const MAX_DNS_LABEL = 63

// GitHub logins whose deployments and statuses resolve trusts by default (qa.deploymentCreators).
export const DEFAULT_DEPLOYMENT_CREATORS = Object.freeze(['vercel[bot]'])

export const VIEWPORT_NAMES = ['desktop', 'mobile']

// ── config (.a5c/forge.json → qa) ────────────────────────────────────────────
const DEFAULTS = Object.freeze({
  enabled: false,
  previewUrl: null,
  fromGithubDeployments: true,
  environment: 'Preview',
  waitSeconds: 600,
  runTimeoutSeconds: 300,
  routes: ['/'],
  viewports: [...VIEWPORT_NAMES],
  ignoreRequests: [],
  ignore: [],
  strictThirdParty: false,
  maxScreenshots: 12,
  shaProbe: null,
  deploymentCreators: DEFAULT_DEPLOYMENT_CREATORS,
})

const INT_RANGES = { waitSeconds: [0, 3600], runTimeoutSeconds: [30, 3600], maxScreenshots: [0, 100] }
const PREVIEW_URL_RE = /^(https:\/\/[^/{}\s]|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$))/
const REGEX_ENTRY_RE = /^\/(.+)\/([a-z]*)$/
const DOT_PATH_RE = /^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/
const META_NAME_RE = /^[A-Za-z0-9_.:-]+$/
const GITHUB_LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const show = (v) => JSON.stringify(v) ?? String(v)

function checkPreviewUrl(v) {
  if (typeof v !== 'string' || !PREVIEW_URL_RE.test(v)) return 'must start with https:// (or http://localhost / http://127.0.0.1)'
  const placeholders = v.match(/\{[^}]*\}/g) ?? []
  if (placeholders.some((p) => p !== '{branch}')) return 'only the {branch} placeholder is allowed'
  if (placeholders.length > 1) return 'at most one {branch}'
  try { new URL(v.replace('{branch}', 'x')) } catch { return 'is not a valid URL' }
  return null
}

function checkRoute(r) {
  return typeof r === 'string' && r.startsWith('/') && !/[?#]/.test(r) && !r.includes('..')
}

function checkIgnoreEntry(e) {
  if (typeof e !== 'string' || !e) return 'must be a non-empty string'
  const m = e.match(REGEX_ENTRY_RE)
  if (!m) return null
  try { new RegExp(m[1], m[2]) } catch (err) { return `is not a valid regex (${err.message})` }
  return null
}

function parseShaProbe(v) {
  if (!isObj(v)) return null
  if (v.path !== undefined && (typeof v.path !== 'string' || !v.path.startsWith('/'))) return null
  if (typeof v.meta === 'string' && META_NAME_RE.test(v.meta)) return { meta: v.meta, path: v.path ?? '/' }
  if (typeof v.path === 'string' && typeof v.field === 'string' && DOT_PATH_RE.test(v.field)) return { path: v.path, field: v.field }
  return null
}

function stringList(key, v, warnings, accept = (s) => (typeof s === 'string' && s ? null : 'must be a non-empty string')) {
  if (!Array.isArray(v)) { warnings.push(`qa.${key} must be an array; using the default`); return null }
  return v.filter((s) => {
    const problem = accept(s)
    if (problem) warnings.push(`qa.${key} entry ${show(s)} ${problem}; dropped`)
    return !problem
  })
}

// Reads one key of the qa block. Returns the normalised value, or undefined for "use the
// default" (after pushing a warning when the value was present but invalid).
function readKey(key, v, warnings) {
  const bad = (why) => { warnings.push(`qa.${key} ${why}; got ${show(v)}, using the default`); return undefined }
  switch (key) {
    case 'enabled':
      return typeof v === 'boolean' ? v : bad('must be the boolean true to enable QA')
    case 'fromGithubDeployments':
    case 'strictThirdParty':
      return typeof v === 'boolean' ? v : bad('must be a boolean')
    case 'environment':
      return typeof v === 'string' && v.trim() ? v : bad('must be a non-empty string')
    case 'waitSeconds':
    case 'runTimeoutSeconds':
    case 'maxScreenshots': {
      const [lo, hi] = INT_RANGES[key]
      return Number.isInteger(v) && v >= lo && v <= hi ? v : bad(`must be an integer from ${lo} to ${hi}`)
    }
    case 'previewUrl': {
      if (v === null) return null
      const problem = checkPreviewUrl(v)
      return problem ? bad(problem) : v
    }
    case 'shaProbe': {
      if (v === null) return null
      return parseShaProbe(v) ?? bad('must be { "path": "/…", "field": "a.b" } or { "meta": "<name>" }')
    }
    case 'routes':
      return stringList(key, v, warnings, (r) => (checkRoute(r) ? null : 'must start with / and contain no ?, # or ..')) ?? undefined
    case 'viewports': {
      const list = stringList(key, v, warnings, (n) => (VIEWPORT_NAMES.includes(n) ? null : `is not one of ${VIEWPORT_NAMES.join(', ')}`))
      return list && list.length ? [...new Set(list)] : undefined
    }
    case 'ignoreRequests':
      return stringList(key, v, warnings) ?? undefined
    case 'ignore':
      return stringList(key, v, warnings, checkIgnoreEntry) ?? undefined
    case 'deploymentCreators': {
      // [] disables the filter on purpose; a non-empty list that loses every entry must not.
      const list = stringList(key, v, warnings, (s) => (typeof s === 'string' && GITHUB_LOGIN_RE.test(s) ? null : 'is not a GitHub login'))
      if (!list) return undefined
      if (!list.length && v.length) { warnings.push('qa.deploymentCreators has no valid login; using the default'); return undefined }
      return list
    }
    default:
      warnings.push(`unknown qa key "${key}"`)
      return undefined
  }
}

// readQaConfig(forgeJson) → { enabled, qa, warnings }. QA is on ONLY when qa.enabled === true.
// A missing qa block (or forge.json) is silent; an invalid value warns and takes the default.
export function readQaConfig(forgeJson) {
  const warnings = []
  const qa = { ...DEFAULTS, routes: [...DEFAULTS.routes], viewports: [...DEFAULTS.viewports], deploymentCreators: [...DEFAULTS.deploymentCreators] }
  const raw = isObj(forgeJson) ? forgeJson.qa : undefined
  if (raw === undefined || raw === null) return { enabled: false, qa, warnings }
  if (!isObj(raw)) return { enabled: false, qa, warnings: ['qa must be an object; QA is disabled'] }
  for (const [key, v] of Object.entries(raw)) {
    const value = readKey(key, v, warnings)
    if (value !== undefined) qa[key] = value
  }
  qa.enabled = qa.enabled === true
  return { enabled: qa.enabled, qa, warnings }
}

// ── slugs and the previewUrl template ────────────────────────────────────────
// Vercel's branch slug as far as it is observable; its exact algorithm is undocumented.
export function vercelBranchSlug(branch) {
  return String(branch ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
}

// docs/pr/<prSlug>/qa/ — keeps dots, unlike the Vercel slug.
export function prSlug(branch) {
  return String(branch ?? '').toLowerCase().replace(/\//g, '-').replace(/[^a-z0-9._-]/g, '-').replace(/-+/g, '-')
}

export function routeSlug(route) {
  const s = String(route ?? '').replace(/^\/+|\/+$/g, '').toLowerCase().replace(/\//g, '-').replace(/[^a-z0-9._-]/g, '-')
  return s || 'root'
}

// expandTemplate(template, branch) → { url } | { error }. Vercel truncates an alias label over
// 63 chars and appends a hash Forge cannot reproduce, so such a host is an error, not a guess.
export function expandTemplate(template, branch) {
  let url = String(template ?? '')
  if (url.includes('{branch}')) {
    const slug = vercelBranchSlug(branch)
    if (!slug) return { error: 'branch has no usable slug for the previewUrl template' }
    url = url.replace('{branch}', slug)
  }
  let host
  try { host = new URL(url).hostname } catch { return { error: 'previewUrl is not a valid URL after substitution' } }
  if (host.split('.')[0].length > MAX_DNS_LABEL) {
    return { error: `branch alias label exceeds ${MAX_DNS_LABEL} chars; Vercel truncates it — rely on fromGithubDeployments` }
  }
  return { url }
}


// ── scrubber ─────────────────────────────────────────────────────────────────
// makeScrubber(secret) → (s) => s with every form of the (trimmed) secret replaced by
// [redacted], in one pass, longest form first: raw, encodeURIComponent, encodeURI and
// URLSearchParams (space as +), each also with lowercase percent-hex. A blank secret → identity.
// Any non-empty length is scrubbed; short secrets may over-redact, which is accepted.
const lowerHex = (s) => s.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())
export function makeScrubber(rawSecret) {
  const secret = typeof rawSecret === 'string' ? rawSecret.trim() : ''
  if (!secret) return (s) => s
  const encoded = [encodeURIComponent(secret), encodeURI(secret), new URLSearchParams({ s: secret }).toString().slice(2)]
  const forms = [...new Set([secret, ...encoded, ...encoded.map(lowerHex)])].sort((a, b) => b.length - a.length)
  const re = new RegExp(forms.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'g')
  return (s) => (typeof s === 'string' ? s.replace(re, '[redacted]') : s)
}

// scrubDeep(value, scrub) → a new value with every string scrubbed, object keys included.
export function scrubDeep(value, scrub) {
  if (typeof value === 'string') return scrub(value)
  if (Array.isArray(value)) return value.map((v) => scrubDeep(v, scrub))
  if (isObj(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [scrub(k), scrubDeep(v, scrub)]))
  return value
}
