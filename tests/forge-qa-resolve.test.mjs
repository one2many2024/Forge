// Item 1 of Forge 0.8.0 (Preview QA): config reader, slugs, template expansion,
// resolvePreview() with injected gh/clock/sleep/fetch, the scrubber, and the
// `config` / `resolve` CLI subcommands of scripts/forge-qa.mjs. Zero dependencies,
// no network: gh, fetch, clock and sleep are all fakes.
//
// Written from the approved design note (contracts only), before the implementation.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(ROOT, 'scripts', 'forge-qa.mjs')
const FIXTURE = JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'qa', 'gh-deployments.json'), 'utf8'))

const SHA = '02cf082efa4d195bd57c6ce2d9bb30bb5440c349'
const SHA7 = SHA.slice(0, 7)
const OTHER_SHA = '1111111efa4d195bd57c6ce2d9bb30bb5440c349'
const OTHER7 = OTHER_SHA.slice(0, 7)
const DEPLOY_URL = 'https://myapp-1hlb29aad-acme.vercel.app'
const TEMPLATE = 'https://myapp-git-{branch}-acme.vercel.app'
const INTERVAL = 15000

let loaded
async function qa() { return (loaded ??= await import(pathToFileURL(SCRIPT).href)) }

const clone = (v) => structuredClone(v)

// ── fakes ───────────────────────────────────────────────────────────────────
function makeClock(start = 1_000_000) {
  let t = start
  const sleeps = []
  return { start, sleeps, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms } }
}

// gh fake. opts.deployments / opts.bySha: what the sha-filtered list returns;
// opts.all: what the unfiltered classification call returns;
// opts.statuses(id, attempt): statuses for a deployment, attempt = sha-filtered calls so far.
function makeGh(opts = {}) {
  const calls = []
  let attempts = 0
  const gh = async (args) => {
    calls.push(args)
    const line = args.join(' ')
    if (opts.fail) return { code: 1, stdout: '', stderr: 'gh: no GitHub remote' }
    const st = line.match(/deployments\/(\d+)\/statuses/)
    if (st) {
      const rows = opts.statuses ? opts.statuses(st[1], attempts) : FIXTURE.statuses[st[1]]
      return { code: 0, stdout: JSON.stringify(rows ?? []), stderr: '' }
    }
    if (/deployments\?[^ ]*sha=/.test(line)) {
      attempts++
      return { code: 0, stdout: JSON.stringify(opts.bySha ?? opts.deployments ?? FIXTURE.deployments), stderr: '' }
    }
    if (/deployments\?/.test(line)) {
      return { code: 0, stdout: JSON.stringify(opts.all ?? opts.deployments ?? FIXTURE.deployments), stderr: '' }
    }
    return { code: 1, stdout: '', stderr: `unexpected gh call: ${line}` }
  }
  return { gh, calls, shaListCalls: () => attempts }
}

function makeFetch(handler) {
  const calls = []
  const fetch = async (url, init = {}) => {
    const headers = {}
    const h = init.headers
    if (h && typeof h.forEach === 'function') h.forEach((v, k) => { headers[k.toLowerCase()] = v })
    else for (const [k, v] of Object.entries(h ?? {})) headers[k.toLowerCase()] = v
    calls.push({ url: String(url), headers })
    return handler(String(url), headers)
  }
  return { fetch, calls }
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

async function cfgOf(extra = {}) {
  const { readQaConfig } = await qa()
  const r = readQaConfig({ qa: { enabled: true, ...extra } })
  assert.equal(r.enabled, true, `config should be enabled: ${JSON.stringify(r.warnings)}`)
  return r.qa
}

async function resolveWith({ cfg = {}, gh, fetch, clock = makeClock(), secret = '', branch = 'feat/x' } = {}) {
  const { resolvePreview } = await qa()
  const c = await cfgOf(cfg)
  return resolvePreview(
    { cfg: c, sha: SHA, branch, secret },
    {
      gh: gh ?? makeGh().gh,
      fetch: fetch ?? (async () => { throw new Error('fetch must not be called') }),
      now: clock.now,
      sleep: clock.sleep,
    },
  )
}

// deployment fixture variants
const withStatuses = (statuses) => (id) => (id === String(FIXTURE.deployments[0].id) ? statuses : [])
const successStatus = () => clone(FIXTURE.statuses['8294684209'][0])
const inProgressStatus = () => clone(FIXTURE.statuses['8294684209'][1])

// temp dirs for CLI tests
const tmpDirs = []
function tmpRepo(forgeJson) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-qa-'))
  tmpDirs.push(dir)
  if (forgeJson !== undefined) {
    mkdirSync(join(dir, '.a5c'), { recursive: true })
    writeFileSync(join(dir, '.a5c', 'forge.json'), typeof forgeJson === 'string' ? forgeJson : JSON.stringify(forgeJson))
  }
  return dir
}
after(() => { for (const d of tmpDirs) rmSync(d, { recursive: true, force: true }) })

