// Review findings for item 1 of Forge 0.8.0 (scripts/forge-qa.mjs config + resolve).
// Each test pins one confirmed finding: the skip-result write contract, environment_url and
// creator validation, the Q2 fall-through to template + shaProbe, the diagnostics carried in
// skip reasons, and the LOW items (SHA case, flag types, secret trimming, scrubber forms).
// Zero dependencies, no network: gh, fetch, fs, clock and sleep are fakes.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(ROOT, 'scripts', 'forge-qa.mjs')
const FIXTURE = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'qa', 'gh-deployments.json'), 'utf8'))

const SHA = '02cf082efa4d195bd57c6ce2d9bb30bb5440c349'
const SHA7 = SHA.slice(0, 7)
const OTHER_SHA = '1111111efa4d195bd57c6ce2d9bb30bb5440c349'
const DEPLOY_ID = String(FIXTURE.deployments[0].id)
const DEPLOY_URL = 'https://myapp-1hlb29aad-acme.vercel.app'
const TEMPLATE = 'https://myapp-git-{branch}-acme.vercel.app'
const ALIAS = 'https://myapp-git-feat-x-acme.vercel.app'
const PROBE = { path: '/api/version', field: 'sha' }
const RESULT_REL = join('.a5c', 'forge', 'qa.result.json')

let loaded
async function qa() { return (loaded ??= await import(pathToFileURL(SCRIPT).href)) }
const clone = (v) => structuredClone(v)

// ── fakes ───────────────────────────────────────────────────────────────────
function makeClock(start = 1_000_000) {
  let t = start
  const sleeps = []
  return { start, sleeps, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms } }
}

// opts.deployments: what both deployment lists return; opts.statuses(id): rows for a deployment,
// or { fail: { code, stderr } } to fail that call; opts.fail: every call fails with opts.fail.
function makeGh(opts = {}) {
  const calls = []
  const gh = async (args) => {
    calls.push(args)
    const line = args.join(' ')
    if (opts.fail) return { code: opts.fail.code ?? 1, stdout: '', stderr: opts.fail.stderr ?? 'gh: no GitHub remote' }
    const st = line.match(/deployments\/(\d+)\/statuses/)
    if (st) {
      const rows = opts.statuses ? opts.statuses(st[1]) : FIXTURE.statuses[st[1]]
      if (rows && rows.fail) return { code: rows.fail.code, stdout: '', stderr: rows.fail.stderr }
      return { code: 0, stdout: JSON.stringify(rows ?? []), stderr: '' }
    }
    if (/deployments\?/.test(line)) return { code: 0, stdout: JSON.stringify(opts.deployments ?? FIXTURE.deployments), stderr: '' }
    return { code: 1, stdout: '', stderr: `unexpected gh call: ${line}` }
  }
  return { gh, calls }
}

function makeFetch(handler) {
  const calls = []
  const fetch = async (url, init = {}) => {
    const headers = {}
    for (const [k, v] of Object.entries(init.headers ?? {})) headers[k.toLowerCase()] = v
    calls.push({ url: String(url), headers, redirect: init.redirect })
    return handler(String(url), headers)
  }
  return { fetch, calls }
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function cfgOf(extra = {}) {
  const { readQaConfig } = await qa()
  const r = readQaConfig({ qa: { enabled: true, ...extra } })
  assert.equal(r.enabled, true, JSON.stringify(r.warnings))
  return r.qa
}

async function resolveWith({ cfg = {}, gh, fetch, clock = makeClock(), secret = '', sha = SHA, branch = 'feat/x' } = {}) {
  const { resolvePreview } = await qa()
  return resolvePreview(
    { cfg: await cfgOf(cfg), sha, branch, secret },
    {
      gh: gh ?? makeGh().gh,
      fetch: fetch ?? (async () => { throw new Error('fetch must not be called') }),
      now: clock.now,
      sleep: clock.sleep,
    },
  )
}

const statusesWith = (rows) => (id) => (id === DEPLOY_ID ? rows : [])
const successStatus = () => clone(FIXTURE.statuses[DEPLOY_ID][0])

const tmpDirs = []
function tmpRepo(forgeJson) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-qa-review-'))
  tmpDirs.push(dir)
  mkdirSync(join(dir, '.a5c'), { recursive: true })
  writeFileSync(join(dir, '.a5c', 'forge.json'), JSON.stringify(forgeJson))
  return dir
}
after(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }) })

