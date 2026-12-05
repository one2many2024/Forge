// Review findings for item 2 of Forge 0.8.0 (forge-qa run / collect / routes / findings / head).
// Each test pins one confirmed finding: off-origin navigation, probe failure and page crash,
// verify-head renames, --url validation and its binding to resolve, the tested SHA, rtl
// signatures, invalid routes, slug collisions, origin tagging and dedupe of one network defect,
// screenshot cost, the shared skip helper, rowStatus, and the LOW items.
// Zero dependencies, no network, no browser: Playwright is a fake injected through main's deps.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, rmSync, existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const QA = pathToFileURL(join(ROOT, 'scripts', 'forge-qa.mjs')).href
const QA_RUN = pathToFileURL(join(ROOT, 'scripts', 'forge-qa-run.mjs')).href

const SECRET = 'R3view-Bypass-Secret-41aa'
const PREVIEW = 'https://myapp-1hlb29aad-acme.vercel.app'
const SHA = '02cf082efa4d195bd57c6ce2d9bb30bb5440c349'
const OTHER_SHA = '1111111efa4d195bd57c6ce2d9bb30bb5440c349'
const BRANCH = 'feat/x'
const SLUG = 'feat-x'
const RESOLVE_REL = '.a5c/forge/qa.resolve.json'

const tmpDirs = []
function tmp(prefix = 'forge-qa-rr-') {
  const d = mkdtempSync(join(tmpdir(), prefix))
  tmpDirs.push(d)
  return d
}
after(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }) })
const qaMod = () => import(QA)
const runMod = () => import(QA_RUN)

// ── fake Playwright ─────────────────────────────────────────────────────────
// pages['/p']: { status, finalUrl, console:[{text,url}], responses:[{url,status}],
//   failed:[{url,error}], probe, probeError, crash, hang }
function makePlaywright({ pages = {}, newContextError } = {}) {
  const rec = { launchOpts: [], shots: [], browserCloses: 0, names: [] }
  const hung = []
  let closed = false
  const afterClose = async () => { if (closed) throw new Error('Target page, context or browser has been closed') }
  const newPage = async () => {
    const handlers = {}
    let current = ''
    let script = {}
    const emit = (ev, arg) => (handlers[ev] ?? []).forEach((h) => h(arg))
    return {
      on(ev, h) { (handlers[ev] ??= []).push(h) },
      setDefaultTimeout() {},
      setDefaultNavigationTimeout() {},
      url: () => current,
      async goto(url) {
        script = pages[new URL(url).pathname] ?? {}
        if (script.hang) return new Promise((_, reject) => hung.push(reject))
        current = script.finalUrl ?? url
        for (const c of script.console ?? []) emit('console', { type: () => 'error', text: () => c.text, location: () => ({ url: c.url ?? '' }) })
        for (const r of script.responses ?? []) emit('response', { url: () => r.url, status: () => r.status, request: () => ({ isNavigationRequest: () => false }) })
        for (const f of script.failed ?? []) emit('requestfailed', { url: () => f.url, failure: () => ({ errorText: f.error }), isNavigationRequest: () => false })
        if (script.crash) emit('crash', {})
        return { status: () => script.status ?? 200, url: () => script.finalUrl ?? url }
      },
      async waitForLoadState() {},
      async evaluate() {
        if (script.probeError) throw new Error(script.probeError)
        return script.probe
      },
      async screenshot(o) {
        rec.shots.push({ ...o })
        mkdirSync(dirname(o.path), { recursive: true })
        writeFileSync(o.path, Buffer.from([0x89, 0x50]))
      },
      close: afterClose,
    }
  }
  const browser = {
    async newContext() {
      if (newContextError) throw new Error(newContextError)
      return { route: async () => {}, newPage, close: afterClose }
    },
    async close() {
      rec.browserCloses++
      closed = true
      for (const reject of hung) reject(new Error('Target page, context or browser has been closed'))
    },
  }
  const chromium = { async launch(opts) { rec.launchOpts.push(opts); return browser } }
  return { rec, resolveModule: (name) => { rec.names.push(name); return { chromium } } }
}