function cli(args, { env = {}, timeout = 30000 } = {}) {
  const base = { ...process.env }
  delete base.VERCEL_AUTOMATION_BYPASS_SECRET
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...base, ...env }, timeout })
  return { code: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}
const parseLine = (stdout) => JSON.parse(stdout.trim().split('\n').filter(Boolean).pop())

// ── config reader ───────────────────────────────────────────────────────────
test('R10: readQaConfig is disabled when qa is missing, enabled is "true" (string) or false; a string warns', async () => {
  const { readQaConfig } = await qa()
  for (const input of [undefined, null, {}, { qa: {} }, { qa: { enabled: false } }]) {
    const r = readQaConfig(input)
    assert.equal(r.enabled, false, JSON.stringify(input))
    assert.deepEqual(r.warnings, [], `no warning expected for ${JSON.stringify(input)}`)
  }
  const s = readQaConfig({ qa: { enabled: 'true' } })
  assert.equal(s.enabled, false)
  assert.ok(s.warnings.some((w) => /enabled/.test(w)), 'a non-boolean enabled must warn')
  assert.equal(readQaConfig({ qa: { enabled: 1 } }).enabled, false)
  assert.equal(readQaConfig({ qa: { enabled: true } }).enabled, true)
})

test('R10: readQaConfig applies the documented defaults when enabled', async () => {
  const { readQaConfig } = await qa()
  const r = readQaConfig({ qa: { enabled: true } })
  assert.equal(r.enabled, true)
  assert.deepEqual(r.warnings, [])
  assert.equal(r.qa.environment, 'Preview')
  assert.equal(r.qa.waitSeconds, 600)
  assert.equal(r.qa.runTimeoutSeconds, 300)
  assert.deepEqual(r.qa.routes, ['/'])
  assert.deepEqual(r.qa.viewports, ['desktop', 'mobile'])
  assert.equal(r.qa.maxScreenshots, 12)
  assert.equal(r.qa.strictThirdParty, false)
  assert.equal(r.qa.fromGithubDeployments, true)
  assert.equal(r.qa.previewUrl, null)
  assert.equal(r.qa.shaProbe, null)
  assert.deepEqual(r.qa.ignoreRequests, [])
  assert.deepEqual(r.qa.ignore, [])
})

test('R10: readQaConfig valid values are kept (strictThirdParty, ignore, ignoreRequests, routes, viewports, limits)', async () => {
  const { readQaConfig } = await qa()
  const r = readQaConfig({
    qa: {
      enabled: true, previewUrl: 'https://myapp-git-{branch}-team.vercel.app', fromGithubDeployments: false,
      environment: 'Staging', waitSeconds: 30, runTimeoutSeconds: 90, routes: ['/', '/settings'], viewports: ['mobile'],
      ignoreRequests: ['/_vercel/insights'], ignore: ['https://cdn.example.com', '/ResizeObserver/i', 'plain text'],
      strictThirdParty: true, maxScreenshots: 3,
    },
  })
  assert.deepEqual(r.warnings, [])
  assert.equal(r.qa.previewUrl, 'https://myapp-git-{branch}-team.vercel.app')
  assert.equal(r.qa.fromGithubDeployments, false)
  assert.equal(r.qa.environment, 'Staging')
  assert.equal(r.qa.waitSeconds, 30)
  assert.equal(r.qa.runTimeoutSeconds, 90)
  assert.deepEqual(r.qa.routes, ['/', '/settings'])
  assert.deepEqual(r.qa.viewports, ['mobile'])
  assert.deepEqual(r.qa.ignoreRequests, ['/_vercel/insights'])
  assert.deepEqual(r.qa.ignore, ['https://cdn.example.com', '/ResizeObserver/i', 'plain text'])
  assert.equal(r.qa.strictThirdParty, true)
  assert.equal(r.qa.maxScreenshots, 3)
  const local = readQaConfig({ qa: { enabled: true, previewUrl: 'http://localhost:3000' } })
  assert.equal(local.qa.previewUrl, 'http://localhost:3000')
  const loop = readQaConfig({ qa: { enabled: true, previewUrl: 'http://127.0.0.1:4000/x' } })
  assert.equal(loop.qa.previewUrl, 'http://127.0.0.1:4000/x')
})