function staleRan(dir) {
  mkdirSync(join(dir, '.a5c', 'forge'), { recursive: true })
  writeFileSync(join(dir, RESULT_REL), JSON.stringify({ schema: 1, status: 'ran', rows: [{ route: '/' }] }))
}

// Runs main in-process with fakes; returns { code, out (last JSON line), stderr }.
async function runMain(argv, deps = {}) {
  const { main } = await qa()
  const lines = []
  let stderr = ''
  const clock = makeClock()
  const code = await main(argv, {
    env: {},
    gh: makeGh({ fail: {} }).gh,
    git: () => ({ code: 1, stdout: '' }),
    fetch: async () => { throw new Error('fetch must not be called') },
    now: clock.now,
    sleep: clock.sleep,
    stdout: (s) => lines.push(s),
    stderr: (s) => { stderr += s },
    ...deps,
  })
  const last = lines.join('').trim().split('\n').filter(Boolean).pop()
  return { code, out: last ? JSON.parse(last) : undefined, stderr }
}

// ── HIGH: every skip of an enabled config writes qa.result.json ─────────────
test('R4: main catch path writes a skipped qa.result.json over a stale "ran" result', async () => {
  const dir = tmpRepo({ qa: { enabled: true } })
  staleRan(dir)
  const r = await runMain(['resolve', '--cwd', dir, '--branch', 'feat/x'], { git: () => { throw new Error('git exploded') } })
  assert.equal(r.code, 0)
  assert.equal(r.out.skipped, true)
  assert.match(r.out.reason, /forge-qa resolve failed: git exploded/)
  const res = JSON.parse(readFileSync(join(dir, RESULT_REL), 'utf8'))
  assert.equal(res.status, 'skipped', 'a stale ran result must never survive a skip')
  assert.match(res.reason, /git exploded/)
})

test('R4: a failed result write removes the stale file and says so in the emitted reason', async () => {
  const dir = tmpRepo({ qa: { enabled: true, fromGithubDeployments: false } })
  staleRan(dir)
  const removed = []
  const fs = {
    writeFileSync: () => { const e = new Error('permission denied'); e.code = 'EACCES'; throw e },
    rmSync: (p, o) => { removed.push(p); rmSync(p, o) },
  }
  const r = await runMain(['resolve', '--cwd', dir, '--sha', SHA, '--branch', 'feat/x'], { fs })
  assert.equal(r.code, 0)
  assert.equal(r.out.reason, 'enabled but no preview URL source; result file not written: EACCES')
  assert.ok(removed.some((p) => p.endsWith('qa.result.json')), 'the stale file must be removed')
  assert.equal(existsSync(join(dir, RESULT_REL)), false, 'no stale result may remain')
  assert.match(r.stderr, /could not write/)
})

test('R4: the main catch path also reports a failed write in the reason', async () => {
  const dir = tmpRepo({ qa: { enabled: true } })
  const fs = { writeFileSync: () => { const e = new Error('read-only'); e.code = 'EROFS'; throw e } }
  const r = await runMain(['resolve', '--cwd', dir], { git: () => { throw new Error('boom') }, fs })
  assert.match(r.out.reason, /forge-qa resolve failed: boom; result file not written: EROFS$/)
})

