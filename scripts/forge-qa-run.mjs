// forge-qa-run.mjs — Preview QA's browser run: visits every route × viewport of the resolved
// preview with Playwright and records console errors, page errors, failed requests, horizontal
// overflow and (on dir="rtl" pages) direction contradictions, with one full-page screenshot.
//
// Playwright comes from the TARGET repo (createRequire at its root), library API only: its
// playwright.config and test runner are never loaded, and nothing is spawned (X1, R13). Forge
// itself has no dependency on it.
//
// The bypass secret is origin-scoped (Q1, R9): it is added only inside a context.route handler,
// only to requests whose origin (scheme + host + port) equals the preview origin, through
// route.fetch with maxRedirects 0, so a redirect off the preview goes back to the browser and
// its next hop is judged on its own origin. Header overrides on route.continue would follow
// redirects, so a preview request is never continued with overrides. No context-wide header
// option is used. Tracing, video and HAR stay off because they can capture request headers.
//
// Imported by forge-qa.mjs (the CLI, which dispatches `run` here and re-exports the public
// surface). Dependency-free: the Playwright module, clock and logging are injected.

import { createRequire } from 'node:module'
import path from 'node:path'
import { makeScrubber, prSlug, routeSlug } from './forge-qa-config.mjs'
import { collectRow } from './forge-qa-collect.mjs'
import { RESOLVE_FILE, RESULT_FILE, carryRefutations, countFindings, findingSignature, isFindingFailing, skippedResult } from './forge-qa-findings.mjs'
import { usableWebUrl } from './forge-qa-resolve.mjs'

const BYPASS_HEADER = 'x-vercel-protection-bypass'
const PLAYWRIGHT_NAMES = ['@playwright/test', 'playwright']
const NAV_TIMEOUT_MS = 30000
const IDLE_TIMEOUT_MS = 5000
const PROTECTED_REASON = 'preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET'
const BROWSERS_MISSING_RE = /Executable doesn't exist|playwright install/i
const LAUNCH_TIMEOUT_MS = 60000
// Screenshots are taken at CSS scale (mobile DSF 2 would double every side) and clipped to the
// first MAX_SHOT_PX CSS px each way: a 12000px page would otherwise pass Chromium's capture
// limit and commit a multi-MB PNG. A clipped row says so in `screenshotNote`.
const MAX_SHOT_PX = 8000
const OFF_ORIGIN_REASON = 'preview redirected off-origin (likely protection/SSO)'

export const VIEWPORTS = Object.freeze({
  desktop: Object.freeze({ width: 1280, height: 800 }),
  mobile: Object.freeze({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }),
})

// ── origin-scoped bypass ─────────────────────────────────────────────────────
// Exact origin compare: URL.origin normalises scheme, host case and default ports; there is no
// substring or suffix matching, so x.vercel.app.evil.com, another scheme or port never match.
export function sameOrigin(url, previewOrigin) {
  try {
    const o = new URL(url).origin
    return o !== 'null' && o === new URL(previewOrigin).origin
  } catch { return false }
}

// makeBypassHandler({ previewOrigin, secret, log }) → the context.route handler. Any request
// that is not to the preview origin (or any request at all without a secret) is continued with
// NO overrides. A preview request is fetched with the header and maxRedirects 0 and fulfilled
// with that response, a 3xx included, so the header reaches exactly one hop.
export function makeBypassHandler({ previewOrigin, secret, log = () => {} }) {
  const scrub = makeScrubber(secret)
  return async (route) => {
    const req = route.request()
    if (!secret || !sameOrigin(req.url(), previewOrigin)) return route.continue()
    let resp
    try {
      resp = await route.fetch({ headers: { ...req.headers(), [BYPASS_HEADER]: secret }, maxRedirects: 0 })
    } catch (e) {
      // The request failed upstream: abort it so the page sees a network failure (recorded as
      // request-failed) instead of hanging. The error text could carry headers: scrubbed.
      log(scrub(`forge-qa: preview request failed upstream (${req.url()}): ${String(e?.message ?? e).split('\n')[0]}`))
      return route.abort('failed')
    }
    return route.fulfill({ response: resp })
  }
}

// contextOptions(name) → newContext options. Service workers are blocked because they would
// bypass context.route. No video, HAR or context-wide headers; tracing is never started.
export function contextOptions(name) {
  const { width, height, ...extras } = VIEWPORTS[name] ?? VIEWPORTS.desktop
  return { viewport: { width, height }, ...extras, serviceWorkers: 'block' }
}

// ── the run ──────────────────────────────────────────────────────────────────
class RunSkip extends Error {}

const defaultResolveModule = (name, fromDir) => createRequire(path.join(fromDir, 'package.json'))(name)