test('R10: readQaConfig invalid values warn and fall back to the default; unknown keys warn', async () => {
  const { readQaConfig } = await qa()
  const warns = (qaObj) => readQaConfig({ qa: { enabled: true, ...qaObj } })

  let r = warns({ waitSeconds: 5000 })
  assert.equal(r.qa.waitSeconds, 600)
  assert.ok(r.warnings.some((w) => /waitSeconds/.test(w)))
  r = warns({ waitSeconds: -1 })
  assert.equal(r.qa.waitSeconds, 600)
  r = warns({ waitSeconds: 'soon' })
  assert.equal(r.qa.waitSeconds, 600)
  assert.ok(r.warnings.some((w) => /waitSeconds/.test(w)))
  assert.equal(warns({ waitSeconds: 0 }).qa.waitSeconds, 0, '0 is a legal waitSeconds (one attempt)')

  r = warns({ runTimeoutSeconds: 5 })
  assert.equal(r.qa.runTimeoutSeconds, 300)
  assert.ok(r.warnings.some((w) => /runTimeoutSeconds/.test(w)))

  r = warns({ maxScreenshots: 101 })
  assert.equal(r.qa.maxScreenshots, 12)
  assert.ok(r.warnings.some((w) => /maxScreenshots/.test(w)))

  r = warns({ viewports: ['desktop', 'tablet'] })
  assert.deepEqual(r.qa.viewports, ['desktop'])
  assert.ok(r.warnings.some((w) => /tablet/.test(w)))
  r = warns({ viewports: [] })
  assert.deepEqual(r.qa.viewports, ['desktop', 'mobile'], 'an empty viewport list falls back to the defaults')

  r = warns({ routes: ['/ok', 'nope', '/a?b=1', '/x#y', '/../etc'] })
  assert.deepEqual(r.qa.routes, ['/ok'])
  assert.ok(r.warnings.length >= 1)

  for (const bad of ['ftp://x.test', 'http://example.com', 'myapp.vercel.app', 'https://x-{branch}-{branch}.vercel.app', 'https://x-{foo}.vercel.app']) {
    r = warns({ previewUrl: bad })
    assert.equal(r.qa.previewUrl, null, `previewUrl ${bad} must be rejected`)
    assert.ok(r.warnings.some((w) => /previewUrl/.test(w)), `previewUrl ${bad} must warn`)
  }

  r = warns({ ignore: ['/(unclosed/', 'keep me'] })
  assert.deepEqual(r.qa.ignore, ['keep me'])
  assert.ok(r.warnings.some((w) => /ignore/.test(w)))

  r = warns({ bogus: 1 })
  assert.ok(r.warnings.includes('unknown qa key "bogus"'), JSON.stringify(r.warnings))
  assert.equal(r.enabled, true, 'an unknown key does not disable QA')
})

test('R10: readQaConfig parses shaProbe as {path,field} and {meta}; a bad shaProbe is null with a warning', async () => {
  const { readQaConfig } = await qa()
  const a = readQaConfig({ qa: { enabled: true, shaProbe: { path: '/api/version', field: 'sha' } } })
  assert.equal(a.qa.shaProbe.path, '/api/version')
  assert.equal(a.qa.shaProbe.field, 'sha')
  assert.deepEqual(a.warnings, [])
  const dotted = readQaConfig({ qa: { enabled: true, shaProbe: { path: '/api/v', field: 'build.sha' } } })
  assert.equal(dotted.qa.shaProbe.field, 'build.sha')
  const m = readQaConfig({ qa: { enabled: true, shaProbe: { meta: 'git-sha' } } })
  assert.equal(m.qa.shaProbe.meta, 'git-sha')
  assert.deepEqual(m.warnings, [])
  for (const bad of [{ path: 'api/version', field: 'sha' }, 'sha', 42, {}, { path: '/x' }]) {
    const r = readQaConfig({ qa: { enabled: true, shaProbe: bad } })
    assert.equal(r.qa.shaProbe, null, `shaProbe ${JSON.stringify(bad)} must be null`)
    assert.ok(r.warnings.some((w) => /shaProbe/.test(w)), `shaProbe ${JSON.stringify(bad)} must warn`)
  }
})

// ── slugs and template ──────────────────────────────────────────────────────
test('R10: vercelBranchSlug lowercases, collapses non-alphanumerics to "-" and trims "-"', async () => {
  const { vercelBranchSlug } = await qa()
  assert.equal(vercelBranchSlug('feat/0.8-preview-qa'), 'feat-0-8-preview-qa')
  assert.equal(vercelBranchSlug('Feat/My_Branch'), 'feat-my-branch')
  assert.equal(vercelBranchSlug('/lead/trail/'), 'lead-trail')
  assert.equal(vercelBranchSlug('--x--'), 'x')
  assert.equal(vercelBranchSlug('a///b___c'), 'a-b-c')
})

test('R10: prSlug and routeSlug build the docs/pr/<slug> and screenshot names', async () => {
  const { prSlug, routeSlug } = await qa()
  assert.equal(prSlug('feat/0.8-preview-qa'), 'feat-0.8-preview-qa')
  assert.equal(prSlug('Feat/A B//c'), 'feat-a-b-c')
  assert.equal(routeSlug('/'), 'root')
  assert.equal(routeSlug('/settings'), 'settings')
  assert.equal(routeSlug('/settings/profile'), 'settings-profile')
  assert.equal(routeSlug('/settings/'), 'settings')
})

