// WS-II2 (0.10.0, owner decision 2026-12-17) — container execution for the benchmark:
// bench/container/egress-proxy.mjs (the allowlisting egress proxy) and bench/lib/container.mjs (the
// docker command lines, the container executor and the egress check). No Docker and no network in
// these tests: docker is a fake, and the proxy is exercised on 127.0.0.1 only.
//
// @mutation-verified (2026-12-17, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - egress-proxy.mjs isAllowed -> `return true`: 2 failed, "R-II2c: the allowlist is the npm registry and the Anthropic API ...".
// - egress-proxy.mjs deny branch disabled (`if (false)`): 1 failed, "R-II2c: the proxy tunnels to an allowed target and refuses any other ...".
// - egress-proxy.mjs plain-HTTP answer 403 -> 200: 1 failed, same test.
// - container.mjs run container on 'bridge' instead of NET: 1 failed, "R-II2c: a run container is on the internal network, ...".
// - container.mjs network created without --internal: 1 failed, "R-II2c: the network is internal, ...".
// - container.mjs shExecArgs given passEnv [KEY_NAME]: 1 failed, "R-II2c: the API key reaches the claude session only, ...".
// - container.mjs sessionExecArgs passEnv []: 1 failed, same test.
// - container.mjs dockerClientEnv passing every variable through: 1 failed, "R-II2c: the docker client env is an allowlist; ...".
// - container.mjs safeRel without the '..' checks: 2 failed, "R-II2c: file paths handed to the container are relative ..." and the executor test.
// - container.mjs egressVerdict deny check disabled: 1 failed, "R-II2c: egressVerdict fails unless every deny probe failed ...".
// - container.mjs authProbeArgs calling /v1/messages: 1 failed, "R-II2c: the zero-spend key check passes the key by name ...".
// - container.mjs authProbeArgs with the key value in -e: 1 failed, same test. (This test was added with the check, not before it.)
// - container.mjs authProbeArgs expanding the key into curl's -H again (2026-12-17 review finding): 1 failed, "R-II2c: the zero-spend key check ...".
// Disclosed test change (2026-12-17, protocol v2): the docker client env takes the key from
// FORGE_BENCH_ANTHROPIC_API_KEY with `withKey: 'arm'` (it was ANTHROPIC_API_KEY with `withKey: true`);
// the same assertions are made about the new source, and a bare `true` is now refused.
// Disclosed test fixes after the RED commit (test bugs, no assertion weakened): the CONNECT helper now also reads the
// bytes that arrive with the 200 (`head`), and the "deny probes avoid allowed hosts" check applies to probes through the
// proxy only; a new assertion requires a DIRECT probe to the registry to fail as well.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { isAllowed, createProxy, DEFAULT_ALLOW } from '../bench/container/egress-proxy.mjs'
import {
  NET, PROXY, KEY_NAME, WORK, OUT, containerEnv, networkCreateArgs, proxyRunArgs, runnerRunArgs, shExecArgs,
  sessionExecArgs, dockerClientEnv, safeRel, containerExecutor, EGRESS_PROBES, egressProbeArgs, egressVerdict, authProbeArgs,
} from '../bench/lib/container.mjs'

const SECRETISH = /(API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|^GH_|^GITHUB_|^AWS_|^ANTHROPIC)/i
const envPairs = (args) => args.flatMap((a, i) => (args[i - 1] === '-e' ? [a] : []))

// ── the egress proxy ─────────────────────────────────────────────────────────
test('R-II2c: the allowlist is the npm registry and the Anthropic API on 443, exact host and port only', () => {
  assert.deepEqual([...DEFAULT_ALLOW].sort(), ['api.anthropic.com:443', 'registry.npmjs.org:443'])
  assert.equal(isAllowed('registry.npmjs.org:443', DEFAULT_ALLOW), true)
  assert.equal(isAllowed('API.Anthropic.com:443', DEFAULT_ALLOW), true, 'host names are case-insensitive')
  for (const bad of ['registry.npmjs.org:80', 'example.com:443', 'evil.registry.npmjs.org:443', 'registry.npmjs.org.evil.com:443',
    'registry.npmjs.org', 'api.anthropic.com:4430', '', 'github.com:443', 'registry.npmjs.org:443/x']) {
    assert.equal(isAllowed(bad, DEFAULT_ALLOW), false, bad)
  }
})

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)))
function connectVia(proxyPort, target) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: proxyPort, method: 'CONNECT', path: target })
    req.on('connect', (res, socket, head) => { resolve({ status: res.statusCode, socket, head }) })
    req.on('response', (res) => resolve({ status: res.statusCode, socket: null }))
    req.on('error', reject)
    req.end()
  })
}