// loadPlaywright → the first of @playwright/test / playwright that resolves from the target
// repo and exposes chromium.launch, or null. Only these two names are ever requested.
function loadPlaywright(cwd, resolveModule) {
  for (const name of PLAYWRIGHT_NAMES) {
    try {
      const mod = resolveModule(name, cwd)
      const pw = mod?.chromium ? mod : mod?.default
      if (typeof pw?.chromium?.launch === 'function') return pw
    } catch { /* not installed under this name: try the next one */ }
  }
  return null
}

function launchSkipReason(e) {
  const msg = String(e?.message ?? e)
  return BROWSERS_MISSING_RE.test(msg)
    ? 'Playwright browsers not installed; run npx playwright install chromium'
    : `browser launch failed: ${msg.split('\n')[0]}`
}

// uniqueSlugs(routes) → Map route → slug. A slug already taken by an earlier route gets -2,
// -3, … in route order, so screenshots and finding ids never collide (/a-b vs /a/b); a
// non-colliding route keeps the documented <routeSlug> shape.
function uniqueSlugs(routes) {
  const used = new Set()
  return new Map(routes.map((route) => {
    const base = routeSlug(route)
    let slug = base
    for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`
    used.add(slug)
    return [route, slug]
  }))
}

function firstRowSkip(row, input) {
  if (row.httpStatus === 401 || row.httpStatus === 403) {
    return input.secret ? `preview rejected the bypass secret (${row.httpStatus})` : PROTECTED_REASON
  }
  return row.offOrigin ? OFF_ORIGIN_REASON : null
}

// G4 as applied: a row with a FAILING finding (isFindingFailing with strictThirdParty) always
// gets a screenshot; every other row, a third-party-only LOW row included, counts as clean
// against maxScreenshots.
async function takeScreenshot(ctx, page, { row, rel, label }) {
  const { input, shots } = ctx
  const failing = row.findings.some((f) => isFindingFailing(f, input.qa.strictThirdParty))
  if (!failing && shots.clean >= input.qa.maxScreenshots) return { screenshot: null }
  try {
    await page.screenshot({
      path: path.join(input.cwd, rel), fullPage: true, scale: 'css', clip: { x: 0, y: 0, width: MAX_SHOT_PX, height: MAX_SHOT_PX },
    })
    if (!failing) shots.clean++
    const clipped = row.pageHeight !== null && row.pageHeight > MAX_SHOT_PX
    return clipped ? { screenshot: rel, screenshotNote: `clipped to the first ${MAX_SHOT_PX} CSS px (page is ${row.pageHeight}px tall)` } : { screenshot: rel }
  } catch (e) {
    ctx.log(`forge-qa: screenshot of ${label} failed: ${e?.message ?? e}`)
    return { screenshot: null }
  }
}

async function visitRoute(ctx, context, { route, viewport, first }) {
  const { input, deps } = ctx
  const page = await context.newPage()
  try {
    const remaining = Math.max(1000, Math.min(NAV_TIMEOUT_MS, ctx.deadline - deps.now()))
    page.setDefaultTimeout?.(remaining)
    page.setDefaultNavigationTimeout?.(remaining)
    const row = await collectRow(page, {
      url: new URL(route, input.origin).href, previewOrigin: input.origin, qa: input.qa, scrub: deps.scrub,
      log: ctx.log, idleTimeoutMs: IDLE_TIMEOUT_MS,
    })
    const skip = first ? firstRowSkip(row, input) : null
    if (skip) throw new RunSkip(skip)
    if (deps.now() > ctx.deadline) throw new RunSkip(`run timed out after ${input.qa.runTimeoutSeconds}s`)
    const slug = ctx.slugs.get(route)
    const shot = await takeScreenshot(ctx, page, { row, rel: `${ctx.shotsDir}/${slug}-${viewport}.png`, label: `${route} × ${viewport}` })
    const findings = row.findings.map((f, i) => ({
      id: `${slug}-${viewport}-${i + 1}`, ...f, signature: findingSignature({ ...f, route, viewport }), screenshot: shot.screenshot,
    }))
    return { route, viewport, httpStatus: row.httpStatus, ...shot, findings, ignored: row.ignored }
  } finally {
    await page.close().catch((e) => ctx.log(`forge-qa: page close failed: ${e?.message ?? e}`))
  }
}

async function visitAll(ctx, browser) {
  const { input, deps } = ctx
  const rows = []
  let first = true
  for (const viewport of input.qa.viewports) {
    const context = await browser.newContext(contextOptions(viewport))
    try {
      await context.route('**/*', makeBypassHandler({ previewOrigin: input.origin, secret: input.secret, log: ctx.log }))
      for (const route of input.routes) {
        if (deps.now() > ctx.deadline) throw new RunSkip(`run timed out after ${input.qa.runTimeoutSeconds}s`)
        rows.push(await visitRoute(ctx, context, { route, viewport, first }))
        first = false
      }
    } finally {
      await context.close().catch((e) => ctx.log(`forge-qa: context close failed: ${e?.message ?? e}`))
    }
  }
  const order = (r) => input.routes.indexOf(r.route) * input.qa.viewports.length + input.qa.viewports.indexOf(r.viewport)
  return rows.sort((a, b) => order(a) - order(b))
}

// runQa(input, deps) → { status: 'skipped', reason } | { status: 'ran', rows, ignored }.
// input: { cwd, origin, routes, qa, secret, branch }. deps: { resolveModule, now, scrub, log,
// setTimeout?, launchArgs? } (the last two are test seams). The deadline starts before launch,
// and launch itself gets min(60s, budget). A timed-out run discards its partial rows, and once
// it has timed out the close errors of the abandoned visit are silenced (`aborted`).
export async function runQa(input, deps) {
  if (!input.routes.length) return { status: 'skipped', reason: 'no routes to visit' }
  const pw = loadPlaywright(input.cwd, deps.resolveModule ?? defaultResolveModule)
  if (!pw) return { status: 'skipped', reason: 'Playwright not installed in target repo' }
  const budgetMs = input.qa.runTimeoutSeconds * 1000
  const ctx = {
    input, deps, shots: { clean: 0 }, aborted: false, slugs: uniqueSlugs(input.routes),
    deadline: deps.now() + budgetMs,
    shotsDir: `docs/pr/${prSlug(input.branch)}/qa`,
  }
  ctx.log = (s) => { if (!ctx.aborted) deps.log(s) }
  const launchOpts = { headless: true, timeout: Math.min(LAUNCH_TIMEOUT_MS, budgetMs), ...(deps.launchArgs ? { args: [...deps.launchArgs] } : {}) }
  let browser
  try { browser = await pw.chromium.launch(launchOpts) } catch (e) {
    return { status: 'skipped', reason: launchSkipReason(e) }
  }
  const setTimer = deps.setTimeout ?? setTimeout
  let timer
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimer(() => {
        ctx.aborted = true
        reject(new RunSkip(`run timed out after ${input.qa.runTimeoutSeconds}s`))
      }, Math.max(0, ctx.deadline - deps.now()))
    })
    const visit = visitAll(ctx, browser)
    // If the timer wins, closing the browser below makes `visit` reject; that rejection is the
    // expected tail of a timed-out run and is already reported as the skip.
    visit.catch(() => {})
    const rows = await Promise.race([visit, timeout])
    const ignored = rows.reduce((n, r) => n + r.ignored, 0)
    return { status: 'ran', rows: rows.map(({ ignored: _ignored, ...row }) => row), ignored }
  } catch (e) {
    if (e instanceof RunSkip) return { status: 'skipped', reason: e.message }
    throw e
  } finally {
    clearTimeout(timer)
    await browser.close().catch((e) => deps.log(`forge-qa: browser close failed: ${e?.message ?? e}`))
  }
}

// ── run CLI ──────────────────────────────────────────────────────────────────
const SHA_RE = /^[0-9a-f]{40}$/i

function readRoutesFile(io, file) {
  const data = io.readJson(file)
  if (Array.isArray(data)) return { routes: data, open: [], notCovered: [] }
  if (!data || !Array.isArray(data.routes)) return null
  const strings = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string') : [])
  return { routes: data.routes, open: strings(data.open), notCovered: strings(data.notCovered) }
}

const isRoute = (r) => typeof r === 'string' && r.startsWith('/') && !r.startsWith('//') && !/[?#]/.test(r) && !r.includes('..')

// splitRoutes(list) → { routes (valid, deduplicated in order), invalid: notCovered entries }.
// An invalid route is lost coverage, so it is reported, never dropped silently.
function splitRoutes(list) {
  const invalid = list.filter((r) => !isRoute(r)).map((r) => `invalid route ${JSON.stringify(r)} not visited (not a path starting with /, or has ?, # or ..)`)
  return { routes: [...new Set(list.filter(isRoute))], invalid }
}

// The --url origin: usableWebUrl's rule (https, or http only on localhost / 127.0.0.1, no userinfo).
function previewOriginOf(url) {
  const ok = usableWebUrl(url)
  return ok ? new URL(ok).origin : null
}

// The resolve binding: when resolve recorded the preview it confirmed (RESOLVE_FILE), run only
// tests that origin at that sha. Without a record, usableWebUrl alone applies; resolve never
// reports a confirmed url it could not record (it skips instead).
function bindingProblem(io, origin, sha) {
  const rec = io.readJson(RESOLVE_FILE)
  if (rec === null) return null
  const resolved = previewOriginOf(rec?.origin)
  if (resolved !== origin) return `--url origin ${origin} is not the resolved preview origin ${resolved ?? '(unreadable)'} in ${RESOLVE_FILE}`
  if (typeof rec.sha !== 'string' || rec.sha.toLowerCase() !== sha.toLowerCase()) {
    return `--sha ${sha.slice(0, 7)} is not the sha resolve confirmed (${String(rec.sha ?? '').slice(0, 7)})`
  }
  return null
}

const usableSlug = (slug) => Boolean(slug) && slug !== '.' && slug !== '..' && !/^-+$/.test(slug)

// emitRunSkip — THE run skip: shared by cmdRun and forge-qa.mjs's unexpected-error path. When QA
// is enabled it writes the skipped qa.result.json (prior refutations kept), and a failed write
// is named in the reason.
export function emitRunSkip(io, cfg, { branch, sha, reason }) {
  let failed = null
  if (cfg.enabled) {
    const prior = io.readJson(RESULT_FILE)
    failed = io.writeJson(RESULT_FILE, skippedResult({ branch, sha, reason, qa: cfg.qa, refutations: prior?.refutations }))
  }
  return io.emit({ status: 'skipped', reason: failed ? `${reason}; result file not written: ${failed}` : reason, testedSha: null, rows: 0, findings: [] })
}

// runInputProblem → the skip reason for unusable run arguments, or null.
function runInputProblem({ url, routesFile, sha, branch }, io) {
  if (!sha || !SHA_RE.test(sha)) return 'tested SHA unknown; pass --sha <40-hex head SHA> from resolve'
  const origin = previewOriginOf(url)
  if (!origin) return 'run needs --url <https preview URL, or http on localhost / 127.0.0.1>'
  const bound = bindingProblem(io, origin, sha)
  if (bound) return bound
  if (!usableSlug(prSlug(branch))) return `branch ${JSON.stringify(branch ?? null)} gives no usable screenshots folder (docs/pr/<slug>/qa)`
  if (!routesFile) return 'run needs --routes-file <file>'
  if (!io.inside(routesFile)) return `routes file ${routesFile} is outside --cwd`
  return null
}

const summaryFinding = (f) => ({
  id: f.id, severity: f.severity, type: f.type, route: f.route, viewport: f.viewport,
  origin: f.origin, thirdParty: f.thirdParty, message: f.message, screenshot: f.screenshot,
})

// run CLI: always exits 0. Writes qa.result.json (ran or skipped) and the screenshots, and
// prints { status, reason, testedSha, rows, findings } with only unrefuted, row-failing findings.
export async function cmdRun({ url, routesFile, sha, branch, source }, cfg, io, deps) {
  const qa = cfg.qa
  const validSha = sha && SHA_RE.test(sha) ? sha : null
  const skipWith = (reason) => emitRunSkip(io, cfg, { branch, sha: validSha, reason })
  if (!cfg.enabled) return skipWith('not configured')
  const problem = runInputProblem({ url, routesFile, sha, branch }, io)
  if (problem) return skipWith(problem)
  const file = readRoutesFile(io, routesFile)
  if (!file) return skipWith(`routes file ${routesFile} is missing or not { "routes": [...] }`)
  const { routes, invalid } = splitRoutes(file.routes)
  const origin = previewOriginOf(url)
  const prior = io.readJson(RESULT_FILE)
  const r = await runQa({ cwd: io.cwd, origin, routes, qa, secret: io.secret, branch }, deps)
  if (r.status === 'skipped') return skipWith(r.reason)
  const base = {
    schema: 1, status: 'ran', reason: null, configured: true, branch: branch ?? null, testedSha: sha,
    url, origin, source: source ?? null, generatedAt: new Date(deps.now()).toISOString(), strictThirdParty: qa.strictThirdParty,
    viewports: qa.viewports, routes, open: file.open, notCovered: [...file.notCovered, ...invalid], screenshotsDir: `docs/pr/${prSlug(branch)}/qa`,
    rows: r.rows, refutations: [], counts: countFindings(r.rows, qa.strictThirdParty, r.ignored),
  }
  const result = carryRefutations(base, Array.isArray(prior?.refutations) ? prior.refutations : [])
  const failed = io.writeJson(RESULT_FILE, result)
  // No persisted result, no "ran": the gate and the evidence read the file, not this line.
  if (failed) return io.emit({ status: 'skipped', reason: `result file not written: ${failed}`, testedSha: null, rows: 0, findings: [] })
  const findings = result.rows.flatMap((row) => row.findings
    .filter((f) => isFindingFailing(f, qa.strictThirdParty))
    .map((f) => summaryFinding({ ...f, route: row.route, viewport: row.viewport })))
  return io.emit({ status: 'ran', reason: null, testedSha: sha, rows: result.rows.length, findings })
}