test('R10: expandTemplate substitutes {branch} with the Vercel slug; a label over 63 chars is an error', async () => {
  const { expandTemplate } = await qa()
  assert.deepEqual(expandTemplate(TEMPLATE, 'feat/0.8-preview-qa'), { url: 'https://myapp-git-feat-0-8-preview-qa-acme.vercel.app' })
  assert.equal(expandTemplate('https://fixed.example.com', 'feat/x').url, 'https://fixed.example.com')
  const long = expandTemplate(TEMPLATE, 'a'.repeat(60))
  assert.equal(long.url, undefined)
  assert.match(long.error, /63/)
  // 63 exactly is fine: myapp-git- (10) + branch + -acme (5) = 63 -> branch of 48
  assert.ok(expandTemplate(TEMPLATE, 'a'.repeat(48)).url, 'a 63-char label is still valid')
  assert.match(expandTemplate(TEMPLATE, 'a'.repeat(49)).error, /63/)
})

test('R10: environmentMatches accepts exact, " – " and " - " prefixes and nothing else', async () => {
  const { environmentMatches } = await qa()
  assert.equal(environmentMatches('Preview – myapp', 'Preview'), true)
  assert.equal(environmentMatches('Preview - myapp', 'Preview'), true)
  assert.equal(environmentMatches('Preview', 'Preview'), true)
  assert.equal(environmentMatches('Production – myapp', 'Preview'), false)
  assert.equal(environmentMatches('Previewer', 'Preview'), false)
  assert.equal(environmentMatches('Preview-myapp', 'Preview'), false)
  assert.equal(environmentMatches('preview – myapp', 'Preview'), false, 'comparison is case-sensitive')
  assert.equal(environmentMatches('Preview – myapp', 'Preview – myapp'), true)
})

// ── resolvePreview: GitHub deployments ──────────────────────────────────────
test('R10: a success status for the head SHA resolves to its environment_url (source deployment)', async () => {
  const g = makeGh()
  const r = await resolveWith({ gh: g.gh })
  assert.equal(r.url, DEPLOY_URL)
  assert.equal(r.sha, SHA)
  assert.equal(r.source, 'deployment')
  assert.equal(r.skipped, undefined)
  assert.equal(String(r.deploymentId), '8294684209')
  assert.ok(g.calls.every((a) => a[0] === 'api'), 'gh is only used through `gh api`')
  assert.ok(g.calls.some((a) => a.join(' ').includes(`sha=${SHA}`)), 'the deployments call filters by the full head SHA')
  assert.ok(g.calls.some((a) => /deployments\/8294684209\/statuses/.test(a.join(' '))), 'statuses are read per deployment')
})

test('R10: the deployment URL beats previewUrl + shaProbe; the probe fetch is never called', async () => {
  const f = makeFetch(() => json({ sha: SHA }))
  const r = await resolveWith({
    cfg: { previewUrl: TEMPLATE, shaProbe: { path: '/api/version', field: 'sha' } },
    gh: makeGh().gh, fetch: f.fetch,
  })
  assert.equal(r.source, 'deployment')
  assert.equal(r.url, DEPLOY_URL)
  assert.equal(f.calls.length, 0, 'the probe must not run when a deployment is confirmed')
})

test('R10: a deployment whose sha is not the head SHA is never used, even when the API returns it', async () => {
  const stale = clone(FIXTURE.deployments[0])
  stale.sha = OTHER_SHA
  stale.ref = OTHER_SHA
  const r = await resolveWith({ cfg: { waitSeconds: 0 }, gh: makeGh({ deployments: [stale] }).gh })
  assert.equal(r.skipped, true)
  assert.equal(r.url, undefined)
  assert.notEqual(r.source, 'deployment')
})

test('R10: deployments from another environment are never used', async () => {
  const prod = clone(FIXTURE.deployments[0])
  prod.environment = 'Production – myapp'
  prod.original_environment = 'Production – myapp'
  const r = await resolveWith({ cfg: { waitSeconds: 0 }, gh: makeGh({ deployments: [prod] }).gh })
  assert.equal(r.skipped, true)
  assert.equal(r.url, undefined)
})

test('R10: the newest status wins (inactive after success is not ready); target_url and log_url are never used', async () => {
  const success = successStatus()
  const inactive = {
    ...clone(success), id: 23974500000, state: 'inactive', environment_url: '',
    created_at: '2026-12-04T19:30:00Z', updated_at: '2026-12-04T19:30:00Z',
  }
  // success listed FIRST on purpose: the implementation must sort by created_at, not trust order
  const r1 = await resolveWith({ cfg: { waitSeconds: 0 }, gh: makeGh({ statuses: withStatuses([success, inactive]) }).gh })
  assert.equal(r1.skipped, true)
  assert.equal(r1.url, undefined)

  // newest status is a success with an empty environment_url while target_url/log_url are filled
  const emptyEnvUrl = { ...success, environment_url: '' }
  const r2 = await resolveWith({ cfg: { waitSeconds: 0 }, gh: makeGh({ statuses: withStatuses([emptyEnvUrl]) }).gh })
  assert.equal(r2.skipped, true, 'target_url/log_url must not stand in for environment_url')
  assert.equal(r2.url, undefined)

  // newest is success even though listed last: still ready
  const older = { ...inProgressStatus(), created_at: '2026-12-04T18:00:00Z' }
  const r3 = await resolveWith({ gh: makeGh({ statuses: withStatuses([older, success]) }).gh })
  assert.equal(r3.url, DEPLOY_URL)
})

