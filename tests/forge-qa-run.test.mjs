// Item 2 of Forge 0.8.0 (Preview QA): `run`, `refute`, `verify-head`, route derivation and the
// origin-scoped bypass of scripts/forge-qa*.mjs. No network and no browser: Playwright is a
// fake module injected through deps.resolveModule, and every run goes through main() so the
// tests pin the CLI contract, not an internal input shape.
//
// Written from the approved design note (contracts only), before the implementation.
//
// Fake Playwright contract the implementation must satisfy (library API only, X1):
//   resolveModule(name, fromDir) -> { chromium: { launch(opts) } }
//   browser.newContext(opts) -> context { route(pattern, handler), newPage(), tracing, close() }
//   page.on('console' | 'pageerror' | 'response' | 'requestfailed', handler)
//   page.goto(url, opts) -> response with status(); page.evaluate(fn) is a stub returning
//   undefined (a non-reporting evaluate must mean "no overflow / rtl finding"),
//   page.screenshot({ path, fullPage }) writes the file, page.close(), browser.close().
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import {
  readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync, readdirSync, statSync,
} from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPTS = join(ROOT, 'scripts')
const QA = pathToFileURL(join(SCRIPTS, 'forge-qa.mjs')).href
const QA_RUN = pathToFileURL(join(SCRIPTS, 'forge-qa-run.mjs')).href
const QA_ROUTES = pathToFileURL(join(SCRIPTS, 'forge-qa-routes.mjs')).href

const SECRET = 'S3cr3t-Bypass-Value-9f2c'
const PREVIEW = 'https://myapp-1hlb29aad-acme.vercel.app'
const SHA = '02cf082efa4d195bd57c6ce2d9bb30bb5440c349'
const BRANCH = 'feat/x'
const SLUG = 'feat-x'

const tmpDirs = []
function tmp(prefix = 'forge-qa-run-') {
  const d = mkdtempSync(join(tmpdir(), prefix))
  tmpDirs.push(d)
  return d
}
after(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }) })

const qaMod = () => import(QA)
const runMod = () => import(QA_RUN)
const routesMod = () => import(QA_ROUTES)

// ── fake Playwright ─────────────────────────────────────────────────────────
// pages: { '/path': { status, advance, console:[{text,url,type}], pageErrors:[{message,stack}],
//                     responses:[{url,status}], failed:[{url,error}] } }
function makePlaywright({ pages = {}, launchError, clock } = {}) {
  const rec = {
    launchOpts: [], contextOpts: [], tracingStarts: 0, routePatterns: [], gotos: [], names: [],
  }
  const chromium = {
    async launch(opts) {
      rec.launchOpts.push(opts)
      if (launchError) throw new Error(launchError)
      return {
        async newContext(copts) {
          rec.contextOpts.push(copts)
          return {
            tracing: { start: async () => { rec.tracingStarts++ }, stop: async () => {} },
            route: async (pattern) => { rec.routePatterns.push(pattern) },
            addInitScript: async () => {},
            async newPage() {
              const handlers = {}
              let current = ''
              return {
                on(ev, h) { (handlers[ev] ??= []).push(h) },
                setDefaultTimeout() {},
                setDefaultNavigationTimeout() {},
                url: () => current,
                async goto(url) {
                  current = url
                  rec.gotos.push(url)
                  const script = pages[new URL(url).pathname] ?? { status: 200 }
                  if (script.advance && clock) clock.advance(script.advance)
                  const emit = (ev, arg) => (handlers[ev] ?? []).forEach((h) => h(arg))
                  for (const c of script.console ?? []) {
                    emit('console', { type: () => c.type ?? 'error', text: () => c.text, location: () => ({ url: c.url ?? '' }) })
                  }
                  for (const e of script.pageErrors ?? []) {
                    const err = new Error(e.message)
                    err.stack = e.stack ?? `Error: ${e.message}\n    at ${url}:1:1`
                    emit('pageerror', err)
                  }
                  for (const r of script.responses ?? []) {
                    emit('response', { url: () => r.url, status: () => r.status, request: () => ({ url: () => r.url, resourceType: () => 'fetch' }) })
                  }
                  for (const f of script.failed ?? []) {
                    emit('requestfailed', { url: () => f.url, failure: () => ({ errorText: f.error }), resourceType: () => 'fetch' })
                  }
                  return { status: () => script.status ?? 200, url: () => url, ok: () => (script.status ?? 200) < 400 }
                },
                async waitForLoadState() {},
                async waitForTimeout() {},
                async evaluate() { return undefined },
                async screenshot(o) {
                  mkdirSync(dirname(o.path), { recursive: true })
                  writeFileSync(o.path, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
                },
                async close() {},
              }
            },
            async close() {},
          }
        },
        async close() {},
      }
    },
  }
  const resolveModule = (name) => {
    rec.names.push(name)
    return { chromium }
  }
  return { rec, resolveModule }
}

function makeClock(start = 5_000_000) {
  let t = start
  return { now: () => t, advance: (ms) => { t += ms } }
}

// ── run harness (everything through main) ───────────────────────────────────
async function runCli({
  qa = {}, routes = ['/'], routesFile, pages, secret, resolveModule, launchError, clock = makeClock(),
  branch = BRANCH, prior, extraArgs = [],
} = {}) {
  const cwd = tmp()
  mkdirSync(join(cwd, '.a5c', 'forge'), { recursive: true })
  writeFileSync(join(cwd, '.a5c', 'forge.json'), JSON.stringify({ qa: { enabled: true, viewports: ['desktop'], ...qa } }))
  const rf = join(cwd, 'qa.routes.json')
  writeFileSync(rf, JSON.stringify(routesFile ?? { routes, open: [], notCovered: [] }))
  if (prior) writeFileSync(join(cwd, '.a5c', 'forge', 'qa.result.json'), JSON.stringify(prior))
  const pw = makePlaywright({ pages, launchError, clock })
  const { main } = await qaMod()
  let stdout = ''
  let stderr = ''
  const argv = ['run', '--url', PREVIEW, '--routes-file', rf, '--sha', SHA, '--branch', branch, '--cwd', cwd, ...extraArgs]
  const code = await main(argv, {
    env: secret ? { VERCEL_AUTOMATION_BYPASS_SECRET: secret } : {},
    resolveModule: resolveModule ?? pw.resolveModule,
    now: clock.now,
    stdout: (s) => { stdout += s },
    stderr: (s) => { stderr += s },
  })
  const resultPath = join(cwd, '.a5c', 'forge', 'qa.result.json')
  return {
    code, cwd, argv, stdout, stderr, pw,
    out: stdout.trim() ? JSON.parse(stdout.trim().split('\n').pop()) : null,
    result: existsSync(resultPath) ? JSON.parse(readFileSync(resultPath, 'utf8')) : null,
    resultPath,
  }
}

function allFiles(dir) {
  const acc = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (name === '.git') continue
    if (statSync(p).isDirectory()) acc.push(...allFiles(p))
    else acc.push(p)
  }
  return acc
}

