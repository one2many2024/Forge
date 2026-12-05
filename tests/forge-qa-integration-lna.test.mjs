// Item 2 of Forge 0.8.0 (Preview QA): the real-browser bypass test, with Chromium's Local
// Network Access checks turned off for the test browser only.
//
// Why this launch arg: with a bypass
// secret set, every preview-origin request (the document included) is answered through
// route.fetch + route.fulfill. A fulfilled document has no remote IP address, so Chromium puts
// it in the PUBLIC address space; the third-party requests go to the network through
// route.continue and land on 127.0.0.1 (LOOPBACK). Local Network Access then blocks every one
// of them before it leaves the browser ("Permission was denied for this request to access the
// `loopback` address space"), so the "other" server never sees /lib.js, /pixel.png or /data and
// a "was requested on the other origin" assertion fails. Without a secret the
// document is served by the network and nothing is blocked. A real preview is public and its
// third parties are public, so production is not affected; only a two-loopback-origin fixture is.
//
// Owner amendment A2 gave tests/forge-qa-integration.test.mjs the same arg; this file is kept
// because it also asserts what that one does not: the off-origin redirect is a first-party HIGH
// finding, and the 404 is recorded exactly once.
//
// The workaround is test-only: main's deps.launchArgs (a test seam) launches Chromium with
// --disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessChecks. Like the frozen file,
// this one skips when Playwright cannot be resolved from the Forge repo (X5); run it with
// NODE_PATH pointing at a node_modules that has playwright.
import { test, after, before } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const HEADER = 'x-vercel-protection-bypass'
const SECRET = 'integration-lna-secret-5e02'
const SHA = '02cf082efa4d195bd57c6ce2d9bb30bb5440c349'
const LNA_OFF = ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessChecks']

const requireFromForge = createRequire(join(ROOT, 'package.json'))
function resolvePlaywright() {
  for (const name of ['@playwright/test', 'playwright']) {
    try { return requireFromForge(name) } catch { /* try the next */ }
  }
  return null
}
const SKIP = resolvePlaywright() ? false : 'Playwright is not resolvable from the Forge repo (zero runtime dependencies; X5).'

const logs = { preview: [], other: [] }
const servers = []
let previewOrigin
let otherOrigin
let cwd
let run