test('R10: a pending deployment is polled until success; sleep is called with 15000', async () => {
  const clock = makeClock()
  const g = makeGh({
    statuses: (id, attempt) => (attempt >= 3 ? FIXTURE.statuses[id] : [inProgressStatus()]),
  })
  const r = await resolveWith({ gh: g.gh, clock })
  assert.equal(r.url, DEPLOY_URL)
  assert.equal(r.source, 'deployment')
  assert.equal(g.shaListCalls(), 3, 'success on attempt 3')
  assert.deepEqual(clock.sleeps, [INTERVAL, INTERVAL])
})

// ── resolvePreview: skip paths ──────────────────────────────────────────────
test('R4: polling stops at waitSeconds with an injected clock -> skipped "URL never ready within 600s"', async () => {
  const clock = makeClock()
  const g = makeGh({ statuses: () => [inProgressStatus()] })
  const r = await resolveWith({ gh: g.gh, clock })
  assert.equal(r.skipped, true)
  assert.equal(r.sha, SHA)
  assert.match(r.reason, /URL never ready within 600s/)
  const elapsed = clock.now() - clock.start
  assert.ok(elapsed <= 600_000, `must not sleep past the deadline (elapsed ${elapsed})`)
  assert.ok(elapsed >= 600_000 - INTERVAL, `must poll until the deadline (elapsed ${elapsed})`)
  assert.ok(clock.sleeps.every((ms) => ms === INTERVAL))
})

test('R4: waitSeconds 0 makes exactly one attempt and never sleeps', async () => {
  const clock = makeClock()
  const g = makeGh({ statuses: () => [inProgressStatus()] })
  const r = await resolveWith({ cfg: { waitSeconds: 0 }, gh: g.gh, clock })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /URL never ready within 0s/)
  assert.equal(g.shaListCalls(), 1)
  assert.deepEqual(clock.sleeps, [])
})

test('R4: only stale deployments -> skipped "only stale deployments (for <other sha7>), none for <sha7>"', async () => {
  const stale = clone(FIXTURE.deployments[0])
  stale.sha = OTHER_SHA
  stale.ref = OTHER_SHA
  const g = makeGh({ bySha: [], all: [stale] })
  const r = await resolveWith({ cfg: { waitSeconds: 0 }, gh: g.gh })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /only stale deployments/)
  assert.ok(r.reason.includes(OTHER7), `reason names the stale sha: ${r.reason}`)
  assert.ok(r.reason.includes(SHA7), `reason names the head sha: ${r.reason}`)
})

test('R4: a failed deployment -> skipped "preview deployment for <sha7> failed (failure)"', async () => {
  const failure = { ...successStatus(), state: 'failure', environment_url: '', description: 'Deployment failed' }
  const r = await resolveWith({ gh: makeGh({ statuses: withStatuses([failure]) }).gh })
  assert.equal(r.skipped, true)
  assert.equal(r.reason, `preview deployment for ${SHA7} failed (failure)`)
  const err = { ...failure, state: 'error' }
  const r2 = await resolveWith({ gh: makeGh({ statuses: withStatuses([err]) }).gh })
  assert.equal(r2.reason, `preview deployment for ${SHA7} failed (error)`)
})

// ── resolvePreview: template + shaProbe ─────────────────────────────────────
const PROBE = { path: '/api/version', field: 'sha' }

test('R10: gh fails -> previewUrl + shaProbe returning the head SHA is accepted (source template+probe)', async () => {
  const f = makeFetch(() => json({ sha: SHA }))
  const r = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE }, gh: makeGh({ fail: true }).gh, fetch: f.fetch })
  assert.equal(r.source, 'template+probe')
  assert.equal(r.sha, SHA)
  assert.equal(r.url.replace(/\/$/, ''), 'https://myapp-git-feat-x-acme.vercel.app')
  assert.equal(f.calls[0].url, 'https://myapp-git-feat-x-acme.vercel.app/api/version')
})

test('R10: fromGithubDeployments false skips gh entirely and uses the probe', async () => {
  const g = makeGh()
  const f = makeFetch(() => json({ sha: SHA }))
  const r = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE, fromGithubDeployments: false }, gh: g.gh, fetch: f.fetch })
  assert.equal(r.source, 'template+probe')
  assert.equal(g.calls.length, 0, 'gh must not be called when fromGithubDeployments is false')
})