function assertSkipped(r, reasonRe) {
  assert.equal(r.code, 0, 'run always exits 0')
  assert.equal(r.out.status, 'skipped')
  assert.match(r.out.reason, reasonRe)
  assert.ok(r.result, 'qa.result.json is written for a skip')
  assert.equal(r.result.status, 'skipped')
  assert.match(r.result.reason, reasonRe)
  assert.deepEqual(r.result.rows, [], 'a skip has ZERO rows, so never a pass row')
}

// ── R4 / R13: skip paths ────────────────────────────────────────────────────
test('R4: Playwright not resolvable from the target repo → skipped "Playwright not installed in target repo"', async () => {
  const r = await runCli({ resolveModule: () => { throw new Error("Cannot find module 'playwright'") } })
  assertSkipped(r, /^Playwright not installed in target repo$/)
})

test("R4: browsers missing (launch throws Executable doesn't exist) → skipped with the install hint", async () => {
  const r = await runCli({ launchError: "browserType.launch: Executable doesn't exist at C:\\x\\chrome.exe" })
  assertSkipped(r, /npx playwright install chromium/)
})

test('R4: first navigation 401 with no secret → skipped "preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET"', async () => {
  const r = await runCli({ pages: { '/': { status: 401 } } })
  assertSkipped(r, /^preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET$/)
})

test('R4: first navigation 403 with a secret → skipped "preview rejected the bypass secret (403)"', async () => {
  const r = await runCli({ pages: { '/': { status: 403 } }, secret: SECRET })
  assertSkipped(r, /^preview rejected the bypass secret \(403\)$/)
  assert.ok(!r.stdout.includes(SECRET))
})

test('R4: the clock passing runTimeoutSeconds → skipped "run timed out after 300s", partial rows discarded', async () => {
  const r = await runCli({
    routes: ['/', '/two'],
    pages: { '/': { status: 200, advance: 301_000 }, '/two': { status: 200 } },
  })
  assertSkipped(r, /^run timed out after 300s$/)
})

test('R13: zero routes → skipped "no routes to visit"', async () => {
  const r = await runCli({ routes: [] })
  assertSkipped(r, /^no routes to visit$/)
})

test('R13: every skipped result has status skipped, a non-empty reason and zero rows', async () => {
  const cases = [
    await runCli({ resolveModule: () => { throw new Error('nope') } }),
    await runCli({ launchError: "Executable doesn't exist" }),
    await runCli({ pages: { '/': { status: 401 } } }),
    await runCli({ routes: [] }),
  ]
  for (const r of cases) {
    assert.equal(r.result.status, 'skipped')
    assert.ok(typeof r.result.reason === 'string' && r.result.reason.length > 0)
    assert.equal(r.result.rows.length, 0)
    assert.equal(r.out.status, 'skipped')
    assert.equal(r.result.counts.rows, 0)
  }
})

test('R13: only the Playwright library is requested; the target repo config / test runner is never loaded', async () => {
  const cwd = tmp()
  mkdirSync(join(cwd, '.a5c'), { recursive: true })
  const sentinel = join(cwd, 'config-was-loaded.txt')
  writeFileSync(join(cwd, 'playwright.config.mjs'), `import { writeFileSync } from 'node:fs'\nwriteFileSync(${JSON.stringify(sentinel)}, 'x')\nexport default {}\n`)
  writeFileSync(join(cwd, '.a5c', 'forge.json'), JSON.stringify({ qa: { enabled: true, viewports: ['desktop'] } }))
  const rf = join(cwd, 'r.json')
  writeFileSync(rf, JSON.stringify({ routes: ['/'], open: [], notCovered: [] }))
  const pw = makePlaywright()
  const { main } = await qaMod()
  await main(['run', '--url', PREVIEW, '--routes-file', rf, '--sha', SHA, '--branch', BRANCH, '--cwd', cwd], {
    env: {}, resolveModule: pw.resolveModule, now: makeClock().now, stdout: () => {}, stderr: () => {},
  })
  assert.ok(pw.rec.names.length > 0, 'the module was resolved through the injected resolver')
  for (const n of pw.rec.names) assert.match(n, /^(@playwright\/test|playwright)$/)
  assert.ok(!existsSync(sentinel), 'playwright.config.* must never be loaded')
  const src = readFileSync(join(SCRIPTS, 'forge-qa-run.mjs'), 'utf8')
  assert.ok(!/node:child_process/.test(src), 'the run module spawns nothing (no `playwright test`)')
})

// ── R14: route derivation ───────────────────────────────────────────────────
const ch = (path, status = 'M') => ({ status, path })