test('R-II2c: the proxy tunnels to an allowed target and refuses any other with 403, without dialling it', async () => {
  let dialled = 0
  const upstream = net.createServer((s) => { dialled++; s.end('hello') })
  const deniedUp = net.createServer((s) => { dialled += 100; s.end() })
  const upPort = await listen(upstream)
  const deniedPort = await listen(deniedUp)
  const log = []
  const proxy = createProxy({ allow: [`127.0.0.1:${upPort}`], log: (e) => log.push(e) })
  const pPort = await listen(proxy)
  try {
    const ok = await connectVia(pPort, `127.0.0.1:${upPort}`)
    assert.equal(ok.status, 200)
    const body = await new Promise((r) => { let b = String(ok.head || ''); ok.socket.on('data', (d) => { b += d }); ok.socket.on('end', () => r(b)) })
    assert.equal(body, 'hello')
    const no = await connectVia(pPort, `127.0.0.1:${deniedPort}`)
    assert.equal(no.status, 403)
    if (no.socket) no.socket.destroy()
    assert.equal(dialled, 1, 'the denied target was never dialled')
    assert.ok(log.some((e) => e.action === 'deny' && e.target === `127.0.0.1:${deniedPort}`), 'the denial is logged')
    const plain = await new Promise((r) => http.get({ host: '127.0.0.1', port: pPort, path: `http://127.0.0.1:${upPort}/` }, (res) => { res.resume(); r(res.statusCode) }))
    assert.equal(plain, 403, 'plain-HTTP proxying is refused')
  } finally {
    proxy.close(); upstream.close(); deniedUp.close()
  }
})

// ── docker command lines ─────────────────────────────────────────────────────
test('R-II2c: the network is internal, and only the proxy also sits on the bridge', () => {
  assert.deepEqual(networkCreateArgs(), ['network', 'create', '--internal', NET])
  const p = proxyRunArgs('forge-bench:abc')
  assert.equal(p[p.indexOf('--network') + 1], 'bridge')
  assert.equal(p[p.indexOf('--name') + 1], PROXY)
})

test('R-II2c: a run container is on the internal network, mounts only the output dir, and carries no secret', () => {
  const a = runnerRunArgs({ name: 'fb-1', image: 'forge-bench:abc', outDir: 'C:/tmp/forge-bench/r1/out' })
  assert.equal(a[a.indexOf('--network') + 1], NET)
  const mounts = a.flatMap((x, i) => (a[i - 1] === '-v' || a[i - 1] === '--mount' ? [x] : []))
  assert.deepEqual(mounts, [`C:/tmp/forge-bench/r1/out:${OUT}`], 'one mount: the output dir')
  for (const kv of envPairs(a)) assert.doesNotMatch(kv.split('=')[0], SECRETISH, kv)
  assert.ok(!a.includes(KEY_NAME) && !a.some((x) => x.startsWith(`${KEY_NAME}=`)), 'no API key on the container')
  assert.ok(!a.includes('--privileged') && !a.some((x) => /docker\.sock/.test(x)))
  const env = containerEnv()
  assert.equal(env.HTTPS_PROXY, `http://${PROXY}:3128`)
  assert.equal(env.CLAUDE_CONFIG_DIR, `${OUT}/claude-config`, 'a fresh config dir per run, inside the output dir')
  assert.equal(env.npm_config_ignore_scripts, 'true')
})

