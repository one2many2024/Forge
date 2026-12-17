// Docker orchestration for container runs (PROTOCOL-AMENDMENT-2026-12-17 §4): image build, the
// internal network and the egress proxy, the egress check, and one container per run. The command
// lines come from container.mjs (unit-tested); this module only sequences them, so it is exercised
// by the zero-spend dry run (`bench/run.mjs --egress-check-only`), not by unit tests.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  NET, PROXY, GRADER_NET, GRADER_PROXY, WORK, USER, FORGE_IN_IMAGE, BABYSITTER_IN_IMAGE, PROFILE, realDocker, networkCreateArgs, proxyRunArgs, proxyConnectArgs,
  runnerRunArgs, execArgs, containerExecutor, graderAuthProbeArgs, EGRESS_PROBES, GRADER_EGRESS_PROBES, NO_NETWORK_PROBES, egressProbeArgs, egressVerdict, authProbeArgs,
} from './container.mjs'
import { GRADER_ALLOW } from '../container/egress-proxy.mjs'

const must = (r, what) => {
  if (r.status !== 0) throw new Error(`${what} failed (exit ${r.status}): ${String(r.stderr || r.stdout).slice(-600)}`)
  return String(r.stdout).trim()
}
export const containerName = (runId) => `fb-${String(runId).toLowerCase().replace(/[^a-z0-9_.-]/g, '-')}`.slice(0, 63)

// buildImage: the Forge tree at HEAD (git archive, so only committed files) and the babysitter
// plugin copied into a context outside every repository; Claude Code and the babysitter SDK pinned.
export function buildImage({ forgeRoot, babysitterDir, ctxRoot, claudeCodeVersion, babysitterSdkVersion, log = console.log }) {
  const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: forgeRoot }).toString().trim()
  const ctx = path.join(ctxRoot, `image-ctx-${commit}`)
  fs.rmSync(ctx, { recursive: true, force: true })
  fs.mkdirSync(ctx, { recursive: true })
  execFileSync('git', ['-c', 'core.autocrlf=false', 'archive', '--format=tar', '-o', path.join(ctx, 'forge.tar'), 'HEAD'], { cwd: forgeRoot })
  fs.cpSync(babysitterDir, path.join(ctx, 'babysitter'), { recursive: true, filter: (p) => !/[\\/]\.in_use([\\/]|$)/.test(p) })
  fs.copyFileSync(path.join(forgeRoot, 'bench', 'container', 'Dockerfile'), path.join(ctx, 'Dockerfile'))
  const image = `forge-bench:${commit}`
  log(`[bench] building ${image} (Claude Code ${claudeCodeVersion}, babysitter SDK ${babysitterSdkVersion})`)
  must(realDocker(['build', '-q', '-t', image, '--build-arg', `CLAUDE_CODE_VERSION=${claudeCodeVersion}`, '--build-arg', `BABYSITTER_SDK_VERSION=${babysitterSdkVersion}`, ctx], { timeoutMs: 30 * 60_000 }), 'docker build')
  const inImage = must(realDocker(['run', '--rm', '--network', 'none', image, 'claude', '--version']), 'claude --version in the image')
  return { image, commit, claudeCodeVersion: inImage }
}

export function teardownNetwork() {
  realDocker(['rm', '-f', PROXY])
  realDocker(['network', 'rm', NET])
}

export function setupNetwork(image) {
  teardownNetwork()
  must(realDocker(networkCreateArgs()), 'docker network create --internal')
  must(realDocker(proxyRunArgs(image)), 'start the egress proxy')
  must(realDocker(proxyConnectArgs()), 'connect the egress proxy to the internal network')
}

// The egress check that gates any paid run: from a container on the internal network, every deny
// probe must fail and every allow probe must answer.
export function egressCheck({ image, outDir, grader = false }) {
  const name = containerName(grader ? 'grader-egress-probe' : 'egress-probe')
  realDocker(['rm', '-f', name])
  fs.mkdirSync(outDir, { recursive: true })
  must(realDocker(runnerRunArgs({ name, image, outDir, ...(grader ? { network: GRADER_NET, proxy: GRADER_PROXY } : {}) })), 'start the probe container')
  try {
    const results = probe(name, grader ? GRADER_EGRESS_PROBES : EGRESS_PROBES)
    return { ...egressVerdict(results), results, profile: grader ? `grader: internal Docker network ${GRADER_NET}, egress only to ${GRADER_ALLOW.join(', ')}` : PROFILE, at: new Date().toISOString() }
  } finally { realDocker(['rm', '-f', name]) }
}
const probe = (name, probes) => probes.map((p) => {
  const r = realDocker(egressProbeArgs({ name, ...p }), { timeoutMs: 60_000 })
  return { ...p, exit: r.status, http: String(r.stdout).trim() || null, stderr: String(r.stderr).trim().slice(-200) }
})