// ── MEDIUM security: environment_url validation and deployment creators ─────
test('R10: an http://attacker.example environment_url is rejected and never becomes the preview', async () => {
  for (const bad of ['http://attacker.example', 'pending', 'ftp://x.test', 'javascript:alert(1)', 'myapp.vercel.app', 'https://user:pw@x.vercel.app']) {
    const status = { ...successStatus(), environment_url: bad }
    const r = await resolveWith({ cfg: { waitSeconds: 0 }, gh: makeGh({ statuses: statusesWith([status]) }).gh })
    assert.equal(r.skipped, true, `environment_url ${bad} must not be used`)
    assert.equal(r.url, undefined)
  }
  const local = { ...successStatus(), environment_url: 'http://localhost:3000' }
  const ok = await resolveWith({ gh: makeGh({ statuses: statusesWith([local]) }).gh })
  assert.equal(ok.url, 'http://localhost:3000', 'http is allowed for localhost')
})

test('R10: a status or deployment from another creator is rejected under the default deploymentCreators', async () => {
  const foreign = { ...successStatus(), creator: { login: 'evil-app[bot]', id: 1, type: 'Bot' } }
  const r1 = await resolveWith({ cfg: { waitSeconds: 0 }, gh: makeGh({ statuses: statusesWith([foreign]) }).gh })
  assert.equal(r1.skipped, true)
  assert.equal(r1.url, undefined)

  const dep = clone(FIXTURE.deployments[0])
  dep.creator = { login: 'mallory', id: 2, type: 'User' }
  const r2 = await resolveWith({ cfg: { waitSeconds: 0 }, gh: makeGh({ deployments: [dep] }).gh })
  assert.equal(r2.skipped, true)
  assert.equal(r2.url, undefined)
})

test('R10: deploymentCreators [] disables the creator filter', async () => {
  const foreign = { ...successStatus(), creator: { login: 'other-ci[bot]', id: 3, type: 'Bot' } }
  const r = await resolveWith({ cfg: { deploymentCreators: [] }, gh: makeGh({ statuses: statusesWith([foreign]) }).gh })
  assert.equal(r.url, DEPLOY_URL)
  const listed = await resolveWith({ cfg: { deploymentCreators: ['other-ci[bot]'] }, gh: makeGh({ statuses: statusesWith([foreign]) }).gh })
  assert.equal(listed.url, undefined, 'vercel[bot] deployment is not created by other-ci[bot]')
})

test('R10: readQaConfig reads deploymentCreators (default vercel[bot]; invalid warns and keeps the default)', async () => {
  const { readQaConfig } = await qa()
  assert.deepEqual(readQaConfig({ qa: { enabled: true } }).qa.deploymentCreators, ['vercel[bot]'])
  const kept = readQaConfig({ qa: { enabled: true, deploymentCreators: ['vercel[bot]', 'my-ci'] } })
  assert.deepEqual(kept.qa.deploymentCreators, ['vercel[bot]', 'my-ci'])
  assert.deepEqual(kept.warnings, [])
  assert.deepEqual(readQaConfig({ qa: { enabled: true, deploymentCreators: [] } }).qa.deploymentCreators, [])
  for (const bad of ['vercel[bot]', [42], [''], ['has space']]) {
    const r = readQaConfig({ qa: { enabled: true, deploymentCreators: bad } })
    assert.deepEqual(r.qa.deploymentCreators, ['vercel[bot]'], `${JSON.stringify(bad)} must not disable the filter`)
    assert.ok(r.warnings.some((w) => /deploymentCreators/.test(w)), `${JSON.stringify(bad)} must warn`)
  }
})

// ── MEDIUM: Q2 fall-through when GitHub never shows the head-SHA deployment ─
test('R10: gh reachable but no head-SHA deployment before the timeout falls through to template + shaProbe', async () => {
  const clock = makeClock()
  const g = makeGh({ deployments: [] })
  const f = makeFetch(() => json({ sha: SHA }))
  const r = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE, waitSeconds: 60 }, gh: g.gh, fetch: f.fetch, clock })
  assert.equal(r.source, 'template+probe')
  assert.equal(r.url.replace(/\/$/, ''), ALIAS)
  assert.ok(g.calls.length >= 2, 'GitHub is polled first')
  assert.ok(clock.now() - clock.start <= 60_000, 'one shared deadline, not two')
})