test('R14: app/settings/page.tsx → /settings, src/app too, app/page.tsx → /', async () => {
  const { pageFileToRoute } = await routesMod()
  assert.equal(pageFileToRoute('app/settings/page.tsx'), '/settings')
  assert.equal(pageFileToRoute('src/app/settings/page.tsx'), '/settings')
  assert.equal(pageFileToRoute('app/page.tsx'), '/')
  const { deriveRoutes } = await routesMod()
  const d = deriveRoutes({ configRoutes: [], changed: [ch('src/app/settings/page.tsx'), ch('app/page.jsx', 'A')] })
  assert.deepEqual([...d.routes].sort(), ['/', '/settings'])
})

test('R14: (group) segments are dropped from the path and @slot segments are dropped', async () => {
  const { pageFileToRoute } = await routesMod()
  assert.equal(pageFileToRoute('app/(marketing)/about/page.tsx'), '/about')
  assert.equal(pageFileToRoute('app/(a)/(b)/team/page.tsx'), '/team')
  const { deriveRoutes } = await routesMod()
  const d = deriveRoutes({ configRoutes: [], changed: [ch('app/@modal/photo/page.tsx')] })
  assert.ok(!d.routes.some((r) => r.includes('@modal')), `slot leaked into a route: ${d.routes}`)
})

test('R14: [id], [...slug] and [[...slug]] pages are listed as open, never visited', async () => {
  const { deriveRoutes } = await routesMod()
  const d = deriveRoutes({
    configRoutes: ['/'],
    changed: [ch('app/users/[id]/page.tsx'), ch('app/docs/[...slug]/page.tsx'), ch('app/shop/[[...slug]]/page.tsx')],
  })
  assert.deepEqual(d.routes, ['/'])
  assert.equal(d.open.length, 3)
  assert.ok(d.open.some((o) => o.includes('dynamic route /users/[id] not visited') && o.includes('app/users/[id]/page.tsx')))
  assert.ok(d.open.some((o) => o.includes('/docs/[...slug]')))
  assert.ok(d.open.some((o) => o.includes('/shop/[[...slug]]')))
})

test('R14: changed components, an unmatched layout and a deleted page are not covered; a layout under a visited segment is covered', async () => {
  const { deriveRoutes } = await routesMod()
  const d = deriveRoutes({
    configRoutes: ['/settings/profile'],
    changed: [
      ch('components/Nav.tsx'), ch('styles/site.css'),
      ch('app/blog/layout.tsx'), ch('app/settings/layout.tsx'),
      ch('app/old/page.tsx', 'D'),
      ch('components/Nav.test.tsx'), ch('src/__tests__/x.tsx'),
    ],
  })
  const nc = d.notCovered.join('\n')
  assert.match(nc, /components\/Nav\.tsx/)
  assert.match(nc, /styles\/site\.css/)
  assert.match(nc, /app\/blog\/layout\.tsx/)
  assert.match(nc, /deleted page app\/old\/page\.tsx/)
  assert.ok(!/app\/settings\/layout\.tsx/.test(nc), 'a layout under a visited segment counts as covered')
  assert.ok(!/Nav\.test\.tsx/.test(nc) && !/__tests__/.test(nc), 'test files are not UI files')
})

test('R14: config routes come first and the list is deduplicated', async () => {
  const { deriveRoutes } = await routesMod()
  const d = deriveRoutes({
    configRoutes: ['/', '/settings'],
    changed: [ch('app/settings/page.tsx'), ch('app/billing/page.tsx'), ch('app/page.tsx')],
  })
  assert.deepEqual(d.routes, ['/', '/settings', '/billing'])
})

// ── R9: origin-scoped bypass ────────────────────────────────────────────────
test('R9: sameOrigin is an exact scheme+host+port compare', async () => {
  const { sameOrigin } = await runMod()
  const p = 'https://x.vercel.app'
  assert.equal(sameOrigin('https://x.vercel.app/a/b?q=1', p), true)
  assert.equal(sameOrigin('https://x.vercel.app:443/a', p), true, 'default port is the same origin')
  assert.equal(sameOrigin('https://X.VERCEL.APP/a', p), true, 'host is case-insensitive')
  assert.equal(sameOrigin('https://x.vercel.app.evil.com/a', p), false)
  assert.equal(sameOrigin('https://evil-x.vercel.app/a', p), false)
  assert.equal(sameOrigin('http://x.vercel.app/a', p), false)
  assert.equal(sameOrigin('https://x.vercel.app:8443/a', p), false)
  assert.equal(sameOrigin('data:text/plain,hi', p), false)
  assert.equal(sameOrigin('not a url', p), false)
  assert.equal(sameOrigin('https://x.vercel.app/a', 'garbage'), false)
})

function fakeRoute(url, headers = { accept: '*/*' }, fetchImpl) {
  const calls = { continue: [], fetch: [], fulfill: [] }
  return {
    calls,
    request: () => ({ url: () => url, headers: () => headers }),
    continue: async (...a) => { calls.continue.push(a) },
    fetch: async (o) => { calls.fetch.push(o); return fetchImpl ? fetchImpl(o) : { status: () => 200 } },
    fulfill: async (o) => { calls.fulfill.push(o) },
  }
}

test('R9: handler, preview origin with a secret → route.fetch with the header and maxRedirects 0, then fulfill; continue never called', async () => {
  const { makeBypassHandler } = await runMod()
  const handler = makeBypassHandler({ previewOrigin: PREVIEW, secret: SECRET })
  const resp = { status: () => 200, tag: 'upstream' }
  const route = fakeRoute(`${PREVIEW}/app.js`, { accept: 'x/y' }, () => resp)
  await handler(route)
  assert.equal(route.calls.continue.length, 0)
  assert.equal(route.calls.fetch.length, 1)
  assert.equal(route.calls.fetch[0].maxRedirects, 0)
  assert.equal(route.calls.fetch[0].headers['x-vercel-protection-bypass'], SECRET)
  assert.equal(route.calls.fetch[0].headers.accept, 'x/y', 'original headers are preserved')
  assert.equal(route.calls.fulfill.length, 1)
  assert.equal(route.calls.fulfill[0].response, resp)
})

