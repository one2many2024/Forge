// Item 2 of Forge 0.8.0 (Preview QA): real-browser integration test of the origin-scoped bypass.
//
// Two local origins (127.0.0.1:<p1> is the "preview", 127.0.0.1:<p2> is "other"), each logging
// the headers it receives. The preview page has a console error, a 404 request, same-origin
// subresources, third-party script/image/fetch against the other origin, and a redirect that
// leaves the preview origin. Asserts: findings are recorded with origins; same-origin
// subresources receive x-vercel-protection-bypass; the other origin NEVER receives it, including
// across the redirect.
//
// Playwright is NOT resolvable from the Forge repo (Forge has zero dependencies, X5), so this
// whole file skips here with a reason. The assertions are real and run wherever Playwright is
// installed next to this repo.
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
const SECRET = 'integration-secret-7d41'
const SHA = '02cf082efa4d195bd57c6ce2d9bb30bb5440c349'
// Owner amendment A2: test-only, through main's deps.launchArgs seam. A fulfilled preview document
// is in Chromium's public address space, so Local Network Access would block the third-party
// requests to the second 127.0.0.1 origin before they leave the browser. Production is unaffected.
const LNA_OFF = ['--disable-features=LocalNetworkAccessChecks,PrivateNetworkAccessChecks']

const requireFromForge = createRequire(join(ROOT, 'package.json'))
function resolvePlaywright() {
  for (const name of ['@playwright/test', 'playwright']) {
    try { return requireFromForge(name) } catch { /* try the next */ }
  }
  return null
}
const playwright = resolvePlaywright()
const SKIP = playwright ? false : 'Playwright is not resolvable from the Forge repo (zero runtime dependencies; X5). Run where @playwright/test or playwright is installed.'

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
    s.listen(0, '127.0.0.1', () => resolve({ s, origin: `http://127.0.0.1:${s.address().port}` }))
  })
}

before(async () => {
  if (SKIP) return
  const other = await listen((req, res) => {
    logs.other.push({ url: req.url, headers: { ...req.headers } })
    res.setHeader('access-control-allow-origin', '*')
    if (req.url.startsWith('/lib.js')) { res.setHeader('content-type', 'text/javascript'); res.end('window.__third = 1') } else if (req.url.startsWith('/pixel.png')) { res.setHeader('content-type', 'image/png'); res.end(Buffer.from('89504e470d0a1a0a', 'hex')) } else if (req.url.startsWith('/data')) { res.setHeader('content-type', 'application/json'); res.end('{}') } else if (req.url.startsWith('/landing')) { res.setHeader('content-type', 'text/html'); res.end('<!doctype html><title>other</title><h1>landed on the other origin</h1>') } else { res.statusCode = 404; res.end('nope') }
  })
  otherOrigin = other.origin
  const preview = await listen((req, res) => {
    logs.preview.push({ url: req.url, headers: { ...req.headers } })
    if (req.url === '/') {
      res.setHeader('content-type', 'text/html')
      res.end(`<!doctype html><html><body><h1>preview</h1>
<script src="/same.js"></script>
<img src="/same.png">
<script src="/missing.js"></script>
<script src="${otherOrigin}/lib.js"></script>
<img src="${otherOrigin}/pixel.png">
<script>
  console.error('preview console boom')
  fetch('/api/same').catch(() => {})
  fetch('${otherOrigin}/data').catch(() => {})
</script></body></html>`)
    } else if (req.url === '/same.js') { res.setHeader('content-type', 'text/javascript'); res.end('window.__same = 1') } else if (req.url === '/same.png') { res.setHeader('content-type', 'image/png'); res.end(Buffer.from('89504e470d0a1a0a', 'hex')) } else if (req.url === '/api/same') { res.setHeader('content-type', 'application/json'); res.end('{}') } else if (req.url === '/redirect') { res.statusCode = 302; res.setHeader('location', `${otherOrigin}/landing`); res.end() } else { res.statusCode = 404; res.end('missing') }
  })
  previewOrigin = preview.origin

  cwd = mkdtempSync(join(tmpdir(), 'forge-qa-int-'))
  mkdirSync(join(cwd, '.a5c', 'forge'), { recursive: true })
  writeFileSync(join(cwd, '.a5c', 'forge.json'), JSON.stringify({ qa: { enabled: true, viewports: ['desktop'], routes: ['/', '/redirect'] } }))
  const rf = join(cwd, 'qa.routes.json')
  writeFileSync(rf, JSON.stringify({ routes: ['/', '/redirect'], open: [], notCovered: [] }))
  const { main } = await import(pathToFileURL(join(ROOT, 'scripts', 'forge-qa.mjs')).href)
  let stdout = ''
  const code = await main(['run', '--url', previewOrigin, '--routes-file', rf, '--sha', SHA, '--branch', 'feat/int', '--cwd', cwd], {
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

test('R9: same-origin subresources receive x-vercel-protection-bypass', { skip: SKIP }, () => {
  assert.equal(run.code, 0)
  for (const p of ['/same.js', '/same.png', '/api/same']) {
    const hits = has(logs.preview, p)
    assert.ok(hits.length > 0, `${p} was requested`)
    for (const h of hits) assert.equal(h.headers[HEADER], SECRET, `${p} must carry the bypass header`)
  }
})

test('R9: the third-party script, image and fetch never receive the header', { skip: SKIP }, () => {
  for (const p of ['/lib.js', '/pixel.png', '/data']) assert.ok(has(logs.other, p).length > 0, `${p} was requested on the other origin`)
  for (const e of logs.other) {
    assert.equal(e.headers[HEADER], undefined, `${e.url} on the other origin must not receive the header`)
    assert.ok(!JSON.stringify(e.headers).includes(SECRET), `${e.url} must not leak the secret in any header`)
  }
})

test('R9: a preview → other-origin redirect never carries the header (whether the landing page is reached is recorded, not asserted)', { skip: SKIP }, () => {
  assert.ok(has(logs.preview, '/redirect').length > 0)
  const landed = has(logs.other, '/landing')
  // Design 6: Chromium following a route.fulfill 3xx is the open question this test answers.
  console.log(`# redirect landing reached on the other origin: ${landed.length > 0}`)
  for (const e of landed) assert.equal(e.headers[HEADER], undefined)
  assert.ok(!JSON.stringify(logs.other).includes(SECRET))
})

test('R13: findings are recorded for the console error and the 404 request, with origins', { skip: SKIP }, () => {
  assert.equal(run.out.status, 'ran')
  const root = run.result.rows.find((r) => r.route === '/')
  const types = root.findings.map((f) => `${f.type}|${f.origin}`)
  assert.ok(root.findings.some((f) => f.type === 'console-error' && f.message.includes('preview console boom') && f.origin === previewOrigin))
  assert.ok(root.findings.some((f) => f.type === 'request-failed' && f.message.includes('/missing.js') && f.origin === previewOrigin), types.join(', '))
  assert.ok(!JSON.stringify(run.result).includes(SECRET))
})