test('R10: a {meta} probe reads the content of <meta name="..."> from the HTML', async () => {
  const html = `<html><head><meta name="x" content="no"><meta name="git-sha" content="${SHA}"></head></html>`
  const f = makeFetch(() => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } }))
  const r = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: { meta: 'git-sha' } }, gh: makeGh({ fail: true }).gh, fetch: f.fetch })
  assert.equal(r.source, 'template+probe')
  const wrong = makeFetch(() => new Response(html.replace(SHA, OTHER_SHA), { status: 200 }))
  const r2 = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: { meta: 'git-sha' }, waitSeconds: 0 }, gh: makeGh({ fail: true }).gh, fetch: wrong.fetch })
  assert.equal(r2.skipped, true)
})

test('R10: a probe matches the head SHA case-insensitively', async () => {
  const f = makeFetch(() => json({ sha: SHA.toUpperCase() }))
  const r = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE }, gh: makeGh({ fail: true }).gh, fetch: f.fetch })
  assert.equal(r.source, 'template+probe')
})

test('R10: a probe answering another SHA until the deadline -> skipped "cannot confirm preview is built from <sha7>"', async () => {
  const clock = makeClock()
  const f = makeFetch(() => json({ sha: OTHER_SHA }))
  const r = await resolveWith({
    cfg: { previewUrl: TEMPLATE, shaProbe: PROBE, waitSeconds: 60 }, gh: makeGh({ fail: true }).gh, fetch: f.fetch, clock,
  })
  assert.equal(r.skipped, true)
  assert.equal(r.sha, SHA)
  assert.equal(r.reason, `cannot confirm preview is built from ${SHA7}`)
  assert.ok(f.calls.length >= 2, 'the probe is polled')
  assert.ok(clock.now() - clock.start <= 60_000)
})

test('R10: a probe returning a short SHA or a prefix of the head SHA never matches', async () => {
  for (const answer of [SHA7, SHA.slice(0, 12), SHA.slice(0, 39), `${SHA}0`]) {
    const f = makeFetch(() => json({ sha: answer }))
    const r = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE, waitSeconds: 0 }, gh: makeGh({ fail: true }).gh, fetch: f.fetch })
    assert.equal(r.skipped, true, `probe answer ${answer} must not match`)
    assert.equal(r.url, undefined)
  }
})

test('R4: gh fails and previewUrl has no shaProbe -> skipped "cannot confirm preview is built from <sha7>"', async () => {
  const f = makeFetch(() => json({}))
  const r = await resolveWith({ cfg: { previewUrl: TEMPLATE }, gh: makeGh({ fail: true }).gh, fetch: f.fetch })
  assert.equal(r.skipped, true)
  assert.equal(r.reason, `cannot confirm preview is built from ${SHA7}`)
  assert.equal(f.calls.length, 0, 'a template without a probe is never fetched or accepted')
})

test('R4: gh fails and there is no previewUrl -> skipped "cannot confirm preview is built from <sha7>"', async () => {
  const r = await resolveWith({ gh: makeGh({ fail: true }).gh })
  assert.equal(r.skipped, true)
  assert.match(r.reason, new RegExp(`cannot confirm preview is built from ${SHA7}`))
})

test('R4: enabled with no previewUrl and fromGithubDeployments false -> skipped "enabled but no preview URL source"', async () => {
  const g = makeGh()
  const r = await resolveWith({ cfg: { fromGithubDeployments: false }, gh: g.gh })
  assert.equal(r.skipped, true)
  assert.equal(r.reason, 'enabled but no preview URL source')
  assert.equal(g.calls.length, 0)
})

test('R4: a template whose branch alias label exceeds 63 chars is skipped, not polled', async () => {
  const f = makeFetch(() => json({ sha: SHA }))
  const r = await resolveWith({
    cfg: { previewUrl: TEMPLATE, shaProbe: PROBE }, gh: makeGh({ fail: true }).gh, fetch: f.fetch, branch: `feat/${'a'.repeat(70)}`,
  })
  assert.equal(r.skipped, true)
  assert.match(r.reason, /63/)
  assert.equal(f.calls.length, 0)
})

test('R4: a probe answering 401 with no secret -> skipped "preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET"', async () => {
  for (const status of [401, 403]) {
    const f = makeFetch(() => new Response('denied', { status }))
    const r = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE }, gh: makeGh({ fail: true }).gh, fetch: f.fetch, secret: '' })
    assert.equal(r.skipped, true, `status ${status}`)
    assert.equal(r.reason, 'preview is protected; set VERCEL_AUTOMATION_BYPASS_SECRET')
  }
})