function makeClock(start = 5_000_000) {
  let t = start
  return { now: () => t, advance: (ms) => { t += ms } }
}

async function runCli({
  qa = {}, routes = ['/'], routesFile, pages, secret, url = PREVIEW, sha = SHA, branch = BRANCH, prior, resolveRecord,
  extraDeps = {}, rfPath, gitCalls,
} = {}) {
  const cwd = tmp()
  mkdirSync(join(cwd, '.a5c', 'forge'), { recursive: true })
  writeFileSync(join(cwd, '.a5c', 'forge.json'), JSON.stringify({ qa: { enabled: true, viewports: ['desktop'], ...qa } }))
  const rf = rfPath ?? join(cwd, 'qa.routes.json')
  writeFileSync(rf, JSON.stringify(routesFile ?? { routes, open: [], notCovered: [] }))
  if (prior) writeFileSync(join(cwd, '.a5c', 'forge', 'qa.result.json'), JSON.stringify(prior))
  if (resolveRecord) writeFileSync(join(cwd, RESOLVE_REL), JSON.stringify(resolveRecord))
  const pw = makePlaywright({ pages, newContextError: extraDeps.newContextError })
  const { main } = await qaMod()
  let stdout = ''
  let stderr = ''
  const argv = ['run', '--routes-file', rf, '--cwd', cwd]
  if (url !== null) argv.push('--url', url)
  if (sha !== null) argv.push('--sha', sha)
  if (branch !== null) argv.push('--branch', branch)
  const code = await main(argv, {
    env: secret ? { VERCEL_AUTOMATION_BYPASS_SECRET: secret } : {},
    resolveModule: pw.resolveModule,
    now: makeClock().now,
    git: (args) => { gitCalls?.push(args); return { code: 0, stdout: `${OTHER_SHA}\n` } },
    stdout: (s) => { stdout += s },
    stderr: (s) => { stderr += s },
    ...extraDeps,
  })
  const resultPath = join(cwd, '.a5c', 'forge', 'qa.result.json')
  return {
    code, cwd, stdout, pw,
    get stderr() { return stderr },
    out: stdout.trim() ? JSON.parse(stdout.trim().split('\n').pop()) : null,
    result: existsSync(resultPath) ? JSON.parse(readFileSync(resultPath, 'utf8')) : null,
  }
}

function assertSkipped(r, reasonRe) {
  assert.equal(r.code, 0)
  assert.equal(r.out.status, 'skipped', JSON.stringify(r.out))
  assert.match(r.out.reason, reasonRe)
  assert.equal(r.result.status, 'skipped')
  assert.deepEqual(r.result.rows, [])
}

const rowsOf = (r) => r.result.rows
const findingsOf = (r, i = 0) => r.result.rows[i].findings

// ── HIGH 1: off-origin main navigation ──────────────────────────────────────
test('R13: a route whose main navigation ends on another origin gets a first-party HIGH request-failed finding and fails', async () => {
  const r = await runCli({
    routes: ['/', '/login-wall'],
    qa: { ignore: ['left the preview origin'] },
    pages: { '/login-wall': { status: 200, finalUrl: 'https://sso.example.com/login?next=x' } },
  })
  assert.equal(r.out.status, 'ran')
  const f = findingsOf(r, 1).find((x) => x.type === 'request-failed')
  assert.ok(f, 'the off-origin landing is a finding even when an ignore pattern matches it')
  assert.equal(f.severity, 'HIGH')
  assert.equal(f.thirdParty, false)
  assert.equal(f.origin, PREVIEW)
  assert.match(f.message, /route left the preview origin → https:\/\/sso\.example\.com/)
  assert.ok(r.out.findings.some((x) => x.route === '/login-wall' && x.severity === 'HIGH'), 'the row never passes')
})