test('R-II2c: the API key reaches the claude session only, by name (its value never on a command line)', () => {
  const s = sessionExecArgs({ name: 'fb-1', arm: 'forge', claudeArgv: ['-p', 'x'], timeoutSec: 60 })
  assert.equal(s[s.indexOf(KEY_NAME) - 1], '-e', 'passed by name from the docker client environment')
  assert.ok(!s.some((x) => x.startsWith(`${KEY_NAME}=`)))
  assert.ok(envPairs(s).includes('FORGE_BENCH=1'))
  assert.ok(s.includes('claude') && s.indexOf('claude') > s.indexOf('fb-1'))
  const b = sessionExecArgs({ name: 'fb-1', arm: 'baseline', claudeArgv: ['-p', 'x'], timeoutSec: 60 })
  assert.ok(!envPairs(b).includes('FORGE_BENCH=1'), 'no FORGE_BENCH in the baseline')
  const g = shExecArgs({ name: 'fb-1', cmd: 'npm test', timeoutSec: 60 })
  assert.ok(!g.includes(KEY_NAME), 'grading and install commands never get the key')
  assert.equal(g[g.indexOf('-w') + 1], WORK)
  assert.equal(g[g.indexOf('-u') + 1], 'node', 'commands run as the unprivileged user')
})

test('R-II2c: the docker client env is an allowlist; the key is added only for a session', () => {
  const src = { PATH: 'p', USERPROFILE: 'u', DOCKER_HOST: 'npipe://x', GITHUB_TOKEN: 'g', GH_TOKEN: 'g', OPENAI_API_KEY: 'o', ANTHROPIC_API_KEY: 'host', FORGE_BENCH_ANTHROPIC_API_KEY: 'k', RANDOM_VAR: 'r' }
  const plain = dockerClientEnv(src)
  assert.equal(plain.PATH, 'p'); assert.equal(plain.DOCKER_HOST, 'npipe://x')
  for (const k of ['GITHUB_TOKEN', 'GH_TOKEN', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'FORGE_BENCH_ANTHROPIC_API_KEY', 'RANDOM_VAR']) assert.equal(plain[k], undefined, k)
  const withKey = dockerClientEnv(src, { withKey: 'arm' })
  assert.equal(withKey.ANTHROPIC_API_KEY, 'k')
  assert.equal(withKey.GITHUB_TOKEN, undefined)
  assert.equal(withKey.OPENAI_API_KEY, undefined)
  assert.throws(() => dockerClientEnv({ PATH: 'p', ANTHROPIC_API_KEY: 'host' }, { withKey: 'arm' }), /FORGE_BENCH_ANTHROPIC_API_KEY/, 'a session without the benchmark key is refused, not run on some other key')
})

test('R-II2c: file paths handed to the container are relative and cannot climb out of the work dir', () => {
  assert.equal(safeRel('test/a.test.js'), 'test/a.test.js')
  assert.equal(safeRel('src\\x.ts'), 'src/x.ts')
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:/x', '', 'a/./../..']) assert.throws(() => safeRel(bad), /path/, bad)
})

// ── the container executor (fake docker) ─────────────────────────────────────
function fakeDocker(files = {}) {
  const calls = []
  const fn = (args, { input } = {}) => {
    calls.push({ args, input })
    const tail = args.slice(args.indexOf('fb-1') + 1)
    if (tail[0] === 'sh' && /cat > /.test(tail[2])) { files[tail[4]] = Buffer.from(input); return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) } }
    if (tail[0] === 'sh' && /test -f/.test(tail[2])) { const f = files[tail[4]]; return f ? { status: 0, stdout: f, stderr: Buffer.alloc(0) } : { status: 1, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) } }
    if (tail[0] === 'rm') { delete files[tail[3]]; return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) } }
    if (tail[0] === 'git') return { status: 0, stdout: Buffer.from('abc123\n'), stderr: Buffer.alloc(0) }
    if (tail[0] === 'timeout') return { status: tail.includes('exit 3') ? 3 : 0, stdout: Buffer.from('out'), stderr: Buffer.from('err'), timedOut: false }
    return { status: 0, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }
  }
  return { fn, calls, files }
}