test('R9: handler, another origin → continue() called with NO arguments; fetch never called', async () => {
  const { makeBypassHandler } = await runMod()
  const handler = makeBypassHandler({ previewOrigin: PREVIEW, secret: SECRET })
  for (const url of ['https://cdn.example.com/a.js', 'https://myapp-1hlb29aad-acme.vercel.app.evil.com/a.js', 'http://myapp-1hlb29aad-acme.vercel.app/a.js']) {
    const route = fakeRoute(url)
    await handler(route)
    assert.deepEqual(route.calls.continue, [[]], `continue() must carry no overrides for ${url}`)
    assert.equal(route.calls.fetch.length, 0)
    assert.equal(route.calls.fulfill.length, 0)
  }
})

test('R9: handler, a 302 from the preview to another origin is fulfilled, and the follow-up request to the other origin carries no header', async () => {
  const { makeBypassHandler } = await runMod()
  const handler = makeBypassHandler({ previewOrigin: PREVIEW, secret: SECRET })
  const redirect = { status: () => 302, headers: () => ({ location: 'https://other.example.com/landing' }) }
  const first = fakeRoute(`${PREVIEW}/redirect`, {}, () => redirect)
  await handler(first)
  assert.equal(first.calls.fetch[0].maxRedirects, 0, 'redirects must not be followed with the header attached')
  assert.equal(first.calls.fulfill[0].response, redirect, 'the 3xx goes back to the browser')
  const second = fakeRoute('https://other.example.com/landing')
  await handler(second)
  assert.deepEqual(second.calls.continue, [[]])
  assert.equal(second.calls.fetch.length, 0)
  assert.ok(!JSON.stringify(second.calls).includes(SECRET))
})

test('R9: handler without a secret → continue() for the preview origin too', async () => {
  const { makeBypassHandler } = await runMod()
  for (const secret of ['', undefined]) {
    const handler = makeBypassHandler({ previewOrigin: PREVIEW, secret })
    const route = fakeRoute(`${PREVIEW}/app.js`)
    await handler(route)
    assert.deepEqual(route.calls.continue, [[]])
    assert.equal(route.calls.fetch.length, 0)
  }
})

test('R9: neither extraHTTPHeaders nor setExtraHTTPHeaders appears anywhere in scripts/forge-qa*.mjs', () => {
  const files = readdirSync(SCRIPTS).filter((f) => /^forge-qa.*\.mjs$/.test(f))
  assert.ok(files.includes('forge-qa-run.mjs'), 'forge-qa-run.mjs exists')
  for (const f of files) {
    const src = readFileSync(join(SCRIPTS, f), 'utf8')
    assert.ok(!/extraHTTPHeaders/i.test(src), `${f} mentions extraHTTPHeaders`)
    assert.ok(!/setExtraHTTPHeaders/i.test(src), `${f} mentions setExtraHTTPHeaders`)
  }
})

// ── R5: secret hygiene ──────────────────────────────────────────────────────
test('R5: context options have no video/HAR/extra-headers, tracing never starts, the bypass route is installed on the context, and no secret reaches launch or context options', async () => {
  const { contextOptions, VIEWPORTS } = await runMod()
  const r = await runCli({ secret: SECRET, qa: { viewports: ['desktop', 'mobile'] }, pages: { '/': { status: 200 } } })
  assert.equal(r.out.status, 'ran')
  assert.ok(r.pw.rec.contextOpts.length >= 2)
  for (const o of r.pw.rec.contextOpts) {
    for (const k of Object.keys(o)) assert.ok(!/^(recordVideo|recordHar|extraHTTPHeaders)$/i.test(k), `forbidden context option ${k}`)
    assert.equal(o.serviceWorkers, 'block', 'service workers would bypass context.route')
  }
  assert.equal(r.pw.rec.tracingStarts, 0)
  assert.ok(r.pw.rec.routePatterns.length >= 1, 'the bypass handler is installed via context.route')
  assert.ok(!JSON.stringify(r.pw.rec.launchOpts).includes(SECRET))
  assert.ok(!JSON.stringify(r.pw.rec.contextOpts).includes(SECRET))
  assert.deepEqual(VIEWPORTS.desktop, { width: 1280, height: 800 })
  assert.equal(VIEWPORTS.mobile.width, 390)
  assert.equal(contextOptions('desktop').serviceWorkers, 'block')
  assert.ok(!('recordVideo' in contextOptions('mobile')) && !('recordHar' in contextOptions('mobile')))
})

test('R5: a secret in console text, a failing URL and a page error never reaches stdout, qa.result.json or any written file; no argv carries it', async () => {
  const r = await runCli({
    secret: SECRET,
    pages: {
      '/': {
        status: 200,
        console: [{ text: `boom token=${SECRET} done`, url: `${PREVIEW}/x?k=${encodeURIComponent(SECRET)}` }],
        pageErrors: [{ message: `Unhandled ${SECRET}`, stack: `Error: ${SECRET}\n    at ${PREVIEW}/a.js?s=${SECRET}:1:1` }],
        responses: [{ url: `${PREVIEW}/api?bypass=${SECRET}`, status: 500 }],
        failed: [{ url: `${PREVIEW}/z?${SECRET}`, error: `net::ERR_FAILED ${SECRET}` }],
      },
    },
  })
  assert.equal(r.out.status, 'ran')
  assert.ok(r.out.findings.length > 0, 'the fixture produces failing findings')
  assert.ok(!r.stdout.includes(SECRET) && !r.stdout.includes(encodeURIComponent(SECRET)), 'stdout')
  assert.ok(!r.stderr.includes(SECRET), 'stderr')
  assert.ok(r.stdout.includes('[redacted]') || JSON.stringify(r.result).includes('[redacted]'), 'redaction is visible')
  for (const f of allFiles(r.cwd)) {
    const buf = readFileSync(f)
    assert.ok(!buf.includes(SECRET) && !buf.includes(encodeURIComponent(SECRET)), `secret on disk in ${f}`)
  }
  assert.ok(!r.argv.join(' ').includes(SECRET))
  for (const f of readdirSync(SCRIPTS).filter((x) => /^forge-qa.*\.mjs$/.test(x))) {
    const src = readFileSync(join(SCRIPTS, f), 'utf8')
    assert.ok(!/--secret|--bypass/.test(src), `${f} defines a secret-carrying flag`)
  }
})

