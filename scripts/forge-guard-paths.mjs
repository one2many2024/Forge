// forge-guard-paths.mjs — command prefixes and path resolution for the destructive-command guard
// (scripts/forge-guard.mjs). Pure and dependency-free: no fs, env or spawn.

import path from 'node:path'
import { SUBST } from './forge-guard-lex.mjs'

const DRIVE_RE = /^[A-Za-z]:[\\/]/

// ── prefixes ─────────────────────────────────────────────────────────────────

export const cmdName = (w) => String(w).split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase()
const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/
const SUDO_VALUE = new Set(['-u', '-g', '-h', '-p', '-C', '-U', '-r', '-t', '-D', '-T', '-R',
  '--user', '--group', '--host', '--prompt', '--chdir', '--other-user', '--role', '--type', '--close-from', '--chroot'])

// Skip leading options of a prefix command. `valued` lists the options that take a separate value.
function skipOptions(argv, k, valued = new Set()) {
  while (k < argv.length && argv[k].startsWith('-') && argv[k] !== '-') {
    if (argv[k] === '--') return k + 1
    k += valued.has(argv[k]) ? 2 : 1
  }
  return k
}

// Shell reserved words that can open a simple command (`if x; then rm …`, `do rm …`, `! rm …`).
const RESERVED = new Set(['if', 'then', 'do', 'else', 'elif', 'while', 'until', '!', '{', '}'])
const NPX_VALUE = new Set(['-p', '--package', '-c', '--call'])
const NPM_EXEC_VALUE = new Set(['-p', '--package', '-c', '--call', '-w', '--workspace'])
// `vercel@latest` → `vercel`, `@scope/pkg@1.2` → `@scope/pkg`; a bare `@scope/pkg` is kept.
const stripVersion = (w) => w.replace(/^(@?[^@]+)@[^/]*$/, '$1')

function skipEnv(a, k) {
  while (k < a.length) {
    const w = a[k]
    if (w === '--') return k + 1
    if (w === '-u' || w === '--unset' || w === '-C' || w === '--chdir' || w === '-S' || w === '--split-string') { k += 2; continue }
    if (w.startsWith('-') || ASSIGN_RE.test(w)) { k++; continue }
    break
  }
  return k
}

// Index just past the prefix at a[k] ({ k, pkg } where pkg = it runs a package by name), or null
// when a[k] is not a prefix. `command -v` / `-V` only look a name up: { k: -1 } (nothing runs).
function prefixEnd(a, k) {
  const name = cmdName(a[k])
  const next = a[k + 1]
  if (name === 'sudo') return { k: skipOptions(a, k + 1, SUDO_VALUE) }
  if (name === 'command') return next === '-v' || next === '-V' ? { k: -1 } : { k: k + (next === '-p' ? 2 : 1) }
  if (name === 'time') return { k: k + (next === '-p' ? 2 : 1) }
  if (name === 'nohup') return { k: k + 1 }
  if (name === 'exec') return { k: skipOptions(a, k + 1, new Set(['-a'])) }
  if (name === 'env') return { k: skipEnv(a, k + 1) }
  if (name === 'npx') return { k: skipOptions(a, k + 1, NPX_VALUE), pkg: true }
  if (name === 'bunx') return { k: skipOptions(a, k + 1), pkg: true }
  if (name === 'pnpm' && (next === 'dlx' || next === 'exec')) return { k: skipOptions(a, k + 2, new Set(['--package'])), pkg: true }
  if (name === 'yarn' && next === 'dlx') return { k: skipOptions(a, k + 2, new Set(['-p', '--package'])), pkg: true }
  if (name === 'npm' && (next === 'exec' || next === 'x')) return { k: skipOptions(a, k + 2, NPM_EXEC_VALUE), pkg: true }
  return null
}

// Strip VAR=value assignments, shell reserved words and the wrappers that run their arguments as
// the command (sudo, command, time, nohup, exec, env, npx, bunx, pnpm dlx/exec, yarn dlx, npm
// exec). A package runner's `@version` suffix is dropped from the name it runs. `command -v` and
// `command -V` only look a name up, so they return [] (nothing runs). Never mutates `argv`.
export function stripPrefixes(argv) {
  let k = 0
  let pkg = false
  for (let pass = 0; pass < 32 && k < argv.length; pass++) {
    const start = k
    while (k < argv.length && (ASSIGN_RE.test(argv[k]) || RESERVED.has(argv[k]))) k++
    if (k >= argv.length) break
    const end = prefixEnd(argv, k)
    if (end && end.k === -1) return []
    if (end) { k = end.k; pkg = Boolean(end.pkg) }
    if (k === start) break
  }
  const out = argv.slice(k)
  if (pkg && out.length) out[0] = stripVersion(out[0])
  return out
}