test('R-II2c: the executor reads, writes and removes files inside the container work dir only', () => {
  const d = fakeDocker()
  const ex = containerExecutor({ name: 'fb-1', docker: d.fn })
  ex.write('test/h.test.js', Buffer.from('hidden'))
  assert.equal(d.files[`${WORK}/test/h.test.js`].toString(), 'hidden')
  assert.equal(ex.read('test/h.test.js').toString(), 'hidden')
  assert.equal(ex.read('test/none.js'), null)
  ex.rm('test/h.test.js')
  assert.equal(ex.read('test/h.test.js'), null)
  assert.throws(() => ex.write('../escape', Buffer.from('x')), /path/)
  assert.equal(ex.git(['rev-parse', 'HEAD']), 'abc123')
  for (const c of d.calls) assert.ok(!c.args.includes(KEY_NAME), 'no executor call carries the key')
})

test('R-II2c: executor commands run under timeout in bash, and report exit code and output', () => {
  const d = fakeDocker()
  const ex = containerExecutor({ name: 'fb-1', docker: d.fn })
  const ok = ex.sh('npm test', { timeoutMs: 90_000 })
  assert.equal(ok.ok, true)
  assert.match(ok.tail, /out/)
  const last = d.calls[d.calls.length - 1].args
  const tail = last.slice(last.indexOf('fb-1') + 1)
  assert.deepEqual(tail, ['timeout', '90', 'bash', '-c', 'npm test'])
  const bad = ex.sh('exit 3', {})
  assert.equal(bad.ok, false)
  assert.equal(bad.code, 3)
})

// ── the egress check that gates any paid run ─────────────────────────────────
test('R-II2c: the egress check probes a non-allowed host directly and through the proxy, and the allowed hosts', () => {
  const denies = EGRESS_PROBES.filter((p) => p.expect === 'deny')
  assert.ok(denies.some((p) => !p.viaProxy) && denies.some((p) => p.viaProxy), 'a non-allowed host, both ways')
  assert.ok(EGRESS_PROBES.some((p) => p.expect === 'allow' && /registry\.npmjs\.org/.test(p.url)))
  for (const p of denies.filter((x) => x.viaProxy)) assert.doesNotMatch(p.url, /npmjs|anthropic/, 'a deny probe through the proxy targets a non-allowed host')
  assert.ok(denies.some((p) => !p.viaProxy && /registry\.npmjs\.org/.test(p.url)), 'even an allowed host is unreachable without the proxy')
  const direct = egressProbeArgs({ name: 'fb-probe', ...denies.find((p) => !p.viaProxy) })
  assert.ok(direct.includes('--noproxy') && direct[direct.indexOf('--noproxy') + 1] === '*', 'the direct probe bypasses the proxy')
})

test('R-II2c: egressVerdict fails unless every deny probe failed and every allow probe succeeded', () => {
  const ok = EGRESS_PROBES.map((p) => ({ ...p, exit: p.expect === 'deny' ? 56 : 0, http: p.expect === 'deny' ? '403' : '200' }))
  assert.equal(egressVerdict(ok).ok, true)
  const leak = ok.map((r) => (r.expect === 'deny' && !r.viaProxy ? { ...r, exit: 0, http: '200' } : r))
  const v = egressVerdict(leak)
  assert.equal(v.ok, false)
  assert.match(v.failures.join('\n'), /reachable/)
  const blocked = ok.map((r) => (r.expect === 'allow' ? { ...r, exit: 56, http: '403' } : r))
  assert.equal(egressVerdict(blocked).ok, false)
  assert.equal(egressVerdict([]).ok, false, 'no probes is not a pass')
})

test('R-II2c: the zero-spend key check passes the key by name and only lists models', () => {
  const a = authProbeArgs('fb-auth')
  assert.equal(a[a.indexOf(KEY_NAME) - 1], '-e')
  assert.ok(!a.some((x) => x.startsWith(`${KEY_NAME}=`) || /sk-ant/.test(x)), 'no key value on the command line')
  const script = a[a.length - 1]
  assert.match(script, /\/v1\/models/)
  assert.doesNotMatch(script, /\/v1\/messages|\/v1\/complete/, 'no request that spends tokens')
  // Review finding (2026-12-17): the key value must not reach curl's argv inside the container either.
  assert.doesNotMatch(script, /-H "x-api-key: \$ANTHROPIC_API_KEY"/, 'no key expanded onto a command line')
  assert.match(script, /--config -/, 'the header goes to curl on stdin')
})