// ── R11: third-party tagging, ignore ────────────────────────────────────────
const THIRD = { text: 'third party broke', url: 'https://cdn.thirdparty.example/lib.js' }

test('R11: a third-party console error is thirdParty + LOW and the row stays clean; strictThirdParty makes it failing', async () => {
  const pages = { '/': { status: 200, console: [THIRD] } }
  const lax = await runCli({ pages })
  assert.equal(lax.out.status, 'ran')
  assert.deepEqual(lax.out.findings, [], 'non-strict: a third-party finding does not fail the row')
  const f = lax.result.rows[0].findings[0]
  assert.equal(f.thirdParty, true)
  assert.equal(f.severity, 'LOW')
  assert.equal(f.origin, 'https://cdn.thirdparty.example')
  assert.equal(f.type, 'console-error')
  const strict = await runCli({ pages, qa: { strictThirdParty: true } })
  assert.equal(strict.out.findings.length, 1)
  assert.equal(strict.out.findings[0].thirdParty, true)
  assert.equal(strict.result.strictThirdParty, true)
})

test('R11: a first-party finding carries the preview origin and is not third-party', async () => {
  const r = await runCli({ pages: { '/': { status: 200, console: [{ text: 'TypeError: x is undefined', url: `${PREVIEW}/_next/a.js` }] } } })
  const f = r.out.findings[0]
  assert.equal(f.origin, PREVIEW)
  assert.equal(f.thirdParty, false)
  assert.equal(f.type, 'console-error')
  assert.equal(f.severity, 'MEDIUM')
  assert.equal(f.route, '/')
  assert.equal(f.viewport, 'desktop')
  assert.equal(f.id, 'root-desktop-1')
  assert.match(f.signature ?? r.result.rows[0].findings[0].signature, /^console-error\|https:\/\/myapp-1hlb29aad-acme\.vercel\.app\|TypeError: x is undefined\|\/\|desktop$/)
})

test('R11: ignore (origin, /regex/, substring) and ignoreRequests drop findings and count them', async () => {
  const r = await runCli({
    qa: { ignore: ['https://cdn.ignored.example', '/^noisy/i', 'substring-x'], ignoreRequests: ['/_vercel/insights'] },
    pages: {
      '/': {
        status: 200,
        console: [
          { text: 'from ignored origin', url: 'https://cdn.ignored.example/a.js' },
          { text: 'Noisy thing happened', url: `${PREVIEW}/a.js` },
          { text: 'has substring-x inside', url: `${PREVIEW}/a.js` },
          { text: 'kept error', url: `${PREVIEW}/a.js` },
        ],
        responses: [
          { url: `${PREVIEW}/_vercel/insights/script.js`, status: 404 },
          { url: `${PREVIEW}/missing.js`, status: 404 },
        ],
      },
    },
  })
  const msgs = r.result.rows[0].findings.map((f) => f.message)
  assert.ok(msgs.some((m) => m.includes('kept error')))
  assert.ok(msgs.some((m) => m.includes('/missing.js')))
  assert.ok(!msgs.some((m) => /ignored origin|Noisy|substring-x|insights/.test(m)), `leaked: ${msgs}`)
  assert.equal(r.result.rows[0].findings.length, 2)
  assert.equal(r.result.counts.ignored, 4)
})

test('R13: failed requests (>=400 and network failures) become request-failed findings; a 404 main document is HIGH', async () => {
  const r = await runCli({
    routes: ['/', '/gone'],
    pages: {
      '/': { status: 200, responses: [{ url: `${PREVIEW}/missing.js`, status: 404 }], failed: [{ url: `${PREVIEW}/net.js`, error: 'net::ERR_CONNECTION_RESET' }] },
      '/gone': { status: 404 },
    },
  })
  assert.equal(r.out.status, 'ran')
  assert.equal(r.result.rows.length, 2)
  const root = r.result.rows[0].findings.filter((f) => f.type === 'request-failed')
  assert.equal(root.length, 2)
  const gone = r.result.rows[1].findings.find((f) => f.type === 'request-failed')
  assert.equal(gone.severity, 'HIGH')
  assert.equal(r.result.rows[1].httpStatus, 404)
  assert.equal(r.result.testedSha, SHA)
  assert.equal(r.result.status, 'ran')
})

// ── R6: screenshots ─────────────────────────────────────────────────────────
test('R6: rows with findings always get a screenshot, clean rows past maxScreenshots get null, paths are docs/pr/<slug>/qa/<route>-<viewport>.png', async () => {
  const r = await runCli({
    routes: ['/a', '/b', '/c'],
    qa: { maxScreenshots: 1 },
    pages: {
      '/a': { status: 200 },
      '/b': { status: 200, console: [{ text: 'bad', url: `${PREVIEW}/x.js` }] },
      '/c': { status: 200 },
    },
  })
  const [a, b, c] = r.result.rows
  assert.equal(a.screenshot, `docs/pr/${SLUG}/qa/a-desktop.png`)
  assert.equal(b.screenshot, `docs/pr/${SLUG}/qa/b-desktop.png`, 'a row with findings still gets one past the cap')
  assert.equal(c.screenshot, null)
  assert.ok(existsSync(join(r.cwd, a.screenshot)) && existsSync(join(r.cwd, b.screenshot)))
  assert.equal(b.findings[0].screenshot, b.screenshot, 'a finding cites its screenshot')
  assert.equal(r.result.screenshotsDir, `docs/pr/${SLUG}/qa`)
})