test('R10: a pending deployment that never finishes also falls through to the probe', async () => {
  const pending = clone(FIXTURE.statuses[DEPLOY_ID][1])
  const f = makeFetch(() => json({ sha: SHA }))
  const r = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE, waitSeconds: 0 }, gh: makeGh({ statuses: statusesWith([pending]) }).gh, fetch: f.fetch })
  assert.equal(r.source, 'template+probe')
})

// ── MEDIUM diagnostics ──────────────────────────────────────────────────────
test('R4: an unreachable GitHub is named in the skip detail with exit code and first stderr line, scrubbed', async () => {
  const secret = 'gh-leak-secret-9'
  const gh = makeGh({ fail: { code: 4, stderr: `gh: To get started, run: gh auth login ${secret}\nsecond line` } }).gh
  const r = await resolveWith({ gh, secret })
  assert.equal(r.skipped, true)
  assert.match(r.detail, /GitHub not queryable: exit 4: gh: To get started, run: gh auth login/)
  assert.ok(!r.detail.includes('second line'), 'only the first stderr line')
  assert.ok(!JSON.stringify(r).includes(secret), 'stderr is scrubbed')
})

test('R4: failed statuses fetches are reported as "deployment statuses unreadable"', async () => {
  const gh = makeGh({ statuses: () => ({ fail: { code: 1, stderr: 'gh: HTTP 502: Bad Gateway' } }) }).gh
  const r = await resolveWith({ cfg: { waitSeconds: 0 }, gh })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /URL never ready within 0s/)
  assert.match(r.detail, /deployment statuses unreadable: exit 1: gh: HTTP 502: Bad Gateway/)
})

test('R4: a probe timeout says what the probe last saw (sha7, HTTP status or error)', async () => {
  const cases = [
    [() => json({ sha: OTHER_SHA }), /probe last saw 1111111/],
    [() => new Response('nope', { status: 404 }), /probe last saw HTTP 404/],
    [() => { throw new Error('ECONNREFUSED') }, /probe last saw .*ECONNREFUSED/],
  ]
  for (const [handler, re] of cases) {
    const f = makeFetch(handler)
    const r = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE, waitSeconds: 0 }, gh: makeGh({ fail: {} }).gh, fetch: f.fetch })
    assert.equal(r.reason, `cannot confirm preview is built from ${SHA7}`)
    assert.match(r.detail, re)
    assert.match(r.detail, /GitHub not queryable/)
  }
})

test('R4: a probe 3xx to another origin is "preview is protected" at once; a same-origin 3xx keeps polling', async () => {
  const sso = makeFetch(() => new Response(null, { status: 307, headers: { location: 'https://vercel.com/sso-api?url=x' } }))
  const r = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE, waitSeconds: 60 }, gh: makeGh({ fail: {} }).gh, fetch: sso.fetch })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /preview is protected/)
  assert.equal(sso.calls.length, 1, 'skips at once, no polling')

  const same = makeFetch(() => new Response(null, { status: 308, headers: { location: `${ALIAS}/api/version/` } }))
  const r2 = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE, waitSeconds: 30 }, gh: makeGh({ fail: {} }).gh, fetch: same.fetch })
  assert.equal(r2.reason, `cannot confirm preview is built from ${SHA7}`)
  assert.ok(same.calls.length >= 2)
  assert.match(r2.detail, /probe last saw HTTP 308/)
})

