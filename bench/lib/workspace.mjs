// Run copies and grading. Every command runs inside a copy under the bench root (never inside a
// repository), with the allowlisted environment from env.mjs.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync, execFileSync } from 'node:child_process'
import { cleanEnv } from './env.mjs'

export const BENCH_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..')
export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

const git = (cwd, args, opts = {}) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20, ...opts })

// Refuse any work directory inside a git repository other than its own: a copy must never sit in
// the Forge or a product repository.
export function assertOutsideRepos(dir, forbidden = []) {
  const d = path.resolve(dir).toLowerCase()
  for (const f of forbidden) {
    const r = path.resolve(f).toLowerCase()
    if (d === r || d.startsWith(r + path.sep)) throw new Error(`refusing to work inside ${f}: ${dir}`)
  }
}

// A fresh copy of a pinned source clone at `sha`, with no remote (nothing can be pushed) and a
// local branch `main` so /forge:ship has its usual base.
export function copyReal({ src, sha, dest }) {
  fs.rmSync(dest, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  // core.autocrlf=false: the copy is byte-exact with the commit, so it behaves the same when copied
  // into a Linux container as on the host.
  git(path.dirname(dest), ['clone', '-q', '-c', 'core.autocrlf=false', '--no-checkout', '--no-hardlinks', src, dest])
  git(dest, ['checkout', '-q', '-B', 'main', sha])
  git(dest, ['remote', 'remove', 'origin'])
  noRemote(dest)
  return dest
}

// A fresh copy of a fixture app as a new repository with one commit on `main`.
export function copyFixture({ src, dest }) {
  fs.rmSync(dest, { recursive: true, force: true })
  fs.cpSync(src, dest, { recursive: true, filter: (p) => !/[\\/](node_modules|\.next)([\\/]|$)/.test(p) })
  git(dest, ['init', '-q', '-b', 'main'])
  git(dest, ['config', 'core.autocrlf', 'false'])
  git(dest, ['add', '-A'])
  git(dest, ['-c', 'user.name=forge-bench', '-c', 'user.email=bench@localhost', 'commit', '-q', '-m', 'fixture base'])
  noRemote(dest)
  return dest
}

export function noRemote(dir) {
  const remotes = git(dir, ['remote']).toString().trim()
  if (remotes) throw new Error(`run copy has a git remote (${remotes}); refusing`)
}

export function sh(cmd, cwd, { timeoutMs = 10 * 60_000, env = cleanEnv() } = {}) {
  const t0 = Date.now()
  const r = spawnSync(cmd, { cwd, env, shell: true, encoding: 'utf8', timeout: timeoutMs, maxBuffer: 64 << 20, windowsHide: true })
  const out = `${r.stdout || ''}${r.stderr || ''}`
  return { ok: r.status === 0, code: r.status, timedOut: !!(r.error && r.error.code === 'ETIMEDOUT'), ms: Date.now() - t0, tail: out.slice(-4000) }
}

export const fileCmd = (tpl, file) => tpl.split('{file}').join(JSON.stringify(file.replace(/\\/g, '/')))

// Hidden test contents: real tasks read them from the merge commit of the pinned clone; fixture
// tasks from bench/hidden/<id>/. Each is checked against the frozen sha256.
export function hiddenContents(task, { src }) {
  return task.hiddenTests.map((h) => {
    const buf = task.kind === 'real'
      ? git(src, ['show', `${task.source.mergeSha}:${h.path}`])
      : fs.readFileSync(path.join(BENCH_DIR, 'hidden', task.id, h.path))
    const got = sha256(buf)
    if (got !== h.sha256) throw new Error(`hidden test ${h.path} hash ${got} != frozen ${h.sha256}`)
    return { path: h.path, buf }
  })
}

// The executor interface (also implemented by bench/lib/container.mjs containerExecutor): every
// command and file operation of a run goes through it, so the same grading code runs on the host
// (tests) or inside a container (the benchmark).
//   sh(cmd, { timeoutMs }) -> { ok, code, timedOut, ms, tail }; read(rel) -> Buffer | null;
//   write(rel, buf); rm(rel); git(args) -> stdout; dispose()
export function hostExecutor(dir, { env = cleanEnv() } = {}) {
  const at = (rel) => path.join(dir, rel)
  return {
    kind: 'host',
    dir,
    sh: (cmd, { timeoutMs } = {}) => sh(cmd, dir, { env, ...(timeoutMs ? { timeoutMs } : {}) }),
    read: (rel) => { try { return fs.readFileSync(at(rel)) } catch { return null } },
    write: (rel, buf) => { fs.mkdirSync(path.dirname(at(rel)), { recursive: true }); fs.writeFileSync(at(rel), buf) },
    rm: (rel) => fs.rmSync(at(rel), { force: true }),
    git: (args) => git(dir, args).toString().trim(),
    dispose: () => {},
  }
}

export function writeFiles(ex, files) {
  for (const f of files) ex.write(f.path, f.buf)
}

// Pre-existing tests back to their parent version (weakening a test does not count).
export function restorePreTests(ex, task, baseSha) {
  for (const p of task.preTests) {
    try { ex.git(['checkout', baseSha, '--', p]) } catch { /* deleted at base is impossible: preTests exist at base */ }
  }
}

export function runFiles(ex, task, files, opts = {}) {
  return files.map((f) => ({ path: f, ...pick(ex.sh(fileCmd(task.testCmd, f), opts)) }))
}
export function runChecks(ex, task, opts = {}) {
  return task.checks.map((c) => ({ name: c.name, ...pick(ex.sh(c.cmd, opts)) }))
}
const pick = (r) => ({ ok: r.ok, code: r.code, timedOut: r.timedOut, ms: r.ms, tail: r.ok ? '' : r.tail.slice(-1500) })

// grade(): hidden tests in, pre-existing tests restored, everything run. Pure decision in decide().
export function grade(ex, task, { src, baseSha, opts }) {
  restorePreTests(ex, task, baseSha)
  writeFiles(ex, hiddenContents(task, { src }))
  const hidden = runFiles(ex, task, task.hiddenTests.map((h) => h.path), opts)
  const pre = runFiles(ex, task, task.preTests, opts)
  const checks = runChecks(ex, task, opts)
  return { ...decide({ hidden, pre, checks }), hidden, pre, checks }
}

export function decide({ hidden, pre, checks }) {
  const hiddenPass = hidden.filter((h) => h.ok).length
  const regressions = pre.filter((p) => !p.ok).length
  const checksOk = checks.every((c) => c.ok)
  return {
    success: hidden.length > 0 && hiddenPass === hidden.length && regressions === 0 && checksOk,
    hiddenPassRate: hidden.length ? hiddenPass / hidden.length : 0,
    regressions,
    checksOk,
  }
}