test('R4: the FIRST route redirected off the preview origin skips the run "preview redirected off-origin (likely protection/SSO)"', async () => {
  const r = await runCli({ pages: { '/': { status: 200, finalUrl: 'https://vercel.com/login' } } })
  assertSkipped(r, /^preview redirected off-origin \(likely protection\/SSO\)$/)
})

// ── HIGH 2: probe failure and page crash ────────────────────────────────────
test('R13: a layout probe that throws records a MEDIUM probe-failed finding with the scrubbed message; the row is not clean', async () => {
  const r = await runCli({ secret: SECRET, pages: { '/': { status: 200, probeError: `Execution context was destroyed ${SECRET}` } } })
  const f = findingsOf(r).find((x) => x.type === 'probe-failed')
  assert.ok(f, JSON.stringify(findingsOf(r)))
  assert.equal(f.severity, 'MEDIUM')
  assert.equal(f.thirdParty, false)
  assert.match(f.message, /Execution context was destroyed \[redacted\]/)
  assert.ok(!JSON.stringify(r.result).includes(SECRET))
  assert.equal(r.out.findings.length, 1, 'a row whose probe failed is never clean')
})

test('R13: a page crash records a page-error finding', async () => {
  const r = await runCli({ pages: { '/': { status: 200, crash: true } } })
  const f = findingsOf(r).find((x) => x.type === 'page-error' && /crash/i.test(x.message))
  assert.ok(f, JSON.stringify(findingsOf(r)))
  assert.equal(f.thirdParty, false)
  assert.ok(r.out.findings.length >= 1)
})

// ── HIGH 3: verify-head and renames ─────────────────────────────────────────
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' })
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

async function verifyHeadCli(cwd, tested) {
  const { main } = await qaMod()
  let stdout = ''
  const code = await main(['verify-head', '--cwd', cwd, '--tested', tested, '--branch', BRANCH], { env: {}, stdout: (s) => { stdout += s }, stderr: () => {} })
  return { code, out: JSON.parse(stdout.trim().split('\n').pop()) }
}

test('R12: renaming evidence.json → evidence.result.json after the tested SHA fails verify-head', async () => {
  const cwd = tmp('forge-qa-rr-vh-')
  git(cwd, 'init', '-q')
  mkdirSync(join(cwd, '.a5c', 'forge'), { recursive: true })
  writeFileSync(join(cwd, '.a5c', 'forge', 'evidence.json'), '{"requirements":["R1","R2","R3"],"proof":"long enough to be detected as a rename"}\n')
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', 'base')
  const tested = git(cwd, 'rev-parse', 'HEAD')
  git(cwd, 'mv', '.a5c/forge/evidence.json', '.a5c/forge/evidence.result.json')
  git(cwd, 'commit', '-q', '-m', 'rename')
  const r = await verifyHeadCli(cwd, tested)
  assert.equal(r.code, 1, JSON.stringify(r.out))
  assert.equal(r.out.ok, false)
  assert.deepEqual(r.out.offending, ['.a5c/forge/evidence.json'])
})

test('R12: verify-head reads NUL-separated names, so a screenshot name with spaces is still allowlisted', async () => {
  const cwd = tmp('forge-qa-rr-vh-')
  git(cwd, 'init', '-q')
  writeFileSync(join(cwd, 'a.txt'), 'a\n')
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', 'base')
  const tested = git(cwd, 'rev-parse', 'HEAD')
  mkdirSync(join(cwd, 'docs', 'pr', SLUG, 'qa'), { recursive: true })
  writeFileSync(join(cwd, 'docs', 'pr', SLUG, 'qa', 'my shot é.png'), 'p')
  git(cwd, 'add', '-A')
  git(cwd, 'commit', '-q', '-m', 'shot')
  const r = await verifyHeadCli(cwd, tested)
  assert.equal(r.code, 0, JSON.stringify(r.out))
  assert.deepEqual(r.out.changed, [`docs/pr/${SLUG}/qa/my shot é.png`])
})