test('R5: the probe sends x-vercel-protection-bypass only when a secret is set, to the template origin only, and resolve output never contains it', async () => {
  const secret = 'probe-secret-Zk39'
  const withSecret = makeFetch(() => json({ sha: SHA }))
  const r = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE }, gh: makeGh({ fail: true }).gh, fetch: withSecret.fetch, secret })
  assert.equal(r.source, 'template+probe')
  assert.ok(withSecret.calls.length >= 1)
  for (const c of withSecret.calls) {
    assert.equal(new URL(c.url).origin, 'https://myapp-git-feat-x-acme.vercel.app', 'the probe stays on the template origin')
    assert.equal(c.headers['x-vercel-protection-bypass'], secret)
  }
  assert.ok(!JSON.stringify(r).includes(secret), 'the secret must not appear in the resolve result')

  const without = makeFetch(() => json({ sha: SHA }))
  await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE }, gh: makeGh({ fail: true }).gh, fetch: without.fetch, secret: '' })
  for (const c of without.calls) assert.equal(c.headers['x-vercel-protection-bypass'], undefined)

  // a skip result (probe mismatch) must not leak it either
  const mismatch = makeFetch(() => json({ sha: OTHER_SHA, echo: secret }))
  const skipped = await resolveWith({ cfg: { previewUrl: TEMPLATE, shaProbe: PROBE, waitSeconds: 0 }, gh: makeGh({ fail: true }).gh, fetch: mismatch.fetch, secret })
  assert.equal(skipped.skipped, true)
  assert.ok(!JSON.stringify(skipped).includes(secret))
})

// ── scrubber ────────────────────────────────────────────────────────────────
test('R5: the scrubber replaces the secret in a console message, a URL query string and an error string', async () => {
  const { makeScrubber } = await qa()
  const secret = 's3cr3t-Value_42'
  const scrub = makeScrubber(secret)
  const msgs = [
    `console.error: header x-vercel-protection-bypass=${secret} rejected`,
    `GET https://myapp.vercel.app/page?x-vercel-protection-bypass=${secret}&a=1 -> 500`,
    `Error: auth failed for ${secret}\n    at fetch (file.js:1:1)`,
    `${secret} twice ${secret}`,
  ]
  for (const m of msgs) {
    const out = scrub(m)
    assert.ok(!out.includes(secret), `leaked in: ${out}`)
    assert.ok(out.includes('[redacted]'), `no marker in: ${out}`)
  }
  assert.equal(scrub(`${secret} twice ${secret}`), '[redacted] twice [redacted]')
  assert.equal(scrub('nothing to hide here'), 'nothing to hide here')
})

test('R5: the scrubber also removes the encodeURIComponent and encodeURI forms of the secret', async () => {
  const { makeScrubber } = await qa()
  const secret = 'a b&c/d?e=f'
  const scrub = makeScrubber(secret)
  for (const variant of [secret, encodeURIComponent(secret), encodeURI(secret)]) {
    const out = scrub(`https://x.test/p?token=${variant}&ok=1`)
    assert.ok(!out.includes(variant), `variant ${variant} leaked: ${out}`)
    assert.ok(out.includes('[redacted]'))
  }
})

test('R5: scrubDeep scrubs nested strings and keys without mutating its input; non-strings are untouched', async () => {
  const { makeScrubber, scrubDeep } = await qa()
  const secret = 'deep-secret-77'
  const scrub = makeScrubber(secret)
  const input = {
    message: `boom ${secret}`,
    [`key-${secret}`]: 'value',
    rows: [{ findings: [{ message: `x ${secret} y`, n: 3, ok: true, nothing: null }] }],
    list: [`${secret}`, 5, false, null],
  }
  const frozen = JSON.stringify(input)
  const out = scrubDeep(input, scrub)
  assert.ok(!JSON.stringify(out).includes(secret), JSON.stringify(out))
  assert.ok(JSON.stringify(out).includes('[redacted]'))
  assert.equal(out.rows[0].findings[0].n, 3)
  assert.equal(out.rows[0].findings[0].ok, true)
  assert.equal(out.rows[0].findings[0].nothing, null)
  assert.equal(out.list[1], 5)
  assert.equal(JSON.stringify(input), frozen, 'scrubDeep must not mutate the input')
})

test('R5: an empty, whitespace-only or missing secret gives the identity scrubber; a 3-char secret is still scrubbed', async () => {
  const { makeScrubber } = await qa()
  for (const s of ['', '   ', '\t\n', undefined, null]) {
    const scrub = makeScrubber(s)
    assert.equal(scrub('keep  [redacted]? abc  as is'), 'keep  [redacted]? abc  as is')
  }
  const short = makeScrubber('abc')
  const out = short('xx abc yy abcabc')
  assert.ok(!out.includes('abc'), out)
  assert.ok(out.includes('[redacted]'))
})