// The grader's own network (PROTOCOL v2 §4): a second internal network whose proxy allows the OpenAI
// API only. The arms' network never gets that host.
export function teardownGraderNetwork() {
  realDocker(['rm', '-f', GRADER_PROXY])
  realDocker(['network', 'rm', GRADER_NET])
}
export function setupGraderNetwork(image) {
  teardownGraderNetwork()
  must(realDocker(networkCreateArgs(GRADER_NET)), 'docker network create --internal (grader)')
  must(realDocker(proxyRunArgs(image, { name: GRADER_PROXY, allow: GRADER_ALLOW })), 'start the grader egress proxy')
  must(realDocker(proxyConnectArgs(GRADER_NET, GRADER_PROXY)), 'connect the grader proxy to its internal network')
}

// isolate(name): take a run container off every network before grading or proofs, then prove it has
// no way out (every probe must fail). Throws when it can still reach anything.
export function isolate(name) {
  const nets = must(realDocker(['inspect', '-f', '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}', name]), `inspect ${name}`).split(/\s+/).filter(Boolean)
  for (const n of nets) must(realDocker(['network', 'disconnect', '-f', n, name]), `disconnect ${name} from ${n}`)
  const results = probe(name, NO_NETWORK_PROBES)
  const v = egressVerdict(results, { allowNone: true })
  if (!v.ok) throw new Error(`${name} still has network after disconnect: ${v.failures.join('; ')}`)
  return { disconnected: nets, probes: results }
}

// The grader container: on the grader network, the output dir mounted; the call is graderExecArgs.
export function startGrader({ image, outDir, name = containerName('grader') }) {
  realDocker(['rm', '-f', name])
  fs.mkdirSync(outDir, { recursive: true })
  must(realDocker(runnerRunArgs({ name, image, outDir, network: GRADER_NET, proxy: GRADER_PROXY })), `start ${name}`)
  return { name, dispose: () => realDocker(['rm', '-f', name]) }
}

// authCheck: the key authenticates against the API through the proxy (HTTP 200 on /v1/models).
export function authCheck({ image, outDir }) {
  const name = containerName('auth-probe')
  realDocker(['rm', '-f', name])
  fs.mkdirSync(outDir, { recursive: true })
  must(realDocker(runnerRunArgs({ name, image, outDir })), 'start the auth probe container')
  try {
    const r = realDocker(authProbeArgs(name), { withKey: 'arm', timeoutMs: 60_000 })
    return { ok: r.status === 0 && String(r.stdout).trim() === '200', exit: r.status, http: String(r.stdout).trim() || null }
  } finally { realDocker(['rm', '-f', name]) }
}

export function graderAuthCheck({ image, outDir }) {
  const g = startGrader({ image, outDir, name: containerName('grader-auth-probe') })
  try {
    const r = realDocker(graderAuthProbeArgs(g.name), { withKey: 'grader', timeoutMs: 60_000 })
    return { ok: r.status === 0 && String(r.stdout).trim() === '200', exit: r.status, http: String(r.stdout).trim() || null }
  } finally { g.dispose() }
}

export const proxyLog = (name = PROXY) => String(realDocker(['logs', name]).stdout)

// startRun: a fresh container for one run, the task copy copied in (no mount), owned by the
// unprivileged user. dispose() records the arm's final diff in the output dir, then removes it.
export function startRun({ runId, dir, image, outDir, diffName = 'final.diff' }) {
  const name = containerName(runId)
  fs.mkdirSync(outDir, { recursive: true })
  realDocker(['rm', '-f', name])
  must(realDocker(runnerRunArgs({ name, image, outDir })), `start ${name}`)
  try {
    must(realDocker(['cp', `${dir}${path.sep}.`, `${name}:${WORK}`], { timeoutMs: 10 * 60_000 }), `copy the task into ${name}`)
    must(realDocker(execArgs({ name, argv: ['chown', '-R', `${USER}:${USER}`, '/work'], user: 'root', workdir: '/' })), `chown in ${name}`)
    const remotes = must(realDocker(execArgs({ name, argv: ['git', 'remote'] })), 'git remote')
    if (remotes) throw new Error(`run copy in ${name} has a git remote (${remotes}); refusing`)
  } catch (e) { realDocker(['rm', '-f', name]); throw e }
  const base = must(realDocker(execArgs({ name, argv: ['git', 'rev-parse', 'HEAD'] })), 'git rev-parse')
  return containerExecutor({
    name,
    docker: realDocker,
    dispose: () => {
      try {
        const d = realDocker(execArgs({ name, argv: ['sh', '-c', 'git add -A -N . >/dev/null 2>&1; git diff --binary "$1"', '_', base] }), { timeoutMs: 120_000 })
        fs.writeFileSync(path.join(outDir, diffName), d.stdout || '')
      } finally { realDocker(['rm', '-f', name]) }
    },
  })
}

export const PLUGIN_DIRS_IN_IMAGE = [FORGE_IN_IMAGE, BABYSITTER_IN_IMAGE]