// ── MEDIUM 4: --url validation and the resolve binding ──────────────────────
test('R5: run --url must be https (http only on localhost / 127.0.0.1); userinfo is refused', async () => {
  for (const url of ['http://myapp.example.com', 'http://user:pw@localhost:3000', 'ftp://x.example', 'javascript:alert(1)']) {
    const r = await runCli({ url })
    assertSkipped(r, /^run needs --url/)
    assert.equal(r.pw.rec.launchOpts.length, 0, `${url}: no browser for a refused url`)
  }
  const local = await runCli({ url: 'http://127.0.0.1:3000' })
  assert.equal(local.out.status, 'ran', JSON.stringify(local.out))
})

test('R5: resolve records its origin and sha in .a5c/forge/qa.resolve.json', async () => {
  const cwd = tmp()
  mkdirSync(join(cwd, '.a5c'), { recursive: true })
  writeFileSync(join(cwd, '.a5c', 'forge.json'), JSON.stringify({
    qa: { enabled: true, previewUrl: 'https://myapp-git-{branch}-acme.vercel.app', shaProbe: { path: '/api/version', field: 'sha' }, waitSeconds: 0 },
  }))
  const { main } = await qaMod()
  let stdout = ''
  const code = await main(['resolve', '--cwd', cwd, '--sha', SHA, '--branch', BRANCH], {
    env: {}, gh: async () => ({ code: 1, stdout: '', stderr: 'no remote' }), git: () => ({ code: 1, stdout: '' }),
    fetch: async () => new Response(JSON.stringify({ sha: SHA }), { status: 200, headers: { 'content-type': 'application/json' } }),
    now: () => 1, sleep: async () => {}, stdout: (s) => { stdout += s }, stderr: () => {},
  })
  assert.equal(code, 0)
  const out = JSON.parse(stdout.trim())
  assert.equal(out.url, 'https://myapp-git-feat-x-acme.vercel.app')
  const rec = JSON.parse(readFileSync(join(cwd, RESOLVE_REL), 'utf8'))
  assert.equal(rec.origin, 'https://myapp-git-feat-x-acme.vercel.app')
  assert.equal(rec.sha, SHA)
  assert.equal(rec.url, out.url)
})

test('R5: run refuses a --url whose origin differs from the resolved origin, and a --sha other than the resolved one', async () => {
  const rec = { schema: 1, url: PREVIEW, origin: PREVIEW, sha: SHA, source: 'deployment' }
  const evil = await runCli({ url: 'https://attacker.example.com', resolveRecord: rec, secret: SECRET })
  assertSkipped(evil, /is not the resolved preview origin/)
  assert.equal(evil.pw.rec.launchOpts.length, 0)
  const stale = await runCli({ sha: OTHER_SHA, resolveRecord: rec })
  assertSkipped(stale, /is not the sha resolve confirmed/)
  const ok = await runCli({ url: `${PREVIEW}/some/path`, resolveRecord: rec })
  assert.equal(ok.out.status, 'ran', JSON.stringify(ok.out))
})

// ── MEDIUM 5: tested SHA ────────────────────────────────────────────────────
test('R13: run without --sha, or with an invalid one, skips "tested SHA unknown" and never reads local HEAD', async () => {
  for (const sha of [null, 'abc123', 'not-a-sha']) {
    const gitCalls = []
    const r = await runCli({ sha, gitCalls })
    assertSkipped(r, /^tested SHA unknown/)
    assert.equal(r.out.testedSha, null)
    assert.ok(!gitCalls.some((a) => a.join(' ') === 'rev-parse HEAD'), 'local HEAD is never a fallback')
  }
})

// ── MEDIUM 6: rtl signature carries the selector ────────────────────────────
test('R13: two rtl findings with the same reason on different elements have distinct signatures naming the selector', async () => {
  const why = 'text-align: left in an rtl document'
  const r = await runCli({ pages: { '/': { status: 200, probe: { overflow: [], rtl: [{ selector: 'main > p.a', why }, { selector: 'main > p.b', why }] } } } })
  const rtl = findingsOf(r).filter((f) => f.type === 'rtl')
  assert.equal(rtl.length, 2)
  assert.notEqual(rtl[0].signature, rtl[1].signature)
  assert.ok(rtl[0].signature.includes('main > p.a') && rtl[1].signature.includes('main > p.b'))
})

