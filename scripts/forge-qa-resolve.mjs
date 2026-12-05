// forge-qa-resolve.mjs — Preview QA's resolve step: which preview to test, bound to the PR
// head SHA. GitHub deployments first (only an allowed creator's, only a usable web URL), then
// the previewUrl template confirmed by qa.shaProbe, on one shared deadline; otherwise a skip
// whose detail says what GitHub and the probe last saw.
//
// Imported by forge-qa.mjs (the CLI, which re-exports the public surface). Dependency-free:
// gh, fetch, now and sleep are injected, so tests pass fakes. Nothing runs on import.

import { DEFAULT_DEPLOYMENT_CREATORS, expandTemplate, isObj, makeScrubber } from './forge-qa-config.mjs'

const POLL_INTERVAL_MS = 15000
const PROBE_TIMEOUT_MS = 10000
const SHA_RE = /^[0-9a-f]{40}$/i
const PROTECTED_REASON = 'preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET'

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

// pickDeployment → { state: 'ready', url, deploymentId } | { state: 'failed', failedState } |
// { state: 'pending' | 'none' }. Only the newest allowed status of the newest allowed deployment
// for EXACTLY the head SHA counts; target_url / log_url are never used, only an environment_url
// that passes usableWebUrl.
export function pickDeployment(deployments, statusesById, { sha, environment, creators = DEFAULT_DEPLOYMENT_CREATORS }) {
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
export const skip = (sha, reason, detail = []) => (detail.length ? { skipped: true, sha, reason, detail: detail.join('; ') } : { skipped: true, sha, reason })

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