// ── paths ────────────────────────────────────────────────────────────────────

const isWinMode = (ctx, p) => ctx.platform === 'win32' || DRIVE_RE.test(ctx.repoRoot || '') || DRIVE_RE.test(p || '')
const MISSING = '\u0000'

// `pwd` is the directory $PWD stands for at this point of the command: the tracked cwd after any
// earlier cd, or null when that cd could not be followed (then $PWD is unresolved).
function expandWord(word, ctx, pwd) {
  if (word.includes(SUBST)) return null
  let s = word
  const home = ctx.home ? String(ctx.home) : MISSING
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = home + s.slice(1)
  else if (s.startsWith('~')) return null
  s = s.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, () => home)
  s = s.replace(/\$\{PWD\}|\$PWD(?![A-Za-z0-9_])/g, () => (pwd ? String(pwd) : MISSING))
  s = s.replace(/%USERPROFILE%/gi, () => home)
  if (s.includes('$') || s.includes(MISSING) || /%[A-Za-z_][A-Za-z0-9_]*%/.test(s)) return null
  return s
}

function normPosix(s) {
  const drive = /^[A-Z]:/.exec(s)
  const rest = path.posix.normalize(drive ? s.slice(2) : s)
  const trimmed = rest.length > 1 && rest.endsWith('/') ? rest.slice(0, -1) : rest
  return drive ? drive[0] + trimmed : trimmed
}

// Absolute, normalised form of an already-expanded path, or null when it can't be resolved.
function toAbsolute(s, win, base) {
  let p = s
  if (win) {
    p = p.replace(/\\/g, '/')
    const msys = /^\/([A-Za-z])(\/|$)/.exec(p)
    if (msys) p = `${msys[1].toUpperCase()}:/${p.slice(msys[0].length)}`
    if (/^[A-Za-z]:(?!\/)/.test(p)) return null
    p = p.replace(/^([a-z]):/, (_, d) => `${d.toUpperCase()}:`)
  }
  const absolute = p.startsWith('/') || /^[A-Z]:\//.test(p)
  if (!absolute) {
    if (!base) return null
    p = `${base}/${p}`
  }
  return normPosix(p)
}

function baseDirs(ctx) {
  const win = isWinMode(ctx)
  const repo = ctx.repoRoot ? toAbsolute(String(ctx.repoRoot), win, null) : null
  const cwd = ctx.cwd ? toAbsolute(String(ctx.cwd), win, repo) : repo
  const home = ctx.home ? toAbsolute(String(ctx.home), win || DRIVE_RE.test(String(ctx.home)), null) : null
  return { repo, cwd, home }
}

const same = (a, b, win) => (win ? a.toLowerCase() === b.toLowerCase() : a === b)
function within(p, root, win) {
  const a = win ? p.toLowerCase() : p
  const r = win ? root.toLowerCase() : root
  return a === r || a.startsWith(r.endsWith('/') ? r : `${r}/`)
}

const isFsRoot = (p) => p === '/' || /^[A-Z]:\/$/i.test(p)

// The directories a relative path may resolve against: the session cwd, plus every directory an
// earlier cd/pushd in the same command may have moved to (null = a cd the guard could not follow).
export const cwdsOf = (ctx) => ctx.cwds || [ctx.dirs.cwd]
const MAX_CWDS = 8
const SEVERITY = { inside: 0, norepo: 1, root: 2, git: 3, unresolved: 4, outside: 5 }

// Parent of a normalised absolute path ('/a/b' → '/a', 'C:/a' → 'C:/'); a root is its own parent.
function parentOf(p) {
  if (isFsRoot(p)) return p
  const head = p.slice(0, p.lastIndexOf('/'))
  return head === '' ? '/' : /^[A-Za-z]:$/.test(head) ? `${head}/` : head
}