// ── MEDIUM 7: invalid routes are not dropped silently ───────────────────────
test('R14: invalid routes go to notCovered with a reason; valid ones are visited', async () => {
  const r = await runCli({ routesFile: { routes: ['/ok', 'https://evil.example/x', '//evil', '/a?b=1', '/../etc', 42], open: [], notCovered: ['components/Nav.tsx'] } })
  assert.deepEqual(r.result.routes, ['/ok'])
  assert.equal(r.result.notCovered[0], 'components/Nav.tsx')
  const invalid = r.result.notCovered.slice(1)
  assert.equal(invalid.length, 5, JSON.stringify(r.result.notCovered))
  for (const s of invalid) assert.match(s, /^invalid route .+ not visited/)
})

// ── MEDIUM 8: routeSlug collisions ──────────────────────────────────────────
test('R13: colliding route slugs get -<n> by route order, so screenshots and finding ids stay unique', async () => {
  const bad = { status: 200, console: [{ text: 'boom', url: `${PREVIEW}/x.js` }] }
  const r = await runCli({ routes: ['/a-b', '/a/b', '/a_b'], pages: { '/a-b': bad, '/a/b': bad } })
  const [ab, aSlashB, under] = rowsOf(r)
  assert.equal(ab.screenshot, `docs/pr/${SLUG}/qa/a-b-desktop.png`, 'the non-colliding shape is unchanged')
  assert.equal(aSlashB.screenshot, `docs/pr/${SLUG}/qa/a-b-2-desktop.png`)
  assert.equal(under.screenshot, `docs/pr/${SLUG}/qa/a_b-desktop.png`)
  assert.equal(ab.findings[0].id, 'a-b-desktop-1')
  assert.equal(aSlashB.findings[0].id, 'a-b-2-desktop-1')
})

// ── MEDIUM 9: origin from the message, one network defect = one finding ─────
test('R13: a CORS console error takes its origin from the URL in the text', async () => {
  const text = `Access to script at 'https://cdn.thirdparty.example/lib.js' from origin '${PREVIEW}' has been blocked by CORS policy`
  const r = await runCli({ pages: { '/': { status: 200, console: [{ text, url: `${PREVIEW}/` }] } } })
  const f = findingsOf(r)[0]
  assert.equal(f.origin, 'https://cdn.thirdparty.example')
  assert.equal(f.thirdParty, true)
  assert.equal(f.severity, 'LOW')
  assert.deepEqual(r.out.findings, [])
})

test('R13: a 404 subresource with requestfailed and a "Failed to load resource" console line is ONE finding', async () => {
  const url = `${PREVIEW}/missing.js`
  const r = await runCli({
    pages: {
      '/': {
        status: 200,
        responses: [{ url, status: 404 }],
        failed: [{ url, error: 'net::ERR_ABORTED' }],
        console: [{ text: 'Failed to load resource: the server responded with a status of 404 ()', url }, { text: 'real error', url: `${PREVIEW}/a.js` }],
      },
    },
  })
  const fs = findingsOf(r)
  assert.equal(fs.length, 2, JSON.stringify(fs.map((f) => f.message)))
  assert.equal(fs.filter((f) => f.message.includes('missing.js')).length, 1)
  assert.ok(fs.some((f) => f.message === 'real error'))
})

// ── MEDIUM 10: screenshot cost ──────────────────────────────────────────────
test('R13: screenshots use scale css and are clipped to 8000 CSS px, with a note on a clipped row', async () => {
  const r = await runCli({ routes: ['/tall', '/short'], pages: { '/tall': { status: 200, probe: { overflow: [], rtl: [], height: 12000 } } } })
  for (const s of r.pw.rec.shots) {
    assert.equal(s.scale, 'css')
    assert.equal(s.fullPage, true)
    assert.equal(s.clip.height, 8000)
  }
  const [tall, short] = rowsOf(r)
  assert.match(tall.screenshotNote, /8000/)
  assert.equal(short.screenshotNote, undefined)
})