// ── R11: refute ─────────────────────────────────────────────────────────────
// Owner amendment A4: the signature is type|origin|message|route|viewport.
const FINDING_SIG = `console-error|${PREVIEW}|boom|/|desktop`
function priorResult(extra = {}) {
  return {
    schema: 1, status: 'ran', reason: null, configured: true, branch: BRANCH, testedSha: SHA, url: PREVIEW,
    origin: PREVIEW, source: 'deployment', strictThirdParty: false, viewports: ['desktop'], routes: ['/'],
    open: [], notCovered: [], screenshotsDir: `docs/pr/${SLUG}/qa`,
    rows: [{
      route: '/', viewport: 'desktop', httpStatus: 200, screenshot: `docs/pr/${SLUG}/qa/root-desktop.png`,
      findings: [{
        id: 'root-desktop-1', signature: FINDING_SIG, type: 'console-error', severity: 'MEDIUM', origin: PREVIEW,
        thirdParty: false, message: 'boom', selector: null, screenshot: `docs/pr/${SLUG}/qa/root-desktop.png`,
      }],
    }],
    refutations: [],
    counts: { rows: 1, findings: 1, failing: 1, refuted: 0, thirdParty: 0, ignored: 0 },
    ...extra,
  }
}

function refuteWorkspace() {
  const cwd = tmp()
  mkdirSync(join(cwd, '.a5c', 'forge'), { recursive: true })
  mkdirSync(join(cwd, 'src', 'app', 'settings'), { recursive: true })
  mkdirSync(join(cwd, 'docs', 'pr', SLUG, 'qa'), { recursive: true })
  writeFileSync(join(cwd, 'src', 'app', 'settings', 'page.tsx'), 'a\nb\nc\n')
  writeFileSync(join(cwd, 'docs', 'pr', SLUG, 'qa', 'root-desktop.png'), Buffer.from([1, 2, 3]))
  writeFileSync(join(cwd, '.a5c', 'forge.json'), JSON.stringify({ qa: { enabled: true } }))
  const file = join(cwd, '.a5c', 'forge', 'qa.result.json')
  writeFileSync(file, JSON.stringify(priorResult(), null, 2))
  return { cwd, file }
}

async function refute(cwd, args) {
  const { main } = await qaMod()
  let stdout = ''
  const code = await main(['refute', '--cwd', cwd, ...args], { env: {}, stdout: (s) => { stdout += s }, stderr: () => {} })
  return { code, out: stdout.trim() ? JSON.parse(stdout.trim().split('\n').pop()) : null }
}

const GOOD = ['--phase', 'verify', '--id', 'root-desktop-1', '--reason', 'benign extension noise', '--evidence', 'src/app/settings/page.tsx:2', '--votes', '2/3']

test('R11: refute is rejected without --evidence, without --votes, with a non-majority 1/3, without --phase verify, or for an unknown id; the file is unchanged', async () => {
  const { cwd, file } = refuteWorkspace()
  const before = readFileSync(file)
  const without = (flag) => { const i = GOOD.indexOf(flag); return [...GOOD.slice(0, i), ...GOOD.slice(i + 2)] }
  const cases = {
    'no evidence': without('--evidence'),
    'no votes': without('--votes'),
    'no phase': without('--phase'),
    'phase resolve': GOOD.map((v) => (v === 'verify' ? 'resolve' : v)),
    '1/3 is not a majority': GOOD.map((v) => (v === '2/3' ? '1/3' : v)),
    'malformed votes': GOOD.map((v) => (v === '2/3' ? 'two-of-three' : v)),
    'unknown id': GOOD.map((v) => (v === 'root-desktop-1' ? 'nope-1' : v)),
    'evidence that does not exist': GOOD.map((v) => (v === 'src/app/settings/page.tsx:2' ? 'src/missing/file.ts:9' : v)),
  }
  for (const [name, args] of Object.entries(cases)) {
    const r = await refute(cwd, args)
    assert.equal(r.code, 2, `${name}: exit 2`)
    assert.equal(r.out.ok, false, name)
    assert.ok(typeof r.out.reason === 'string' && r.out.reason.length > 0, name)
    assert.ok(readFileSync(file).equals(before), `${name}: qa.result.json must be unchanged`)
  }
  const noPhase = await refute(cwd, without('--phase'))
  assert.match(noPhase.out.reason, /only allowed from the Verify phase \(--phase verify\)/)
})

test('R11: refute accepts a file:line, a URL or an existing screenshot path and records it on the finding and in refutations', async () => {
  for (const evidence of ['src/app/settings/page.tsx:2', 'https://example.com/docs#x', `docs/pr/${SLUG}/qa/root-desktop.png`]) {
    const { cwd, file } = refuteWorkspace()
    const args = GOOD.map((v) => (v === 'src/app/settings/page.tsx:2' ? evidence : v))
    const r = await refute(cwd, args)
    assert.equal(r.code, 0, `${evidence}: ${JSON.stringify(r.out)}`)
    assert.equal(r.out.ok, true)
    assert.equal(r.out.id, 'root-desktop-1')
    assert.equal(r.out.signature, FINDING_SIG)
    const res = JSON.parse(readFileSync(file, 'utf8'))
    const f = res.rows[0].findings[0]
    assert.deepEqual(f.refuted, { reason: 'benign extension noise', evidence, votes: '2/3' })
    assert.deepEqual(res.refutations, [{ signature: FINDING_SIG, reason: 'benign extension noise', evidence, votes: '2/3' }])
    assert.equal(res.counts.refuted, 1)
    assert.equal(res.counts.failing, 0)
  }
})