// ── CLI: importing never runs main; config and resolve subcommands ──────────
test('R10: importing forge-qa.mjs runs no main and exports the contract surface', async () => {
  const m = await qa()
  for (const name of [
    'readQaConfig', 'vercelBranchSlug', 'prSlug', 'routeSlug', 'expandTemplate', 'environmentMatches',
    'resolvePreview', 'makeScrubber', 'scrubDeep', 'main',
  ]) assert.equal(typeof m[name], 'function', `${name} must be an exported function`)
})

test('R10: `config` prints one JSON line {enabled, qa, warnings} and exits 0', () => {
  const dir = tmpRepo({ qa: { enabled: true, previewUrl: TEMPLATE, bogus: true } })
  const r = cli(['config', '--cwd', dir])
  assert.equal(r.code, 0, r.stderr)
  assert.equal(r.stdout.trim().split('\n').length, 1, 'exactly one stdout line')
  const out = JSON.parse(r.stdout)
  assert.equal(out.enabled, true)
  assert.equal(out.qa.environment, 'Preview')
  assert.equal(out.qa.previewUrl, TEMPLATE)
  assert.ok(Array.isArray(out.warnings))
  assert.ok(out.warnings.includes('unknown qa key "bogus"'))
})

test('R10: `config` is disabled with exit 0 when forge.json is missing, unparsable or has no qa block', () => {
  for (const forge of [undefined, '{ not json', {}, { qa: { enabled: 'yes' } }]) {
    const dir = tmpRepo(forge)
    const r = cli(['config', '--cwd', dir])
    assert.equal(r.code, 0, `${JSON.stringify(forge)}: ${r.stderr}`)
    assert.equal(JSON.parse(r.stdout).enabled, false, JSON.stringify(forge))
  }
  const missing = JSON.parse(cli(['config', '--cwd', tmpRepo(undefined)]).stdout)
  assert.deepEqual(missing.warnings, [], 'a missing forge.json is silent')
  const broken = JSON.parse(cli(['config', '--cwd', tmpRepo('{ not json')]).stdout)
  assert.deepEqual(broken.warnings, [], 'an unparsable forge.json is silent')
})

test('R4: `resolve` when QA is disabled prints skipped "not configured", exits 0 and writes no qa.result.json', () => {
  for (const forge of [undefined, { qa: { enabled: false } }]) {
    const dir = tmpRepo(forge)
    const r = cli(['resolve', '--cwd', dir, '--sha', SHA, '--branch', 'feat/x'])
    assert.equal(r.code, 0, r.stderr)
    const out = parseLine(r.stdout)
    assert.equal(out.skipped, true)
    assert.equal(out.reason, 'not configured')
    assert.equal(existsSync(join(dir, '.a5c', 'forge', 'qa.result.json')), false, 'a disabled QA writes no result file')
  }
})

test('R4: `resolve` skip writes qa.result.json (status skipped, reason, no rows) and exits 0', () => {
  const dir = tmpRepo({ qa: { enabled: true, fromGithubDeployments: false } })
  const r = cli(['resolve', '--cwd', dir, '--sha', SHA, '--branch', 'feat/x'])
  assert.equal(r.code, 0, r.stderr)
  const out = parseLine(r.stdout)
  assert.equal(out.skipped, true)
  assert.equal(out.sha, SHA)
  assert.equal(out.reason, 'enabled but no preview URL source')
  const file = join(dir, '.a5c', 'forge', 'qa.result.json')
  assert.ok(existsSync(file), 'qa.result.json must be written on a skip')
  const res = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(res.status, 'skipped')
  assert.equal(res.reason, 'enabled but no preview URL source')
  assert.deepEqual(res.rows, [])
  assert.equal(res.branch, 'feat/x')
})

test('R5: `resolve` scrubs the bypass secret from stdout and qa.result.json even when it appears in the branch name', () => {
  const secret = 'sekritvalue123'
  const dir = tmpRepo({ qa: { enabled: true, fromGithubDeployments: false } })
  const r = cli(['resolve', '--cwd', dir, '--sha', SHA, '--branch', `feat/${secret}`], { env: { VERCEL_AUTOMATION_BYPASS_SECRET: secret } })
  assert.equal(r.code, 0, r.stderr)
  assert.ok(!r.stdout.includes(secret), 'secret leaked on stdout')
  assert.ok(!r.stderr.includes(secret), 'secret leaked on stderr')
  const file = join(dir, '.a5c', 'forge', 'qa.result.json')
  assert.ok(existsSync(file))
  assert.ok(!readFileSync(file, 'utf8').includes(secret), 'secret leaked into qa.result.json')
})

test('R5: no CLI flag reads the bypass secret (it comes from the environment only)', () => {
  const src = readFileSync(SCRIPT, 'utf8').replace(/\r\n/g, '\n')
  assert.ok(!/--secret\b/.test(src) && !/--bypass\b/.test(src), 'forge-qa.mjs must not define a secret flag')
  assert.ok(src.includes('VERCEL_AUTOMATION_BYPASS_SECRET'), 'the secret is read from process.env')
})
