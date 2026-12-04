#!/usr/bin/env node
// forge-qa.mjs — Preview QA: config, preview resolution, slugs and the secret scrubber.
//
// Preview QA checks the PR's deployed preview in a real browser, after the branch is pushed.
// This file holds the deterministic parts the arc's agents only forward: it reads the `qa`
// block of .a5c/forge.json, and resolves WHICH preview to test, bound to the PR head SHA.
//
// Usage:
//   node scripts/forge-qa.mjs config  [--cwd <dir>]
//   node scripts/forge-qa.mjs resolve [--cwd <dir>] [--sha <40hex>] [--branch <b>]
//
// Both print ONE JSON line on stdout. config and resolve always exit 0; an unknown subcommand
// exits 2. They report, they never block.
//   config  → { enabled, qa: <normalised config>, warnings: [str] }
//   resolve → { url, sha, source: "deployment" | "template+probe", origin, deploymentId? }
//             or { skipped: true, sha, reason, detail? }. Every skip of an ENABLED config, the
//             unexpected-error path included, writes .a5c/forge/qa.result.json (status
//             "skipped") so evidence never reads a stale "ran" result as a pass. If that write
//             fails the stale file is removed and the reason says "result file not written".
//
// SHA binding: a successful GitHub deployment for the head SHA wins, and QA runs on that
// deployment's own environment_url (https, or http only for localhost / 127.0.0.1), and only
// deployments and statuses created by qa.deploymentCreators (default ["vercel[bot]"]) count:
// any app with deployments:write could otherwise post a status pointing the bypass secret at
// its own host. GitHub showing no ready deployment for the head SHA before the deadline falls
// through to the template. The previewUrl template (a branch alias) is used only when
// GitHub cannot confirm a deployment AND qa.shaProbe reports the head SHA. Neither → skipped
// "cannot confirm preview is built from <sha7>". Never a pass.
//
// VERCEL_AUTOMATION_BYPASS_SECRET is read from the environment only, inside main. No flag reads
// it. The probe sends it only to the template's own origin, with redirects not followed, and
// every string this script prints or writes goes through the scrubber first.
//
// Dependency-free. Importing this file never runs main (isEntryPoint), so tests import the
// pure functions and pass fake gh/fetch/clock/sleep.

import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const POLL_INTERVAL_MS = 15000
const PROBE_TIMEOUT_MS = 10000
const MAX_DNS_LABEL = 63
const SHA_RE = /^[0-9a-f]{40}$/i
const RESULT_FILE = path.join('.a5c', 'forge', 'qa.result.json')
const PROTECTED_REASON = 'preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET'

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
  deploymentCreators: ['vercel[bot]'],
})

const INT_RANGES = { waitSeconds: [0, 3600], runTimeoutSeconds: [30, 3600], maxScreenshots: [0, 100] }
const PREVIEW_URL_RE = /^(https:\/\/[^/{}\s]|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$))/
const REGEX_ENTRY_RE = /^\/(.+)\/([a-z]*)$/
const DOT_PATH_RE = /^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/
const META_NAME_RE = /^[A-Za-z0-9_.:-]+$/
const GITHUB_LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})(?:\[bot\])?$/

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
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

// ── GitHub deployments ───────────────────────────────────────────────────────
// Vercel names environments "Preview – <project>" (EN DASH), so a " – " / " - " suffix matches.
export function environmentMatches(name, wanted) {
  if (typeof name !== 'string' || typeof wanted !== 'string') return false
  return name === wanted || name.startsWith(`${wanted} – `) || name.startsWith(`${wanted} - `)
}