test('R11: carryRefutations is immutable and marks findings whose signature (type+origin+message+route+viewport) was refuted', async () => {
  const { carryRefutations } = await qaMod()
  const fresh = priorResult()
  fresh.rows[0].findings.push({ ...fresh.rows[0].findings[0], id: 'root-desktop-2', signature: `console-error|${PREVIEW}|different|/|desktop`, message: 'different' })
  const snapshot = structuredClone(fresh)
  const prev = [{ signature: FINDING_SIG, reason: 'noise', evidence: 'src/a.ts:1', votes: '2/3' }]
  const next = carryRefutations(fresh, prev)
  assert.deepEqual(fresh, snapshot, 'input must not be mutated')
  assert.deepEqual(next.rows[0].findings[0].refuted, { reason: 'noise', evidence: 'src/a.ts:1', votes: '2/3' })
  assert.ok(!next.rows[0].findings[1].refuted, 'a different message is not refuted')
})

test('R11: a re-run carries a refutation over by signature; a different message does not', async () => {
  const prior = priorResult({
    refutations: [{ signature: FINDING_SIG, reason: 'benign', evidence: 'src/app/settings/page.tsx:2', votes: '2/3' }],
  })
  const r = await runCli({
    prior,
    pages: {
      '/': {
        status: 200,
        console: [{ text: 'boom', url: `${PREVIEW}/a.js` }, { text: 'a brand new error', url: `${PREVIEW}/a.js` }],
      },
    },
  })
  const [same, other] = r.result.rows[0].findings
  assert.equal(same.message, 'boom')
  assert.equal(same.refuted.reason, 'benign')
  assert.ok(!other.refuted)
  assert.deepEqual(r.out.findings.map((f) => f.message), ['a brand new error'], 'stdout lists only unrefuted failing findings')
  assert.equal(r.result.counts.refuted, 1)
  assert.equal(r.result.refutations.length, 1, 'the refutation is kept in the new file')
})

// ── A4: the signature includes route and viewport ───────────────────────────
test('A4: findingSignature is type|origin|message|route|viewport', async () => {
  const { findingSignature } = await qaMod()
  const f = { type: 'console-error', origin: PREVIEW, message: 'boom  at https://x.example/a.js?v=1', route: '/settings', viewport: 'mobile' }
  assert.equal(findingSignature(f), `console-error|${PREVIEW}|boom at https://x.example/a.js|/settings|mobile`)
  assert.notEqual(findingSignature(f), findingSignature({ ...f, route: '/' }))
  assert.notEqual(findingSignature(f), findingSignature({ ...f, viewport: 'desktop' }))
})

test('A4: refuting one occurrence does not carry over to the same error on another route or viewport', async () => {
  const prior = priorResult({
    refutations: [{ signature: FINDING_SIG, reason: 'benign', evidence: 'src/app/settings/page.tsx:2', votes: '2/3' }],
  })
  const boom = { status: 200, console: [{ text: 'boom', url: `${PREVIEW}/a.js` }] }
  const r = await runCli({ prior, routes: ['/', '/b'], qa: { viewports: ['desktop', 'mobile'] }, pages: { '/': boom, '/b': boom } })
  const byRow = Object.fromEntries(r.result.rows.map((row) => [`${row.route}×${row.viewport}`, row.findings]))
  assert.deepEqual(Object.keys(byRow).sort(), ['/b×desktop', '/b×mobile', '/×desktop', '/×mobile'])
  for (const findings of Object.values(byRow)) assert.equal(findings.length, 1)
  assert.equal(byRow['/×desktop'][0].refuted.reason, 'benign', 'the refuted occurrence stays refuted')
  for (const k of ['/×mobile', '/b×desktop', '/b×mobile']) assert.ok(!byRow[k][0].refuted, `${k} is not refuted`)
  assert.equal(r.result.counts.refuted, 1)
  assert.deepEqual(r.out.findings.map((f) => `${f.route}×${f.viewport}`).sort(), ['/b×desktop', '/b×mobile', '/×mobile'])
})

test('A4: applyRefutation records a route+viewport signature, and carryRefutations clears only that row', async () => {
  const { applyRefutation, carryRefutations } = await qaMod()
  const f = (route, viewport, i) => ({
    id: `${route === '/' ? 'root' : 'b'}-${viewport}-${i}`, type: 'console-error', severity: 'MEDIUM', origin: PREVIEW,
    thirdParty: false, message: 'boom', selector: null, screenshot: null,
  })
  const two = priorResult({
    rows: [
      { route: '/', viewport: 'desktop', httpStatus: 200, screenshot: null, findings: [f('/', 'desktop', 1)] },
      { route: '/b', viewport: 'desktop', httpStatus: 200, screenshot: null, findings: [f('/b', 'desktop', 1)] },
    ],
  })
  const refuted = applyRefutation(two, { id: 'root-desktop-1', reason: 'noise', evidence: 'src/a.ts:1', votes: '2/3' })
  assert.deepEqual(refuted.refutations.map((x) => x.signature), [FINDING_SIG])
  assert.ok(refuted.rows[0].findings[0].refuted)
  assert.ok(!refuted.rows[1].findings[0].refuted, 'the same error on /b is untouched')
  const next = carryRefutations(two, refuted.refutations)
  assert.ok(next.rows[0].findings[0].refuted)
  assert.ok(!next.rows[1].findings[0].refuted, 'the refutation of / does not carry over to /b')
})

// ── R12: verify-head on a throwaway git repo ────────────────────────────────
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

