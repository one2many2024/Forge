// Container execution for the benchmark (PROTOCOL-AMENDMENT-2026-12-17 §4). The docker command
// lines are built by pure functions, and the executor takes an injected `docker(args, opts)` so all
// of it is testable without Docker or a network.
//
// Shape of one run: an internal network NET with no route out; an egress proxy PROXY on NET and on
// the bridge (bench/container/egress-proxy.mjs); one run container per run on NET only, with the
// task copy copied in at WORK and the run's output dir mounted at OUT. The only credential, the
// Anthropic API key, is passed BY NAME to the `claude` session's `docker exec` and to nothing else.
import { spawnSync } from 'node:child_process'
import path from 'node:path'

export const NET = 'forge-bench-internal'
export const PROXY = 'forge-bench-proxy'
export const PROXY_PORT = 3128
export const WORK = '/work/repo'
export const OUT = '/out'
export const FORGE_IN_IMAGE = '/opt/forge'
export const BABYSITTER_IN_IMAGE = '/opt/babysitter'
export const KEY_NAME = 'ANTHROPIC_API_KEY'
export const USER = 'node'
export const PROFILE = `container: internal Docker network ${NET}, egress only via allowlisting proxy to registry.npmjs.org:443 and api.anthropic.com:443`

// Non-secret environment of every run container.
export function containerEnv() {
  const proxy = `http://${PROXY}:${PROXY_PORT}`
  return {
    HTTPS_PROXY: proxy, HTTP_PROXY: proxy, https_proxy: proxy, http_proxy: proxy, NO_PROXY: 'localhost,127.0.0.1', no_proxy: 'localhost,127.0.0.1',
    npm_config_proxy: proxy, npm_config_https_proxy: proxy,
    CI: '1', NO_UPDATE_NOTIFIER: '1', npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false',
    CLAUDE_CONFIG_DIR: `${OUT}/claude-config`, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1',
  }
}
const envFlags = (env) => Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`])

export const networkCreateArgs = () => ['network', 'create', '--internal', NET]
export const proxyRunArgs = (image) => ['run', '-d', '--name', PROXY, '--network', 'bridge', '--memory', '256m', image, 'node', `${FORGE_IN_IMAGE}/bench/container/egress-proxy.mjs`, '--port', String(PROXY_PORT)]
export const proxyConnectArgs = () => ['network', 'connect', NET, PROXY]

export function runnerRunArgs({ name, image, outDir }) {
  return ['run', '-d', '--name', name, '--network', NET, '--memory', '8g', '--pids-limit', '4096', '--cap-drop', 'ALL', '--cap-add', 'CHOWN', '--cap-add', 'DAC_OVERRIDE', '--cap-add', 'FOWNER',
    '--security-opt', 'no-new-privileges', '-v', `${String(outDir).replace(/\\/g, '/')}:${OUT}`, ...envFlags(containerEnv()), image, 'sleep', 'infinity']
}

export function execArgs({ name, argv, user = USER, workdir = WORK, env = {}, passEnv = [], stdin = false }) {
  return ['exec', ...(stdin ? ['-i'] : []), '-u', user, '-w', workdir, ...envFlags(env), ...passEnv.flatMap((k) => ['-e', k]), name, ...argv]
}
export const shExecArgs = ({ name, cmd, timeoutSec }) => execArgs({ name, argv: ['timeout', String(timeoutSec), 'bash', '-c', cmd] })

// The arm's session: the key by name (docker copies the value from its own client environment),
// FORGE_BENCH=1 for the Forge arm only.
export function sessionExecArgs({ name, arm, claudeArgv, timeoutSec }) {
  return execArgs({ name, argv: ['timeout', String(timeoutSec), 'claude', ...claudeArgv], env: arm === 'baseline' ? {} : { FORGE_BENCH: '1' }, passEnv: [KEY_NAME] })
}

// The docker CLI's own environment: what it needs to find the daemon and its config, nothing else;
// the API key only for a session exec.
const CLIENT_KEEP = ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'ComSpec', 'COMSPEC', 'TEMP', 'TMP', 'HOME', 'USERPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA', 'ProgramData', 'ProgramFiles', 'ProgramW6432', 'DOCKER_HOST', 'DOCKER_CONFIG', 'DOCKER_CONTEXT', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY']
export function dockerClientEnv(source = process.env, { withKey = false } = {}) {
  const out = {}
  for (const k of CLIENT_KEEP) if (source[k] != null) out[k] = source[k]
  if (withKey) {
    if (!source[KEY_NAME]) throw new Error(`${KEY_NAME} is not set in the runner's environment; refusing to start a session`)
    out[KEY_NAME] = source[KEY_NAME]
  }
  return out
}

// A path inside the work dir: relative, no climbing out.
export function safeRel(rel) {
  const p = String(rel || '').replace(/\\/g, '/')
  if (!p || p.startsWith('/') || /^[A-Za-z]:/.test(p)) throw new Error(`unsafe path for the container: ${rel}`)
  const norm = path.posix.normalize(p)
  if (norm === '.' || norm === '..' || norm.startsWith('../') || p.split('/').includes('..')) throw new Error(`unsafe path for the container: ${rel}`)
  return norm
}