// usableWebUrl(v) → v when it is an https URL (or http on localhost / 127.0.0.1) with no
// credentials, else null. Never throws. Same rule as previewUrl: this URL's origin is where
// the bypass secret is sent.
export function usableWebUrl(v) {
  if (typeof v !== 'string' || !v) return null
  let u
  try { u = new URL(v) } catch { return null }
  if (u.username || u.password) return null
  if (u.protocol === 'https:' && u.hostname) return v
  if (u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return v
  return null
}

const timeOf = (x) => { const t = Date.parse(x?.created_at); return Number.isNaN(t) ? -Infinity : t }
const newestFirst = (a, b) => timeOf(b) - timeOf(a) || Number(b?.id ?? 0) - Number(a?.id ?? 0)

// An empty creators list disables the filter; otherwise the creator's login must be listed.
// GitHub logins are case-insensitive.
function createdByAllowed(x, creators) {
  if (!Array.isArray(creators) || !creators.length) return true
  const login = x?.creator?.login
  return typeof login === 'string' && creators.some((c) => c.toLowerCase() === login.toLowerCase())
}

// A deployment in the wanted environment, made by an allowed creator, for any SHA.
const isCandidate = (d, { environment, creators }) =>
  isObj(d) && typeof d.sha === 'string' && environmentMatches(d.environment, environment) && createdByAllowed(d, creators)
// …and for exactly the head SHA.
const isForSha = (d, ctx) => isCandidate(d, ctx) && d.sha === ctx.sha

const DEFAULT_CREATORS = DEFAULTS.deploymentCreators

// pickDeployment → { state: 'ready', url, deploymentId } | { state: 'failed', failedState } |
// { state: 'pending' | 'none' }. Only the newest allowed status of the newest allowed deployment
// for EXACTLY the head SHA counts; target_url / log_url are never used, only an environment_url
// that passes usableWebUrl.
export function pickDeployment(deployments, statusesById, { sha, environment, creators = DEFAULT_CREATORS }) {
  const ctx = { sha, environment, creators }
  const mine = (Array.isArray(deployments) ? deployments : []).filter((d) => isForSha(d, ctx)).sort(newestFirst)
  if (!mine.length) return { state: 'none' }
  const d = mine[0]
  const statuses = [...(statusesById?.[String(d.id)] ?? [])].filter((s) => isObj(s) && createdByAllowed(s, creators)).sort(newestFirst)
  const top = statuses[0]
  if (!top) return { state: 'pending' }
  if (top.state === 'success') {
    const url = usableWebUrl(top.environment_url)
    return url ? { state: 'ready', url, deploymentId: d.id } : { state: 'none' }
  }
  if (top.state === 'error' || top.state === 'failure') return { state: 'failed', failedState: top.state }
  if (top.state === 'inactive') return { state: 'none' }
  return { state: 'pending' }
}

const MAX_WHY = 200
const firstLine = (s) => (String(s ?? '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? '').slice(0, MAX_WHY)

// ghJson → { ok: true, data: [] } | { ok: false, why }. `why` carries the exit code and the first
// stderr line, scrubbed, so a skip can say WHY GitHub was not usable.
async function ghJson(gh, endpoint, scrub) {
  let r
  try { r = await gh(['api', endpoint]) } catch (e) { return { ok: false, why: scrub(`gh could not run: ${firstLine(e?.message ?? e)}`) } }
  if (!r || r.code !== 0) {
    const line = firstLine(r?.stderr)
    return { ok: false, why: scrub(`exit ${r?.code ?? 'unknown'}${line ? `: ${line}` : ''}`) }
  }
  let data
  try { data = JSON.parse(r.stdout) } catch { return { ok: false, why: 'gh api returned no JSON' } }
  return Array.isArray(data) ? { ok: true, data } : { ok: false, why: 'gh api returned no JSON array' }
}

// One poll of GitHub → { ok: false, why } | { ok: true, pick, statusesWhy? }.
async function pollGithubOnce(gh, ctx, scrub) {
  const list = await ghJson(gh, `repos/{owner}/{repo}/deployments?sha=${ctx.sha}&per_page=100`, scrub)
  if (!list.ok) return { ok: false, why: list.why }
  const statusesById = {}
  let statusesWhy
  for (const d of list.data) {
    if (!isForSha(d, ctx)) continue
    const st = await ghJson(gh, `repos/{owner}/{repo}/deployments/${d.id}/statuses?per_page=100`, scrub)
    if (!st.ok) statusesWhy = st.why
    statusesById[String(d.id)] = st.ok ? st.data : []
  }
  return { ok: true, pick: pickDeployment(list.data, statusesById, ctx), statusesWhy }
}

// Polls until `attempt()` returns a value, or the deadline (ms). One attempt is always made, and
// the loop never sleeps past the deadline. Returns { value } or { timedOut: true }.
async function pollUntil(deadline, { now, sleep }, attempt) {
  for (let n = 0; ; n++) {
    const value = await attempt(n)
    if (value !== undefined) return { value }
    if (now() + POLL_INTERVAL_MS > deadline) return { timedOut: true }
    await sleep(POLL_INTERVAL_MS)
  }
}

async function staleReason(gh, ctx, waitSeconds, scrub) {
  const sha7 = ctx.sha.slice(0, 7)
  const all = await ghJson(gh, 'repos/{owner}/{repo}/deployments?per_page=100', scrub)
  const others = all.ok ? all.data.filter((d) => isCandidate(d, ctx) && d.sha !== ctx.sha).sort(newestFirst) : []
  const mine = all.ok && all.data.some((d) => isForSha(d, ctx))
  if (others.length && !mine) return `only stale deployments (for ${others[0].sha.slice(0, 7)}), none for ${sha7}`
  return `URL never ready within ${waitSeconds}s`
}

// → { done: result } when GitHub decided (ready or failed), or { fallThrough: { detail, timeout? } }
// when it could not: unreachable on the first poll, or no ready head-SHA deployment by the
// deadline (Q2: the template + shaProbe path is tried next; `timeout` is the skip to report
// when no template is configured).
async function resolveFromGithub({ cfg, sha }, deps, { deadline, scrub }) {
  const ctx = { sha, environment: cfg.environment, creators: cfg.deploymentCreators }
  const seen = { ghWhy: null, statusesWhy: null }
  const polled = await pollUntil(deadline, deps, async (n) => {
    const r = await pollGithubOnce(deps.gh, ctx, scrub)
    if (!r.ok) {
      if (n === 0) return { unreachable: r.why }
      seen.ghWhy = r.why // a transient failure mid-poll: remember it, keep polling
      return undefined
    }
    if (r.statusesWhy) seen.statusesWhy = r.statusesWhy
    return r.pick.state === 'ready' || r.pick.state === 'failed' ? { pick: r.pick } : undefined
  })
  if (polled.value?.unreachable) return { fallThrough: { detail: [`GitHub not queryable: ${polled.value.unreachable}`] } }
  if (polled.timedOut) {
    const detail = []
    if (seen.statusesWhy) detail.push(`deployment statuses unreadable: ${seen.statusesWhy}`)
    if (seen.ghWhy) detail.push(`GitHub not queryable: ${seen.ghWhy}`)
    const headline = await staleReason(deps.gh, ctx, cfg.waitSeconds, scrub)
    return { fallThrough: { detail: [`GitHub: ${headline}`, ...detail], timeout: skip(sha, headline, detail) } }
  }
  const { pick } = polled.value
  if (pick.state === 'failed') return { done: skip(sha, `preview deployment for ${sha.slice(0, 7)} failed (${pick.failedState})`) }
  return { done: { url: pick.url, sha, source: 'deployment', origin: new URL(pick.url).origin, deploymentId: pick.deploymentId } }
}

// ── shaProbe ─────────────────────────────────────────────────────────────────
function readDotPath(obj, dotPath) {
  return dotPath.split('.').reduce((v, k) => (isObj(v) ? v[k] : undefined), obj)
}

function readMeta(html, name) {
  for (const tag of String(html).match(/<meta\b[^>]*>/gi) ?? []) {
    const attrs = {}
    for (const m of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4]
    }
    if (attrs.name === name) return attrs.content ?? null
  }
  return null
}

function redirectOrigin(res, base) {
  const loc = res.headers?.get?.('location')
  if (!loc) return null
  try { return new URL(loc, base).origin } catch { return 'an unparseable location' }
}

// probeSha({ url, probe, secret }, { fetch }) → { sha | null, status, error?, redirectTo? }. The
// request goes to the template's origin + probe.path only, redirects are NOT followed (a redirect
// could carry the bypass header to another origin), and the header is sent only when a secret
// is set. redirectTo is the origin a 3xx points at.
export async function probeSha({ url, probe, secret }, { fetch }) {
  let target
  try { target = new URL(url).origin + (probe.path ?? '/') } catch { return { sha: null, status: 0, error: 'invalid probe URL' } }
  const headers = secret ? { 'x-vercel-protection-bypass': secret } : {}
  let res
  try {
    res = await fetch(target, { headers, redirect: 'manual', signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
  } catch (e) {
    return { sha: null, status: 0, error: `probe request failed: ${firstLine(e?.message ?? e)}` }
  }
  if (res.status >= 300 && res.status < 400) return { sha: null, status: res.status, redirectTo: redirectOrigin(res, target) }
  if (!res.ok) return { sha: null, status: res.status }
  try {
    const value = probe.meta ? readMeta(await res.text(), probe.meta) : readDotPath(await res.json(), probe.field)
    return { sha: typeof value === 'string' ? value.trim() : null, status: res.status }
  } catch (e) {
    return { sha: null, status: res.status, error: `probe body unreadable: ${firstLine(e?.message ?? e)}` }
  }
}

const shaMatches = (answer, head) => typeof answer === 'string' && SHA_RE.test(answer) && answer.toLowerCase() === head

function describeProbe(p) {
  if (!p) return null
  if (p.error) return `probe last saw ${p.error}`
  if (p.sha) return `probe last saw ${p.sha.slice(0, 7)}`
  if (p.status && (p.status < 200 || p.status >= 300)) return `probe last saw HTTP ${p.status}`
  return `probe last saw HTTP ${p.status} without a SHA`
}

// One probe answer → a final result, or undefined to keep polling.
function judgeProbe(p, { sha, secret, origin, url }) {
  if (p.status === 401 || p.status === 403) return secret ? skip(sha, `preview rejected the bypass secret (${p.status})`) : skip(sha, PROTECTED_REASON)
  if (p.redirectTo && p.redirectTo !== origin) {
    const hint = secret ? 'the bypass secret was not accepted' : 'set VERCEL_AUTOMATION_BYPASS_SECRET'
    return skip(sha, `preview is protected (probe redirected to ${p.redirectTo}); ${hint}`)
  }
  return shaMatches(p.sha, sha) ? { url, sha, source: 'template+probe', origin } : undefined
}

async function resolveFromTemplate({ cfg, sha, branch, secret }, deps, { deadline, ghAttempted, gh }) {
  const ghDetail = gh?.detail ?? []
  const unconfirmed = (extra = []) => skip(sha, `cannot confirm preview is built from ${sha.slice(0, 7)}`, [...ghDetail, ...extra])
  if (!cfg.previewUrl || !cfg.shaProbe) {
    if (gh?.timeout) return gh.timeout
    return cfg.previewUrl || ghAttempted ? unconfirmed() : skip(sha, 'enabled but no preview URL source')
  }
  const expanded = expandTemplate(cfg.previewUrl, branch)
  if (expanded.error) return skip(sha, expanded.error, ghDetail)
  const judge = { sha, secret, origin: new URL(expanded.url).origin, url: expanded.url }
  let last = null
  const polled = await pollUntil(deadline, deps, async () => {
    last = await probeSha({ url: expanded.url, probe: cfg.shaProbe, secret }, deps)
    return judgeProbe(last, judge)
  })
  return polled.timedOut ? unconfirmed([describeProbe(last)].filter(Boolean)) : polled.value
}

// skip(sha, reason, detail[]) → { skipped, sha, reason, detail? }. `reason` is the headline;
// `detail` (joined with "; ") says what GitHub and the probe last saw. The CLI folds it into the
// reason it prints and writes.
const skip = (sha, reason, detail = []) => (detail.length ? { skipped: true, sha, reason, detail: detail.join('; ') } : { skipped: true, sha, reason })

// resolvePreview({ cfg, sha, branch, secret }, { gh, now, sleep, fetch }) → the resolve result.
// gh(args[]) → Promise<{ code, stdout, stderr }>; now() → ms; sleep(ms) → Promise; fetch is WHATWG.
// GitHub and the probe share one deadline of cfg.waitSeconds.
export async function resolvePreview({ cfg, sha, branch, secret }, deps) {
  if (!cfg || cfg.enabled !== true) return skip(sha ?? null, 'not configured')
  if (typeof sha !== 'string' || !SHA_RE.test(sha)) return skip(sha ?? null, 'head SHA unknown (need a full 40-hex --sha)')
  const head = sha.toLowerCase()
  const opts = { deadline: deps.now() + cfg.waitSeconds * 1000, scrub: makeScrubber(secret), ghAttempted: cfg.fromGithubDeployments }
  const gh = cfg.fromGithubDeployments ? await resolveFromGithub({ cfg, sha: head }, deps, opts) : null
  if (gh?.done) return gh.done
  return resolveFromTemplate({ cfg, sha: head, branch, secret }, deps, { ...opts, gh: gh?.fallThrough })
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

// ── CLI ──────────────────────────────────────────────────────────────────────
function parseFlags(args) {
  const flags = {}
  for (let i = 0; i < args.length; i++) {
    const m = args[i].match(/^--([a-z-]+)$/)
    if (m && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) flags[m[1]] = args[++i]
    else if (m) flags[m[1]] = true
  }
  return flags
}

function readForgeJson(cwd) {
  try { return JSON.parse(readFileSync(path.join(cwd, '.a5c', 'forge.json'), 'utf8')) } catch { return undefined }
}

function realGit(cwd) {
  return (args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false })
    return { code: r.status ?? 1, stdout: r.stdout ?? '' }
  }
}

function realGh(cwd) {
  return (args) => new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let child
    try { child = spawn('gh', args, { cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) {
      resolve({ code: 127, stdout: '', stderr: String(e?.message ?? e) })
      return
    }
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('error', (e) => resolve({ code: 127, stdout, stderr: String(e?.message ?? e) }))
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
  })
}

function skippedResult({ branch, sha, reason, qa }) {
  return {
    schema: 1, status: 'skipped', reason, configured: true,
    branch: branch ?? null, testedSha: null, sha: sha ?? null, url: null, origin: null, source: null,
    generatedAt: new Date().toISOString(), strictThirdParty: qa.strictThirdParty,
    viewports: qa.viewports, routes: [], open: [], notCovered: [], screenshotsDir: null,
    rows: [], refutations: [],
    counts: { rows: 0, findings: 0, failing: 0, refuted: 0, thirdParty: 0, ignored: 0 },
  }
}

// A flag given without a value parses as `true`; treat anything but a non-empty string as absent.
const strFlag = (v) => (typeof v === 'string' && v ? v : null)
const gitLine = (git, args) => { const r = git(args); return r.code === 0 ? r.stdout.trim() || null : null }

// Emits a skip. When QA is enabled it ALWAYS writes the skipped qa.result.json first, with the
// detail folded into the reason; a failed write is named in the emitted reason.
function emitSkip(io, cfg, { branch, result }) {
  let reason = result.detail ? `${result.reason} (${result.detail})` : result.reason
  if (cfg.enabled) {
    const failed = io.writeJson(RESULT_FILE, skippedResult({ branch, sha: result.sha, reason, qa: cfg.qa }))
    if (failed) reason += `; result file not written: ${failed}`
  }
  return io.emit({ ...result, reason })
}

async function cmdResolve(flags, cfg, io) {
  const head = strFlag(flags.sha) ?? gitLine(io.git, ['rev-parse', 'HEAD'])
  if (!cfg.enabled) return emitSkip(io, cfg, { branch: null, result: skip(head, 'not configured') })
  const branch = strFlag(flags.branch) ?? gitLine(io.git, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const result = await resolvePreview({ cfg: cfg.qa, sha: head, branch, secret: io.secret }, io)
  return result.skipped ? emitSkip(io, cfg, { branch, result }) : io.emit(result)
}

const USAGE = 'usage: node scripts/forge-qa.mjs <config|resolve> [--cwd <dir>] [--sha <40hex>] [--branch <b>]'

// writeJson → null on success, else the error code. On failure the stale file is removed, so a
// previous "ran" result can never stand in for this run.
function makeJsonWriter(cwd, scrub, fs, err) {
  return (rel, obj) => {
    const file = path.join(cwd, rel)
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, `${JSON.stringify(scrubDeep(obj, scrub), null, 2)}
`)
      return null
    } catch (e) {
      err(scrub(`forge-qa: could not write ${rel}: ${e?.message ?? e}
`))
      try { fs.rmSync(file, { force: true }) } catch (re) { err(scrub(`forge-qa: could not remove stale ${rel}: ${re?.message ?? re}
`)) }
      return typeof e?.code === 'string' && e.code ? e.code : 'EUNKNOWN'
    }
  }
}

// main(argv, deps) → exit code. deps defaults to the real git/gh/fetch/fs/clock; tests pass fakes.
export async function main(argv, deps = {}) {
  const [cmd, ...rest] = argv
  const flags = parseFlags(rest)
  const cwd = path.resolve(strFlag(flags.cwd) ?? process.cwd())
  const env = deps.env ?? process.env
  const secret = String(env.VERCEL_AUTOMATION_BYPASS_SECRET ?? '').trim() // trimmed once: sent and scrubbed as-is
  const scrub = makeScrubber(secret)
  const out = deps.stdout ?? ((s) => process.stdout.write(s))
  const err = deps.stderr ?? ((s) => process.stderr.write(s))
  const io = {
    secret,
    gh: deps.gh ?? realGh(cwd),
    git: deps.git ?? realGit(cwd),
    fetch: deps.fetch ?? globalThis.fetch,
    now: deps.now ?? Date.now,
    sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    emit: (obj) => { out(`${JSON.stringify(scrubDeep(obj, scrub))}
`); return 0 },
    writeJson: makeJsonWriter(cwd, scrub, { mkdirSync, writeFileSync, rmSync, ...deps.fs }, err),
  }
  const cfg = readQaConfig(readForgeJson(cwd))
  try {
    if (cmd === 'config') return io.emit(cfg)
    if (cmd === 'resolve') return await cmdResolve(flags, cfg, io)
  } catch (e) {
    // config/resolve report and never block: an unexpected error is a skip with its reason,
    // and (when enabled) it overwrites any stale qa.result.json like every other skip.
    err(scrub(`forge-qa: ${cmd} failed: ${e?.stack ?? e}
`))
    return emitSkip(io, cfg, { branch: strFlag(flags.branch), result: skip(strFlag(flags.sha), `forge-qa ${cmd} failed: ${e?.message ?? e}`) })
  }
  err(`${USAGE}
`)
  return 2
}

function isEntryPoint() {
  if (!process.argv[1]) return false
  const self = pathToFileURL(path.resolve(process.argv[1])).href
  return process.platform === 'win32' ? self.toLowerCase() === import.meta.url.toLowerCase() : self === import.meta.url
}

if (isEntryPoint()) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code },
    (e) => {
      process.stderr.write(makeScrubber(process.env.VERCEL_AUTOMATION_BYPASS_SECRET)(`forge-qa: error: ${e?.message ?? e}\n`))
      process.exitCode = 0
    },
  )
}