test('R4: the CLI folds the detail into the emitted and written reason', async () => {
  const dir = tmpRepo({ qa: { enabled: true } })
  const r = await runMain(['resolve', '--cwd', dir, '--sha', SHA, '--branch', 'feat/x'])
  assert.match(r.out.reason, /^cannot confirm preview is built from 02cf082 \(GitHub not queryable: exit 1: gh: no GitHub remote\)$/)
  const res = JSON.parse(readFileSync(join(dir, RESULT_REL), 'utf8'))
  assert.equal(res.reason, r.out.reason)
})

// ── LOWs ────────────────────────────────────────────────────────────────────
test('R10: an upper-case head SHA is lowercased after validation and still matches the deployment', async () => {
  const r = await resolveWith({ sha: SHA.toUpperCase() })
  assert.equal(r.sha, SHA)
  assert.equal(r.url, DEPLOY_URL)
})

test('R10: a flag given without a value is treated as absent (falls back to git)', async () => {
  const dir = tmpRepo({ qa: { enabled: true, fromGithubDeployments: false } })
  const git = (args) => ({ code: 0, stdout: args.includes('--abbrev-ref') ? 'feat/from-git\n' : `${SHA}\n` })
  const r = await runMain(['resolve', '--cwd', dir, '--sha', '--branch'], { git })
  assert.equal(r.out.sha, SHA)
  const res = JSON.parse(readFileSync(join(dir, RESULT_REL), 'utf8'))
  assert.equal(res.branch, 'feat/from-git')
})

test('R5: the bypass secret is trimmed once and the trimmed value is both sent and scrubbed', async () => {
  const dir = tmpRepo({ qa: { enabled: true, previewUrl: TEMPLATE, shaProbe: PROBE, waitSeconds: 0 } })
  const f = makeFetch(() => json({ sha: OTHER_SHA, echo: 'trim-me-77' }))
  const r = await runMain(['resolve', '--cwd', dir, '--sha', SHA, '--branch', 'feat/trim-me-77'], {
    env: { VERCEL_AUTOMATION_BYPASS_SECRET: '  trim-me-77 \n' }, fetch: f.fetch,
  })
  assert.equal(f.calls[0].headers['x-vercel-protection-bypass'], 'trim-me-77')
  assert.ok(!JSON.stringify(r.out).includes('trim-me-77'), JSON.stringify(r.out))
  assert.ok(!readFileSync(join(dir, RESULT_REL), 'utf8').includes('trim-me-77'))
})

test('R5: the scrubber removes lowercase percent-hex and URLSearchParams (+) forms', async () => {
  const { makeScrubber } = await qa()
  const secret = 'a b&c/d?e=f'
  const scrub = makeScrubber(secret)
  const plus = new URLSearchParams({ k: secret }).toString().slice(2)
  const lower = (s) => s.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase())
  for (const variant of [plus, lower(encodeURIComponent(secret)), lower(encodeURI(secret)), lower(plus)]) {
    const out = scrub(`https://x.test/p?token=${variant}&ok=1`)
    assert.ok(!out.includes(variant), `variant ${variant} leaked: ${out}`)
    assert.ok(out.includes('[redacted]'))
  }
  assert.equal(makeScrubber('  padded  ')('x padded y'), 'x [redacted] y', 'the scrubber trims too')
})

test('R5: the probe never follows redirects (redirect: "manual")', async () => {
  const f = makeFetch(() => json({ sha: SHA }))
  await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE }, gh: makeGh({ fail: {} }).gh, fetch: f.fetch, secret: 's' })
  assert.ok(f.calls.length >= 1)
  for (const c of f.calls) assert.equal(c.redirect, 'manual')
})

test('R10: README states the exit codes and documents qa.deploymentCreators', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')
  assert.match(readme, /config and resolve always exit 0; an unknown subcommand exits 2/)
  assert.match(readme, /deploymentCreators/)
})

test('R10: an unknown subcommand exits 2', async () => {
  const dir = tmpRepo({ qa: { enabled: true } })
  const r = await runMain(['bogus', '--cwd', dir])
  assert.equal(r.code, 2)
})
