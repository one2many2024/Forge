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
import { prSlug, routeSlug } from './forge-qa-config.mjs'
import { collectRow } from './forge-qa-collect.mjs'
import { RESULT_FILE, carryRefutations, countFindings, isFindingFailing, skippedResult } from './forge-qa-findings.mjs'

const BYPASS_HEADER = 'x-vercel-protection-bypass'
const PLAYWRIGHT_NAMES = ['@playwright/test', 'playwright']
const NAV_TIMEOUT_MS = 30000
const IDLE_TIMEOUT_MS = 5000
const PROTECTED_REASON = 'preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET'
const BROWSERS_MISSING_RE = /Executable doesn't exist|playwright install/i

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

// makeBypassHandler({ previewOrigin, secret }) → the context.route handler. Any request that
// is not to the preview origin (or any request at all without a secret) is continued with NO
// overrides. A preview request is fetched with the header and maxRedirects 0 and fulfilled
// with that response, a 3xx included, so the header reaches exactly one hop.
export function makeBypassHandler({ previewOrigin, secret }) {
  return async (route) => {
    const req = route.request()
    if (!secret || !sameOrigin(req.url(), previewOrigin)) return route.continue()
    let resp
    try {
      resp = await route.fetch({ headers: { ...req.headers(), [BYPASS_HEADER]: secret }, maxRedirects: 0 })
    } catch {
      // The request failed upstream: abort it so the page sees a network failure (recorded as
      // request-failed) instead of hanging. The error text could carry headers, so it is dropped.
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

async function visitRoute(ctx, context, { route, viewport, first }) {
  const { input, deps, shots } = ctx
  const page = await context.newPage()
  try {
    const remaining = Math.max(1000, Math.min(NAV_TIMEOUT_MS, ctx.deadline - deps.now()))
    page.setDefaultTimeout?.(remaining)
    page.setDefaultNavigationTimeout?.(remaining)
    const row = await collectRow(page, {
      url: new URL(route, input.origin).href, previewOrigin: input.origin, qa: input.qa, scrub: deps.scrub,
      log: deps.log, idleTimeoutMs: IDLE_TIMEOUT_MS,
    })
    if (first && (row.httpStatus === 401 || row.httpStatus === 403)) {
      throw new RunSkip(input.secret ? `preview rejected the bypass secret (${row.httpStatus})` : PROTECTED_REASON)
    }
    if (deps.now() > ctx.deadline) throw new RunSkip(`run timed out after ${input.qa.runTimeoutSeconds}s`)
    const rel = `${ctx.shotsDir}/${routeSlug(route)}-${viewport}.png`
    let screenshot = null
    if (row.findings.length || shots.clean < input.qa.maxScreenshots) {
      try {
        await page.screenshot({ path: path.join(input.cwd, rel), fullPage: true })
        screenshot = rel
        if (!row.findings.length) shots.clean++
      } catch (e) { deps.log(`forge-qa: screenshot of ${route} × ${viewport} failed: ${e?.message ?? e}`) }
    }
    const findings = row.findings.map((f, i) => ({ id: `${routeSlug(route)}-${viewport}-${i + 1}`, ...f, screenshot }))
    return { route, viewport, httpStatus: row.httpStatus, screenshot, findings, ignored: row.ignored }
  } finally {
    await page.close().catch((e) => deps.log(`forge-qa: page close failed: ${e?.message ?? e}`))
  }
}

async function visitAll(ctx, browser) {
  const { input, deps } = ctx
  const rows = []
  let first = true
  for (const viewport of input.qa.viewports) {
    const context = await browser.newContext(contextOptions(viewport))
    try {
      await context.route('**/*', makeBypassHandler({ previewOrigin: input.origin, secret: input.secret }))
      for (const route of input.routes) {
        if (deps.now() > ctx.deadline) throw new RunSkip(`run timed out after ${input.qa.runTimeoutSeconds}s`)
        rows.push(await visitRoute(ctx, context, { route, viewport, first }))
        first = false
      }
    } finally {
      await context.close().catch((e) => deps.log(`forge-qa: context close failed: ${e?.message ?? e}`))
    }
  }
  const order = (r) => input.routes.indexOf(r.route) * input.qa.viewports.length + input.qa.viewports.indexOf(r.viewport)
  return rows.sort((a, b) => order(a) - order(b))
}

// runQa(input, deps) → { status: 'skipped', reason } | { status: 'ran', rows, ignored }.
// input: { cwd, origin, routes, qa, secret, branch }. deps: { resolveModule, now, scrub, log }.
// A timed-out run discards its partial rows.
export async function runQa(input, deps) {
  if (!input.routes.length) return { status: 'skipped', reason: 'no routes to visit' }
  const pw = loadPlaywright(input.cwd, deps.resolveModule ?? defaultResolveModule)
  if (!pw) return { status: 'skipped', reason: 'Playwright not installed in target repo' }
  const ctx = {
    input, deps, shots: { clean: 0 },
    deadline: deps.now() + input.qa.runTimeoutSeconds * 1000,
    shotsDir: `docs/pr/${prSlug(input.branch)}/qa`,
  }
  let browser
  try { browser = await pw.chromium.launch({ headless: true }) } catch (e) {
    return { status: 'skipped', reason: launchSkipReason(e) }
  }
  let timer
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new RunSkip(`run timed out after ${input.qa.runTimeoutSeconds}s`)), input.qa.runTimeoutSeconds * 1000)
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
function readRoutesFile(io, file) {
  const data = io.readJson(file)
  if (Array.isArray(data)) return { routes: data, open: [], notCovered: [] }
  if (!data || !Array.isArray(data.routes)) return null
  const strings = (v) => (Array.isArray(v) ? v.filter((s) => typeof s === 'string') : [])
  return { routes: data.routes, open: strings(data.open), notCovered: strings(data.notCovered) }
}

const isRoute = (r) => typeof r === 'string' && r.startsWith('/') && !r.startsWith('//') && !/[?#]/.test(r) && !r.includes('..')

function previewOriginOf(url) {
  try {
    const u = new URL(url)
    return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password ? u.origin : null
  } catch { return null }
}

const summaryFinding = (f) => ({
  id: f.id, severity: f.severity, type: f.type, route: f.route, viewport: f.viewport,
  origin: f.origin, thirdParty: f.thirdParty, message: f.message, screenshot: f.screenshot,
})

// run CLI: always exits 0. Writes qa.result.json (ran or skipped) and the screenshots, and
// prints { status, reason, testedSha, rows, findings } with only unrefuted, row-failing findings.
export async function cmdRun({ url, routesFile, sha, branch, source }, cfg, io, deps) {
  const qa = cfg.qa
  const emitSkip = (reason, write = true) => {
    const failed = write ? io.writeJson(RESULT_FILE, skippedResult({ branch, sha, reason, qa })) : null
    return io.emit({ status: 'skipped', reason: failed ? `${reason}; result file not written: ${failed}` : reason, testedSha: null, rows: 0, findings: [] })
  }
  if (!cfg.enabled) return emitSkip('not configured', false)
  const origin = previewOriginOf(url)
  if (!origin) return emitSkip('run needs --url <http(s) preview URL>')
  if (!routesFile) return emitSkip('run needs --routes-file <file>')
  const file = readRoutesFile(io, routesFile)
  if (!file) return emitSkip(`routes file ${routesFile} is missing or not { "routes": [...] }`)
  const routes = [...new Set(file.routes.filter(isRoute))]
  const prior = io.readJson(RESULT_FILE)
  const r = await runQa({ cwd: io.cwd, origin, routes, qa, secret: io.secret, branch }, deps)
  if (r.status === 'skipped') return emitSkip(r.reason)
  const base = {
    schema: 1, status: 'ran', reason: null, configured: true, branch: branch ?? null, testedSha: sha ?? null,
    url, origin, source: source ?? null, generatedAt: new Date(deps.now()).toISOString(), strictThirdParty: qa.strictThirdParty,
    viewports: qa.viewports, routes, open: file.open, notCovered: file.notCovered, screenshotsDir: `docs/pr/${prSlug(branch)}/qa`,
    rows: r.rows, refutations: [], counts: countFindings(r.rows, qa.strictThirdParty, r.ignored),
  }
  const result = carryRefutations(base, Array.isArray(prior?.refutations) ? prior.refutations : [])
  const failed = io.writeJson(RESULT_FILE, result)
  const findings = result.rows.flatMap((row) => row.findings
    .filter((f) => isFindingFailing(f, qa.strictThirdParty))
    .map((f) => summaryFinding({ ...f, route: row.route, viewport: row.viewport })))
  return io.emit({
    status: 'ran', reason: failed ? `result file not written: ${failed}` : null, testedSha: sha ?? null, rows: result.rows.length, findings,
  })
}