test('R13: only a FAILING finding forces a screenshot; a third-party-only row counts as clean against maxScreenshots', async () => {
  const third = { status: 200, console: [{ text: 'analytics broke', url: 'https://cdn.thirdparty.example/a.js' }] }
  const lax = await runCli({ routes: ['/a', '/b'], qa: { maxScreenshots: 1 }, pages: { '/a': third } })
  assert.equal(rowsOf(lax)[0].screenshot, `docs/pr/${SLUG}/qa/a-desktop.png`)
  assert.equal(rowsOf(lax)[1].screenshot, null, 'the third-party-only row used the one clean slot')
  const strict = await runCli({ routes: ['/a', '/b'], qa: { maxScreenshots: 1, strictThirdParty: true }, pages: { '/a': third } })
  assert.ok(rowsOf(strict)[1].screenshot, 'in strict mode the third-party row is failing and does not use a clean slot')
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  assert.match(readme, /G4/)
})

// ── MEDIUM 11: one skip helper; rowStatus ───────────────────────────────────
test('R13: an unexpected run error and an ordinary skip emit the same shape and both keep prior refutations', async () => {
  const refutations = [{ signature: 'console-error|x|y', reason: 'noise', evidence: 'a.js:1', votes: '2/3' }]
  const prior = { schema: 1, status: 'ran', rows: [], refutations }
  const crashed = await runCli({ prior, extraDeps: { newContextError: 'context exploded' } })
  const ordinary = await runCli({ prior, routes: [] })
  assert.match(crashed.out.reason, /^forge-qa run failed: context exploded/)
  assert.deepEqual(Object.keys(crashed.out).sort(), Object.keys(ordinary.out).sort())
  assert.deepEqual(Object.keys(crashed.result).sort(), Object.keys(ordinary.result).sort())
  assert.deepEqual(crashed.result.refutations, refutations)
  assert.deepEqual(ordinary.result.refutations, refutations)
})

test('R13: rowStatus — failing, pass, pass with refuted, third-party only in strict mode', async () => {
  const { rowStatus } = await qaMod()
  const first = { thirdParty: false }
  const third = { thirdParty: true }
  const refuted = { thirdParty: false, refuted: { reason: 'r' } }
  assert.deepEqual(rowStatus({ findings: [] }, false), { status: 'pass', failing: 0, refuted: 0 })
  assert.deepEqual(rowStatus({ findings: [first, third] }, false), { status: 'fail', failing: 1, refuted: 0 })
  assert.deepEqual(rowStatus({ findings: [third] }, false), { status: 'pass', failing: 0, refuted: 0 })
  assert.deepEqual(rowStatus({ findings: [third] }, true), { status: 'fail', failing: 1, refuted: 0 })
  assert.deepEqual(rowStatus({ findings: [refuted] }, false), { status: 'pass', failing: 0, refuted: 1 })
  assert.deepEqual(rowStatus({}, false), { status: 'pass', failing: 0, refuted: 0 })
})

// ── LOWs ────────────────────────────────────────────────────────────────────
test('R13: refute evidence rejects a leading backslash, UNC paths and anything resolving outside --cwd', async () => {
  const { validateEvidenceRef } = await qaMod()
  const exists = () => true
  for (const ref of ['\\etc\\passwd:1', '\\\\server\\share\\a.js:1', '//server/share/a.js:1', 'a/../../x.js:1']) {
    assert.equal(validateEvidenceRef(ref, { exists, slug: SLUG }), false, ref)
  }
  assert.equal(validateEvidenceRef('src/a.js:3', { exists, slug: SLUG }), true)
})