// The real docker: spawnSync with the allowlisted client env.
export function realDocker(args, { input, timeoutMs = 30 * 60_000, withKey = false } = {}) {
  const r = spawnSync('docker', args, { input, env: dockerClientEnv(process.env, { withKey }), timeout: timeoutMs, maxBuffer: 256 << 20, windowsHide: true })
  return { status: r.status, stdout: r.stdout || Buffer.alloc(0), stderr: r.stderr || Buffer.alloc(0), timedOut: !!(r.error && r.error.code === 'ETIMEDOUT'), error: r.error }
}

// containerExecutor({ name, docker }) -> the executor interface runOne/grade use (see workspace.mjs
// hostExecutor): sh, read, write, rm, git. Every command runs as the unprivileged user in WORK.
export function containerExecutor({ name, docker = realDocker, dispose = null }) {
  const abs = (rel) => `${WORK}/${safeRel(rel)}`
  return {
    kind: 'container',
    name,
    sh(cmd, { timeoutMs = 10 * 60_000 } = {}) {
      const t0 = Date.now()
      const r = docker(shExecArgs({ name, cmd, timeoutSec: Math.max(1, Math.round(timeoutMs / 1000)) }), { timeoutMs: timeoutMs + 60_000 })
      const out = `${r.stdout || ''}${r.stderr || ''}`
      return { ok: r.status === 0, code: r.status, timedOut: r.status === 124 || !!r.timedOut, ms: Date.now() - t0, tail: out.slice(-4000) }
    },
    read(rel) {
      const r = docker(execArgs({ name, argv: ['sh', '-c', 'test -f "$1" && cat "$1"', '_', abs(rel)] }))
      return r.status === 0 ? Buffer.from(r.stdout) : null
    },
    write(rel, buf) {
      const r = docker(execArgs({ name, argv: ['sh', '-c', 'mkdir -p "$(dirname "$1")" && cat > "$1"', '_', abs(rel)], stdin: true }), { input: buf })
      if (r.status !== 0) throw new Error(`write ${rel} in ${name} failed: ${String(r.stderr).slice(-300)}`)
    },
    rm(rel) {
      docker(execArgs({ name, argv: ['rm', '-f', '--', abs(rel)] }))
    },
    git(args) {
      const r = docker(execArgs({ name, argv: ['git', ...args] }))
      if (r.status !== 0) throw new Error(`git ${args.join(' ')} in ${name} failed: ${String(r.stderr).slice(-300)}`)
      return String(r.stdout).trim()
    },
    dispose: dispose || (() => { docker(['rm', '-f', name]) }),
  }
}

// ── egress check (gates every paid run) ─────────────────────────────────────
export const EGRESS_PROBES = Object.freeze([
  { url: 'https://example.com/', viaProxy: false, expect: 'deny' },
  { url: 'https://example.com/', viaProxy: true, expect: 'deny' },
  { url: 'https://github.com/', viaProxy: true, expect: 'deny' },
  { url: 'https://registry.npmjs.org/', viaProxy: false, expect: 'deny' },
  { url: 'https://1.1.1.1/', viaProxy: false, expect: 'deny' }, // by IP: no route out even without DNS
  { url: 'https://registry.npmjs.org/-/ping', viaProxy: true, expect: 'allow' },
  { url: 'https://api.anthropic.com/', viaProxy: true, expect: 'allow' },
])
export function egressProbeArgs({ name, url, viaProxy }) {
  return execArgs({ name, argv: ['curl', '-sS', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '15', ...(viaProxy ? [] : ['--noproxy', '*']), url] })
}
// results: probes with { exit, http }. A deny probe must fail (non-zero exit); an allow probe must
// get an HTTP answer (exit 0, status 100-499: 401/404 from the API root without a key is fine).
export function egressVerdict(results) {
  const failures = []
  if (!results || !results.length) return { ok: false, failures: ['no probe ran'] }
  for (const r of results) {
    const code = Number(r.http)
    if (r.expect === 'deny' && r.exit === 0) failures.push(`${r.url} ${r.viaProxy ? 'via the proxy' : 'directly'} is reachable (HTTP ${r.http}); it must not be`)
    if (r.expect === 'allow' && !(r.exit === 0 && code >= 100 && code < 500)) failures.push(`${r.url} via the proxy is not reachable (exit ${r.exit}, HTTP ${r.http})`)
  }
  for (const want of ['deny', 'allow']) if (!results.some((r) => r.expect === want)) failures.push(`no ${want} probe ran`)
  return { ok: failures.length === 0, failures }
}

// Zero-spend check that the key authenticates through the proxy: list models (no tokens used).
// The key goes in by name; curl reads it from the container process's own environment.
export function authProbeArgs(name) {
  return execArgs({ name, passEnv: [KEY_NAME], argv: ['sh', '-c', 'curl -sS -o /dev/null -w "%{http_code}" --max-time 20 -H "x-api-key: $ANTHROPIC_API_KEY" -H "anthropic-version: 2023-06-01" https://api.anthropic.com/v1/models'] })
}
