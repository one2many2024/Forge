// Docker orchestration for container runs (PROTOCOL-AMENDMENT-2026-12-17 §4): image build, the
// internal network and the egress proxy, the egress check, and one container per run. The command
// lines come from container.mjs (unit-tested); this module only sequences them, so it is exercised
// by the zero-spend dry run (`bench/run.mjs --egress-check-only`), not by unit tests.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  NET, PROXY, WORK, USER, FORGE_IN_IMAGE, BABYSITTER_IN_IMAGE, PROFILE, realDocker, networkCreateArgs, proxyRunArgs, proxyConnectArgs,
  runnerRunArgs, execArgs, containerExecutor, EGRESS_PROBES, egressProbeArgs, egressVerdict, authProbeArgs,
} from './container.mjs'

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
export function egressCheck({ image, outDir }) {
  const name = containerName('egress-probe')
  realDocker(['rm', '-f', name])
  fs.mkdirSync(outDir, { recursive: true })
  must(realDocker(runnerRunArgs({ name, image, outDir })), 'start the probe container')
  try {
    const results = EGRESS_PROBES.map((p) => {
      const r = realDocker(egressProbeArgs({ name, ...p }), { timeoutMs: 60_000 })
      return { ...p, exit: r.status, http: String(r.stdout).trim() || null, stderr: String(r.stderr).trim().slice(-200) }
    })
    return { ...egressVerdict(results), results, profile: PROFILE, at: new Date().toISOString() }
  } finally { realDocker(['rm', '-f', name]) }
}

// authCheck: the key authenticates against the API through the proxy (HTTP 200 on /v1/models).
export function authCheck({ image, outDir }) {
  const name = containerName('auth-probe')
  realDocker(['rm', '-f', name])
  fs.mkdirSync(outDir, { recursive: true })
  must(realDocker(runnerRunArgs({ name, image, outDir })), 'start the auth probe container')
  try {
    const r = realDocker(authProbeArgs(name), { withKey: true, timeoutMs: 60_000 })
    return { ok: r.status === 0 && String(r.stdout).trim() === '200', exit: r.status, http: String(r.stdout).trim() || null }
  } finally { realDocker(['rm', '-f', name]) }
}

export const proxyLog = () => String(realDocker(['logs', PROXY]).stdout)

// startRun: a fresh container for one run, the task copy copied in (no mount), owned by the
// unprivileged user. dispose() records the arm's final diff in the output dir, then removes it.
export function startRun({ runId, dir, image, outDir }) {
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
        const d = realDocker(execArgs({ name, argv: ['sh', '-c', 'git add -A -N . >/dev/null 2>&1; git diff "$1"', '_', base] }), { timeoutMs: 120_000 })
        fs.writeFileSync(path.join(outDir, 'final.diff'), d.stdout || '')
      } finally { realDocker(['rm', '-f', name]) }
    },
  })
}

export const PLUGIN_DIRS_IN_IMAGE = [FORGE_IN_IMAGE, BABYSITTER_IN_IMAGE]