function repo() {
  const cwd = tmp('forge-qa-vh-')
  git(cwd, 'init', '-q')
  mkdirSync(join(cwd, 'src'), { recursive: true })
  mkdirSync(join(cwd, '.a5c', 'forge'), { recursive: true })
  writeFileSync(join(cwd, 'src', 'a.js'), 'export const a = 1\n')
  writeFileSync(join(cwd, '.a5c', 'forge', 'requirements.json'), '{"requirements":[]}\n')
  writeFileSync(join(cwd, '.a5c', 'forge', 'evidence.json'), '{}\n')
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', 'base')
  return { cwd, tested: git(cwd, 'rev-parse', 'HEAD') }
}

function commitFiles(cwd, files) {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(cwd, rel)), { recursive: true })
    writeFileSync(join(cwd, rel), body)
  }
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', 'change')
}

async function verifyHead(cwd, args) {
  const { main } = await qaMod()
  let stdout = ''
  const code = await main(['verify-head', '--cwd', cwd, ...args], { env: {}, stdout: (s) => { stdout += s }, stderr: () => {} })
  return { code, out: stdout.trim() ? JSON.parse(stdout.trim().split('\n').pop()) : null }
}

test('R12: an artifact-only diff (png + the five allowlisted files) passes with exit 0', async () => {
  const { cwd, tested } = repo()
  commitFiles(cwd, {
    [`docs/pr/${SLUG}/qa/root-desktop.png`]: 'png',
    '.a5c/forge/qa.result.json': '{}',
    '.a5c/forge/evidence.md': 'e',
    '.a5c/forge/evidence.result.json': '{}',
    '.a5c/forge/pr-body.md': 'b',
    '.a5c/forge/gaps.md': 'g',
  })
  const r = await verifyHead(cwd, ['--tested', tested, '--branch', BRANCH])
  assert.equal(r.code, 0, JSON.stringify(r.out))
  assert.equal(r.out.ok, true)
  assert.equal(r.out.tested, tested)
  assert.equal(r.out.head, git(cwd, 'rev-parse', 'HEAD'))
  assert.equal(r.out.changed.length, 6)
})

test('R12: an empty diff (tested is HEAD) passes', async () => {
  const { cwd, tested } = repo()
  const r = await verifyHead(cwd, ['--tested', tested, '--branch', BRANCH])
  assert.equal(r.code, 0)
  assert.equal(r.out.ok, true)
})

test('R12: a one-line source change fails with exit 1 and lists the offending path', async () => {
  const { cwd, tested } = repo()
  commitFiles(cwd, { 'src/a.js': 'export const a = 2\n', '.a5c/forge/qa.result.json': '{}' })
  const r = await verifyHead(cwd, ['--tested', tested, '--branch', BRANCH])
  assert.equal(r.code, 1)
  assert.equal(r.out.ok, false)
  assert.deepEqual(r.out.offending, ['src/a.js'])
  assert.match(r.out.reason, /changed since QA: src\/a\.js/)
})

test('R12: a requirements.json change and an evidence.json change both fail', async () => {
  for (const f of ['.a5c/forge/requirements.json', '.a5c/forge/evidence.json']) {
    const { cwd, tested } = repo()
    commitFiles(cwd, { [f]: '{"changed":true}\n' })
    const r = await verifyHead(cwd, ['--tested', tested, '--branch', BRANCH])
    assert.equal(r.code, 1, f)
    assert.equal(r.out.ok, false)
    assert.deepEqual(r.out.offending, [f])
  }
})

test('R12: a tested SHA that is not an ancestor of HEAD fails; a missing or malformed --tested exits 2', async () => {
  const { cwd, tested } = repo()
  git(cwd, 'checkout', '-q', '-b', 'side')
  commitFiles(cwd, { 'side.txt': 's' })
  const side = git(cwd, 'rev-parse', 'HEAD')
  git(cwd, 'checkout', '-q', '-')
  commitFiles(cwd, { '.a5c/forge/qa.result.json': '{}' })
  const r = await verifyHead(cwd, ['--tested', side, '--branch', BRANCH])
  assert.equal(r.code, 1)
  assert.equal(r.out.ok, false)
  assert.match(r.out.reason, /is not an ancestor of HEAD/)
  assert.equal((await verifyHead(cwd, ['--branch', BRANCH])).code, 2, 'missing --tested')
  assert.equal((await verifyHead(cwd, ['--tested', 'not-a-sha', '--branch', BRANCH])).code, 2, 'malformed --tested')
  assert.ok(tested)
})

test('R12: a png in a sub-folder, a non-png, or under another slug is not allowlisted', async () => {
  const { isAllowlisted, qaAllowlist } = await qaMod()
  assert.equal(isAllowlisted(`docs/pr/${SLUG}/qa/a.png`, SLUG), true)
  assert.equal(isAllowlisted(`docs/pr/${SLUG}/qa/sub/a.png`, SLUG), false)
  assert.equal(isAllowlisted(`docs/pr/${SLUG}/qa/a.jpg`, SLUG), false)
  assert.equal(isAllowlisted('docs/pr/other-slug/qa/a.png', SLUG), false)
  assert.equal(isAllowlisted('docs/pr/feat-xy/qa/a.png', SLUG), false)
  for (const f of ['.a5c/forge/qa.result.json', '.a5c/forge/evidence.md', '.a5c/forge/evidence.result.json', '.a5c/forge/pr-body.md', '.a5c/forge/gaps.md']) {
    assert.equal(isAllowlisted(f, SLUG), true, f)
  }
  for (const f of ['.a5c/forge/requirements.json', '.a5c/forge/evidence.json', 'SKIPPED.md', 'src/a.js']) {
    assert.equal(isAllowlisted(f, SLUG), false, f)
  }
  assert.ok(qaAllowlist(SLUG))
})