// The path with its deepest existing ancestor resolved through ctx.realpath (symlinks, junctions)
// and the rest appended. Without ctx.realpath, or when nothing resolves, the lexical path is kept.
function realOf(abs, ctx, win) {
  if (!ctx.realpath || abs === null) return abs
  const tail = []
  let head = abs
  for (let i = 0; i < 4096; i++) {
    let real = null
    try { real = ctx.realpath(head) } catch { real = null }
    const r = typeof real === 'string' && real ? toAbsolute(real, win || DRIVE_RE.test(real), null) : null
    if (r) return tail.length ? normPosix(`${r}/${tail.reverse().join('/')}`) : r
    const parent = parentOf(head)
    if (parent === head) return abs
    tail.push(head.slice(parent.length).replace(/^\//, ''))
    head = parent
  }
  return abs
}

function classOfAbs(lexical, ctx, win) {
  if (lexical === null) return 'unresolved'
  const abs = realOf(lexical, ctx, win)
  const { home } = ctx.dirs
  const repo = ctx.dirs.realRepo || ctx.dirs.repo
  if (!repo) {
    const danger = isFsRoot(abs) || (home && within(home, abs, win))
    return danger ? 'outside' : 'norepo'
  }
  if (!within(abs, repo, win)) return 'outside'
  if (same(abs, repo, win)) return 'root'
  if (within(abs, `${repo}/.git`, win)) return 'git'
  return 'inside'
}

// Classify one rm/find target: inside | root | git | outside | unresolved | norepo. A relative
// target takes the worst class over every possible cwd.
export function targetClass(word, ctx) {
  let worst = 'inside'
  for (const base of cwdsOf(ctx)) {
    const c = targetClassAt(word, ctx, base)
    if (SEVERITY[c] > SEVERITY[worst]) worst = c
  }
  return worst
}

// One target against one cwd (null = after a cd the guard could not follow).
function targetClassAt(word, ctx, base) {
  const expanded = expandWord(word, ctx, base)
  if (expanded === null) return 'unresolved'
  const win = isWinMode(ctx, expanded)
  const s = win ? expanded.replace(/\\/g, '/') : expanded
  let target = s
  const parts = s.split('/')
  const gi = parts.findIndex((part) => /[*?[{]/.test(part))
  if (gi >= 0) {
    // `..` in or after the glob/brace component (src/{..,x}, src/*..*/x) can climb anywhere.
    if (parts.slice(gi).some((part) => part.includes('..'))) return 'unresolved'
    target = gi === 0 ? '.' : `${parts.slice(0, gi).join('/')}/`
  }
  return classOfAbs(toAbsolute(target, win, base), ctx, win)
}

// Has an earlier cd/pushd moved somewhere outside this repository, or somewhere the guard could
// not follow? Then the branch read from the hook's cwd no longer applies.
export function cwdLeftRepo(ctx) {
  const win = isWinMode(ctx)
  return cwdsOf(ctx).some((d) => {
    const c = classOfAbs(d, ctx, win)
    return c !== 'inside' && c !== 'root' && c !== 'git'
  })
}

// The cwds after `seg` runs: a cd/pushd adds its target (resolved against each cwd), an
// unresolvable one (a variable, `-`, popd, pushd with no directory) adds null.
export function nextCwds(argv, ctx, cwds) {
  const name = argv.length ? cmdName(argv[0]) : ''
  if (name !== 'cd' && name !== 'pushd' && name !== 'popd' && name !== 'chdir') return cwds
  let k = 1
  while (k < argv.length && /^-[LPe@n]+$/.test(argv[k])) k++
  if (argv[k] === '--') k++
  let dest = argv[k]
  if (dest === undefined && (name === 'cd' || name === 'chdir')) dest = '~'
  const add = []
  if (name === 'popd' || dest === undefined || dest === '-') add.push(null)
  else {
    for (const base of cwds) {
      const expanded = expandWord(dest, ctx, base)
      add.push(expanded === null ? null : toAbsolute(expanded, isWinMode(ctx, expanded), base))
    }
  }
  const next = [...cwds]
  for (const d of add) if (!next.includes(d)) next.push(d)
  return next.length > MAX_CWDS ? [...next.slice(0, MAX_CWDS), null] : next
}

export function normaliseCtx(ctx = {}) {
  const branch = typeof ctx.branch === 'string' && ctx.branch && ctx.branch !== 'HEAD' ? ctx.branch : null
  const c = {
    repoRoot: ctx.repoRoot || null,
    home: ctx.home || null,
    unattended: ctx.unattended === true,
    cwd: ctx.cwd || ctx.repoRoot || null,
    branch,
    platform: ctx.platform || process.platform,
    // Optional (fs.realpathSync.native from the hook): resolves symlinks before the inside test.
    realpath: typeof ctx.realpath === 'function' ? ctx.realpath : null,
  }
  c.dirs = baseDirs(c)
  c.dirs.realRepo = c.dirs.repo ? realOf(c.dirs.repo, c, isWinMode(c)) : null
  return c
}