test('R13: --routes-file and routes --out must resolve under --cwd; a branch slug of "." or ".." is refused', async () => {
  const outside = join(tmp('forge-qa-rr-out-'), 'r.json')
  assertSkipped(await runCli({ rfPath: outside }), /outside --cwd/)
  for (const branch of ['..', '.']) assertSkipped(await runCli({ branch }), /no usable screenshots folder/)
  const cwd = tmp()
  mkdirSync(join(cwd, '.a5c'), { recursive: true })
  writeFileSync(join(cwd, '.a5c', 'forge.json'), JSON.stringify({ qa: { enabled: true } }))
  const { main } = await qaMod()
  let stdout = ''
  const escape = join('..', `escape-${Date.now()}.json`)
  await main(['routes', '--cwd', cwd, '--out', escape], { env: {}, git: () => ({ code: 1, stdout: '' }), stdout: (s) => { stdout += s }, stderr: () => {} })
  const out = JSON.parse(stdout.trim())
  assert.ok(out.warnings.some((w) => /outside --cwd/.test(w)), JSON.stringify(out.warnings))
  assert.equal(existsSync(join(cwd, escape)), false)
})

test('R5: main removes VERCEL_AUTOMATION_BYPASS_SECRET from process.env after reading it', async () => {
  const before = process.env.VERCEL_AUTOMATION_BYPASS_SECRET
  process.env.VERCEL_AUTOMATION_BYPASS_SECRET = SECRET
  try {
    const cwd = tmp()
    const { main } = await qaMod()
    await main(['config', '--cwd', cwd], { stdout: () => {}, stderr: () => {} })
    assert.equal(process.env.VERCEL_AUTOMATION_BYPASS_SECRET, undefined)
  } finally {
    if (before === undefined) delete process.env.VERCEL_AUTOMATION_BYPASS_SECRET
    else process.env.VERCEL_AUTOMATION_BYPASS_SECRET = before
  }
})

test('R9: a failed route.fetch is aborted and its error is logged scrubbed', async () => {
  const { makeBypassHandler } = await runMod()
  const logs = []
  const handler = makeBypassHandler({ previewOrigin: PREVIEW, secret: SECRET, log: (s) => logs.push(s) })
  const calls = { abort: [] }
  await handler({
    request: () => ({ url: () => `${PREVIEW}/a.js`, headers: () => ({}) }),
    fetch: async () => { throw new Error(`socket hang up; header ${SECRET}`) },
    abort: async (e) => { calls.abort.push(e) },
    continue: async () => {}, fulfill: async () => {},
  })
  assert.deepEqual(calls.abort, ['failed'])
  assert.equal(logs.length, 1)
  assert.match(logs[0], /socket hang up; header \[redacted\]/)
})

test('R13: the browser launch timeout is min(60000, run budget)', async () => {
  const r = await runCli()
  assert.equal(r.pw.rec.launchOpts[0].timeout, 60000)
  const short = await runCli({ qa: { runTimeoutSeconds: 30 } })
  assert.equal(short.pw.rec.launchOpts[0].timeout, 30000)
})

test('R4: a hung goto ends in a "run timed out" skip, the browser is closed, and close noise is silenced', async () => {
  const r = await runCli({ pages: { '/': { hang: true } }, extraDeps: { setTimeout: (fn) => setTimeout(fn, 20) } })
  assertSkipped(r, /^run timed out after 300s$/)
  assert.equal(r.pw.rec.browserCloses, 1)
  for (let i = 0; i < 5; i++) await new Promise((res) => setImmediate(res))
  assert.ok(!/close failed/.test(r.stderr), r.stderr)
})

test('R13: makeIgnore and pageProbe are not exported (no outside user)', async () => {
  const collect = await import(pathToFileURL(join(ROOT, 'scripts', 'forge-qa-collect.mjs')).href)
  assert.equal(collect.makeIgnore, undefined)
  assert.equal(collect.pageProbe, undefined)
  assert.equal(typeof collect.collectRow, 'function')
})