function listen(handler) {
  return new Promise((resolve) => {
    const s = createServer(handler)
    servers.push(s)
    s.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${s.address().port}`))
  })
}

const send = (res, type, body) => { res.setHeader('content-type', type); res.end(body) }
const PNG = Buffer.from('89504e470d0a1a0a', 'hex')

before(async () => {
  if (SKIP) return
  otherOrigin = await listen((req, res) => {
    logs.other.push({ url: req.url, headers: { ...req.headers } })
    res.setHeader('access-control-allow-origin', '*')
    if (req.url.startsWith('/lib.js')) send(res, 'text/javascript', 'window.__third = 1')
    else if (req.url.startsWith('/pixel.png')) send(res, 'image/png', PNG)
    else if (req.url.startsWith('/data')) send(res, 'application/json', '{}')
    else if (req.url.startsWith('/landing')) send(res, 'text/html', '<!doctype html><title>other</title><h1>landed</h1>')
    else { res.statusCode = 404; res.end('nope') }
  })
  previewOrigin = await listen((req, res) => {
    logs.preview.push({ url: req.url, headers: { ...req.headers } })
    if (req.url === '/') {
      send(res, 'text/html', `<!doctype html><html><body><h1>preview</h1>
<script src="/same.js"></script><img src="/same.png"><script src="/missing.js"></script>
<script src="${otherOrigin}/lib.js"></script><img src="${otherOrigin}/pixel.png">
<script>console.error('preview console boom'); fetch('/api/same').catch(() => {}); fetch('${otherOrigin}/data').catch(() => {})</script>
</body></html>`)
    } else if (req.url === '/same.js') send(res, 'text/javascript', 'window.__same = 1')
    else if (req.url === '/same.png') send(res, 'image/png', PNG)
    else if (req.url === '/api/same') send(res, 'application/json', '{}')
    else if (req.url === '/redirect') { res.statusCode = 302; res.setHeader('location', `${otherOrigin}/landing`); res.end() } else { res.statusCode = 404; res.end('missing') }
  })
  cwd = mkdtempSync(join(tmpdir(), 'forge-qa-lna-'))
  mkdirSync(join(cwd, '.a5c', 'forge'), { recursive: true })
  writeFileSync(join(cwd, '.a5c', 'forge.json'), JSON.stringify({ qa: { enabled: true, viewports: ['desktop'] } }))
  const rf = join(cwd, 'qa.routes.json')
  writeFileSync(rf, JSON.stringify({ routes: ['/', '/redirect'], open: [], notCovered: [] }))
  const { main } = await import(pathToFileURL(join(ROOT, 'scripts', 'forge-qa.mjs')).href)
  let stdout = ''
  const code = await main(['run', '--url', previewOrigin, '--routes-file', rf, '--sha', SHA, '--branch', 'feat/lna', '--cwd', cwd], {
    env: { VERCEL_AUTOMATION_BYPASS_SECRET: SECRET },
    resolveModule: (name) => requireFromForge(name),
    launchArgs: LNA_OFF,
    stdout: (s) => { stdout += s },
    stderr: () => {},
  })
  run = { code, out: JSON.parse(stdout.trim().split('\n').pop()), result: JSON.parse(readFileSync(join(cwd, '.a5c', 'forge', 'qa.result.json'), 'utf8')) }
})

after(async () => {
  for (const s of servers) await new Promise((r) => s.close(r))
  if (cwd) rmSync(cwd, { recursive: true, force: true })
})

const has = (log, p) => log.filter((e) => e.url.startsWith(p))

test('R9: (LNA off) same-origin subresources receive the header; the third-party script, image and fetch are requested and never do', { skip: SKIP }, () => {
  assert.equal(run.code, 0)
  assert.equal(run.out.status, 'ran', JSON.stringify(run.out))
  for (const p of ['/same.js', '/same.png', '/api/same']) {
    const hits = has(logs.preview, p)
    assert.ok(hits.length > 0, `${p} was requested`)
    for (const h of hits) assert.equal(h.headers[HEADER], SECRET, `${p} must carry the bypass header`)
  }
  for (const p of ['/lib.js', '/pixel.png', '/data']) assert.ok(has(logs.other, p).length > 0, `${p} was requested on the other origin`)
  for (const e of logs.other) assert.equal(e.headers[HEADER], undefined, `${e.url} must not receive the header`)
  assert.ok(!JSON.stringify(logs.other).includes(SECRET))
})

test('R9: (LNA off) a preview → other-origin redirect never carries the header and the row fails as off-origin', { skip: SKIP }, () => {
  assert.ok(has(logs.preview, '/redirect').length > 0)
  for (const e of has(logs.other, '/landing')) assert.equal(e.headers[HEADER], undefined)
  const row = run.result.rows.find((r) => r.route === '/redirect')
  const f = row.findings.find((x) => /left the preview origin/.test(x.message))
  assert.ok(f, JSON.stringify(row.findings))
  assert.equal(f.severity, 'HIGH')
  assert.equal(f.thirdParty, false)
})

test('R9: (LNA off) the console error and the 404 are recorded once each, first-party; the secret is nowhere in the result', { skip: SKIP }, () => {
  const root = run.result.rows.find((r) => r.route === '/')
  assert.ok(root.findings.some((f) => f.type === 'console-error' && f.message.includes('preview console boom') && f.origin === previewOrigin))
  assert.equal(root.findings.filter((f) => f.message.includes('/missing.js')).length, 1, JSON.stringify(root.findings.map((f) => f.message)))
  assert.ok(!JSON.stringify(run.result).includes(SECRET))
})
