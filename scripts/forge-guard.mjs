#!/usr/bin/env node
// forge-guard.mjs — the destructive-command guard: a Claude Code PreToolUse hook on the Bash tool.
//
// hooks/hooks.json runs `node "${CLAUDE_PLUGIN_ROOT}/scripts/forge-guard.mjs"` before EVERY Bash
// call in every session where Forge is installed, not just Forge runs. It reads the hook JSON on
// stdin (tool_name, tool_input.command, cwd) and answers per the documented PreToolUse contract
// (https://code.claude.com/docs/en/hooks):
//   allow → prints NOTHING, exit 0. The call goes through the user's normal permission flow; the
//           guard never prints permissionDecision "allow", which would skip the user's prompt.
//   ask / deny → one line of {"hookSpecificOutput":{"hookEventName":"PreToolUse",
//           "permissionDecision":"ask"|"deny","permissionDecisionReason":"forge-guard [<rule>]: …"}}
//   error → fail-open: one stderr line `forge-guard: error, allowed: <message>`, no stdout, exit 0.
//
// It is a net for common destructive commands, not a sandbox: it reads the command text only
// (never files such as `psql -f x.sql`), knows nothing of shell functions or aliases, and any
// ambiguity that touches a rule keyword answers ask, never allow.
//
// Off switches: FORGE_GUARD=off in the environment, or `"guard": false` in <repo>/.a5c/forge.json.
// While <repo>/.a5c/forge/unattended exists and its mtime is under 6 hours old, every ask becomes a
// deny (nobody is there to answer during /forge:ship). commands/ship.md owns that marker:
//   node scripts/forge-guard.mjs --mark-unattended          # prints FORGE_UNATTENDED_RUN_ID=<id>
//   node scripts/forge-guard.mjs --clear-unattended <id>    # removes it only if it is <id>'s
//
// Dependency-free. Importing this module never reads stdin: main() runs only as the entry point.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'

export const MAX_UNWRAP_DEPTH = 4
export const UNATTENDED_MAX_AGE_MS = 6 * 60 * 60 * 1000
export const MARKER_REL = '.a5c/forge/unattended'

const rule = (id, decision, summary) => Object.freeze({ id, decision, summary })
export const RULES = Object.freeze([
  rule('rm-rf-inside', 'allow', 'recursive rm (with or without -f) whose every target is strictly inside the repo and not .git'),
  rule('rm-rf-repo-root', 'ask', 'recursive rm of the repo root itself (., ./, $PWD, ./*, *)'),
  rule('rm-rf-git-dir', 'ask', 'recursive rm of .git or anything inside it'),
  rule('rm-rf-outside', 'deny', 'recursive rm of /, a drive root, ~, $HOME, %USERPROFILE%, .. or any path outside the repo'),
  rule('rm-rf-unresolved', 'ask', 'recursive rm of a target with an unresolved variable, substitution, ~user, drive-relative path, a .. in or after a glob or brace, or a relative path after an unfollowable cd'),
  rule('rm-rf-no-repo', 'ask', 'recursive rm outside any git repository'),
  rule('git-push-mirror', 'deny', 'git push --mirror, with or without force (it can delete remote branches)'),
  rule('git-push-all-force', 'deny', 'git push --all with force'),
  rule('git-push-delete-protected', 'deny', 'deleting main or master on a remote (:main, --delete main, -d main)'),
  rule('git-push-force-protected', 'deny', 'force push (-f, --force, --force-with-lease, -fu, +refspec) to main or master'),
  rule('git-push-force-unknown-branch', 'ask', 'force push with no target while the current branch cannot be read'),
  rule('git-push-force-other', 'allow', 'force push to any other branch'),
  rule('git-reset-hard', 'ask', 'git reset --hard'),
  rule('git-clean-force', 'ask', 'git clean -f / --force / -fdx'),
  rule('git-discard-worktree', 'ask', 'git checkout -- <paths>, git checkout ., or a git restore that touches the worktree'),
  rule('find-delete-outside', 'ask', 'find … -delete with a start path outside the repo or unresolved'),
  rule('xargs-rm', 'ask', 'xargs … rm …'),
  rule('sql-destructive', 'deny', 'DROP TABLE/SCHEMA/DATABASE, TRUNCATE, or DELETE FROM without WHERE through psql, mysql, sqlite3, supabase db execute or prisma db execute'),
  rule('supabase-reset-remote', 'deny', 'supabase db reset --linked or --db-url'),
  rule('supabase-reset-local', 'ask', 'supabase db reset (local)'),
  rule('vercel-prod', 'deny', 'vercel --prod, --target production, promote, rm, remove'),
  rule('variable-command', 'ask', 'the command name is itself a variable or substitution'),
  rule('eval-variable', 'ask', 'eval of only variables'),
  rule('unwrap-depth', 'ask', `wrapping (bash -c, eval, $( )) nested deeper than ${MAX_UNWRAP_DEPTH}`),
  rule('unparsable', 'ask', 'unbalanced quotes or an unterminated substitution'),
  rule('unterminated-heredoc', 'ask', 'a heredoc with no terminator'),
  rule('shell-stdin', 'ask', 'a shell reading its script from a pipe whose text is not a literal echo or printf'),
  rule('none', 'allow', 'nothing matched'),
])

const UNATTENDED_PREFIX = 'unattended run (.a5c/forge/unattended is fresh): '
const SUBST = '\u0000SUBST\u0000'
const RANK = { allow: 0, ask: 1, deny: 2 }
const ALLOW_NONE = Object.freeze({ decision: 'allow', rule: 'none', reason: 'no rule matched' })
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh'])
const PIPE_IN_MAX = 64 * 1024
const KEYWORD_WORDS = new Set(['rm', 'git', 'psql', 'mysql', 'mariadb', 'sqlite3', 'prisma', 'supabase', 'vercel', 'eval',
  'drop', 'truncate', 'delete', 'recursive', 'force', 'prod', ...SHELLS])

// One linear token pass (no backtracking regex): a keyword word, a mention of production, or a
// flag such as -rf / -fr / --rf whose letters include both r and f.
function tokenHit(text) {
  const lower = text.toLowerCase()
  if (lower.includes('production')) return true
  for (const w of lower.split(/[^a-z0-9_]+/)) if (KEYWORD_WORDS.has(w)) return true
  for (const chunk of lower.split(/[^a-z0-9_-]+/)) {
    const parts = chunk.split('-')
    for (let j = 1; j < parts.length; j++) if (parts[j].includes('r') && parts[j].includes('f')) return true
  }
  return false
}

// Does the text mention a rule keyword? Also tested with quotes and backslashes removed, so a
// quote-split name such as r''m or g\it is not skipped.
export function hasKeyword(text) {
  const s = String(text ?? '')
  return tokenHit(s) || tokenHit(s.replace(/['"\\]/g, ''))
}
const SQL_EXECUTORS = new Set(['psql', 'mysql', 'mariadb', 'sqlite3'])
const PROTECTED_BRANCH_RE = /^(main|master)$/i
const DRIVE_RE = /^[A-Za-z]:[\\/]/

const verdict = (decision, ruleId, reason) => ({ decision, rule: ruleId, reason })
const stricter = (a, b) => {
  if (RANK[b.decision] > RANK[a.decision]) return b
  if (RANK[b.decision] === RANK[a.decision] && a.rule === 'none' && b.rule !== 'none') return b
  return a
}

// ── lexer ────────────────────────────────────────────────────────────────────

// Index of the ')' closing the `$(` at src[i], or -1. Quote- and nesting-aware.
function scanDollarParen(src, i) {
  let depth = 1
  for (let j = i + 2; j < src.length; j++) {
    const ch = src[j]
    if (ch === '\\') { j++; continue }
    if (ch === "'") { const k = src.indexOf("'", j + 1); if (k < 0) return -1; j = k; continue }
    if (ch === '"') { const k = scanDoubleEnd(src, j); if (k < 0) return -1; j = k; continue }
    if (ch === '`') { const k = scanBacktickEnd(src, j); if (k < 0) return -1; j = k; continue }
    if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) return j
  }
  return -1
}
function scanDoubleEnd(src, i) {
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') { j++; continue }
    if (src[j] === '"') return j
  }
  return -1
}
function scanBacktickEnd(src, i) {
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') { j++; continue }
    if (src[j] === '`') return j
  }
  return -1
}

// Split shell text into simple-command segments. Never throws on malformed input.
// Returns { segments: [{ argv, raw, heredoc, pipeFrom }], nested: [string], unparsable, unterminatedHeredoc }.
// pipeFrom is the segment piping into this one (`a | b`), or null; pipeText() renders the chain.
// When the text is unparsable, the segments ended before the bad quote are still returned.
export function splitCommand(src) {
  const text = String(src ?? '')
  const segments = []
  const nested = []
  const st = { unparsable: false, unterminatedHeredoc: false }
  const newSeg = (start, pipeFrom) => ({ argv: [], raw: '', heredoc: '', pipeFrom, start })
  let seg = newSeg(0, null)
  let word = null
  let wordQuoted = false
  let pending = null // 'skip' (redirect target) | 'delim' (heredoc) | 'herestring'
  let pendingStrip = false
  const heredocs = []

  const endWord = () => {
    if (word === null) return
    const w = word
    const quoted = wordQuoted
    word = null
    wordQuoted = false
    if (pending === 'skip') { pending = null; return }
    if (pending === 'delim') { pending = null; heredocs.push({ seg, delim: w, strip: pendingStrip }); return }
    if (pending === 'herestring') { pending = null; seg.heredoc += (seg.heredoc ? '\n' : '') + w; return }
    if (!quoted && (w === '{' || w === '}') && seg.argv.length === 0) return
    seg.argv.push(w)
  }
  const endSeg = (op, at, next) => {
    endWord()
    pending = null
    seg.raw = text.slice(seg.start, at).trim()
    if (seg.argv.length || seg.heredoc) segments.push(seg)
    seg = newSeg(next, op === '|' || op === '|&' ? seg : null)
  }
  const add = (s) => { word = (word ?? '') + s }
  const readHeredocs = (from) => {
    let pos = from
    while (heredocs.length) {
      const h = heredocs.shift()
      const body = []
      let done = false
      while (pos < text.length) {
        let nl = text.indexOf('\n', pos)
        if (nl < 0) nl = text.length
        const line = text.slice(pos, nl).replace(/\r$/, '')
        pos = nl + 1
        if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) { done = true; break }
        body.push(line)
      }
      h.seg.heredoc += (h.seg.heredoc ? '\n' : '') + body.join('\n')
      if (!done) st.unterminatedHeredoc = true
    }
    return Math.min(pos, text.length)
  }

  let i = 0
  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1]
    if (c === "'") {
      const k = text.indexOf("'", i + 1)
      if (k < 0) { st.unparsable = true; break }
      add(text.slice(i + 1, k)); wordQuoted = true; i = k + 1; continue
    }
    if (c === '"') {
      const k = readDouble(i)
      if (k < 0) { st.unparsable = true; break }
      i = k + 1; continue
    }
    if (c === '\\') {
      if (next === '\n') { i += 2; continue }
      if (next === undefined) { add('\\'); i++; continue }
      add(next); i += 2; continue
    }
    if (c === '$' && next === '(') {
      const k = scanDollarParen(text, i)
      if (k < 0) { st.unparsable = true; break }
      nested.push(text.slice(i + 2, k)); add(SUBST); i = k + 1; continue
    }
    if (c === '$' && next === '{') {
      const k = text.indexOf('}', i + 2)
      if (k < 0) { st.unparsable = true; break }
      add(text.slice(i, k + 1)); i = k + 1; continue
    }
    if (c === '`') {
      const k = scanBacktickEnd(text, i)
      if (k < 0) { st.unparsable = true; break }
      nested.push(text.slice(i + 1, k).replace(/\\`/g, '`')); add(SUBST); i = k + 1; continue
    }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue }
    if (c === '\n') { endSeg(';', i, i + 1); i = readHeredocs(i + 1); seg.start = i; continue }
    if (c === '#' && word === null) {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (c === ';') { endSeg(';', i, i + 1); i++; continue }
    if (c === '&') {
      if (next === '&') { endSeg('&&', i, i + 2); i += 2; continue }
      if (next === '>') { endWord(); pending = 'skip'; i += text[i + 2] === '>' ? 3 : 2; continue }
      endSeg('&', i, i + 1); i++; continue
    }
    if (c === '|') {
      if (next === '|') { endSeg('||', i, i + 2); i += 2; continue }
      if (next === '&') { endSeg('|&', i, i + 2); i += 2; continue }
      endSeg('|', i, i + 1); i++; continue
    }
    if (c === '(' || c === ')') { endSeg(';', i, i + 1); i++; continue }
    if (c === '<' || c === '>') {
      if (word !== null && !wordQuoted && /^\d+$/.test(word)) { word = null } else endWord()
      if (text.startsWith('<<<', i)) { pending = 'herestring'; i += 3; continue }
      if (text.startsWith('<<', i)) {
        pendingStrip = text[i + 2] === '-'
        pending = 'delim'; i += pendingStrip ? 3 : 2; continue
      }
      const two = text.slice(i, i + 2)
      i += ['>>', '>&', '>|', '<&', '<>'].includes(two) ? 2 : 1
      pending = 'skip'; continue
    }
    add(c); i++
  }
  if (st.unparsable) {
    word = null // drop the half-read word; the words before it still form a segment
    endSeg(';', i, i)
  } else {
    endSeg(';', text.length, text.length)
    if (heredocs.length) st.unterminatedHeredoc = true
  }
  return { segments, nested, unparsable: st.unparsable, unterminatedHeredoc: st.unterminatedHeredoc }

  // Reads a "…" string starting at text[i]; appends its value to the word. Returns the closing index or -1.
  function readDouble(start) {
    wordQuoted = true
    if (word === null) word = ''
    for (let j = start + 1; j < text.length; j++) {
      const ch = text[j]
      if (ch === '"') return j
      if (ch === '\\') {
        const n = text[j + 1]
        if (n === '\n') { j++; continue }
        if (n === '$' || n === '`' || n === '"' || n === '\\') { add(n); j++; continue }
        add('\\'); continue
      }
      if (ch === '$' && text[j + 1] === '(') {
        const k = scanDollarParen(text, j)
        if (k < 0) return -1
        nested.push(text.slice(j + 2, k)); add(SUBST); j = k; continue
      }
      if (ch === '$' && text[j + 1] === '{') {
        const k = text.indexOf('}', j + 2)
        if (k < 0) return -1
        add(text.slice(j, k + 1)); j = k; continue
      }
      if (ch === '`') {
        const k = scanBacktickEnd(text, j)
        if (k < 0) return -1
        nested.push(text.slice(j + 1, k).replace(/\\`/g, '`')); add(SUBST); j = k; continue
      }
      add(ch)
    }
    return -1
  }
}

// The raw text of the pipeline feeding `seg` (`a | b | seg` → "a | b"), capped at the last
// PIPE_IN_MAX characters. Built on demand so a long pipeline does not copy its prefix per stage.
export function pipeText(seg) {
  const parts = []
  let size = 0
  for (let s = seg.pipeFrom; s && size < PIPE_IN_MAX; s = s.pipeFrom) {
    parts.push(s.raw)
    size += s.raw.length + 3
  }
  const out = parts.reverse().join(' | ')
  return out.length > PIPE_IN_MAX ? out.slice(-PIPE_IN_MAX) : out
}

// ── prefixes ─────────────────────────────────────────────────────────────────

const cmdName = (w) => String(w).split(/[\\/]/).pop().replace(/\.exe$/i, '').toLowerCase()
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

function expandWord(word, ctx) {
  if (word.includes(SUBST)) return null
  let s = word
  const home = ctx.home ? String(ctx.home) : MISSING
  if (s === '~' || s.startsWith('~/') || s.startsWith('~\\')) s = home + s.slice(1)
  else if (s.startsWith('~')) return null
  s = s.replace(/\$\{HOME\}|\$HOME(?![A-Za-z0-9_])/g, () => home)
  s = s.replace(/\$\{PWD\}|\$PWD(?![A-Za-z0-9_])/g, () => (ctx.cwd ? String(ctx.cwd) : MISSING))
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
function toAbsolute(s, ctx, win, base) {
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
  const repo = ctx.repoRoot ? toAbsolute(String(ctx.repoRoot), ctx, win, null) : null
  const cwd = ctx.cwd ? toAbsolute(String(ctx.cwd), ctx, win, repo) : repo
  const home = ctx.home ? toAbsolute(String(ctx.home), ctx, win || DRIVE_RE.test(String(ctx.home)), null) : null
  return { repo, cwd, home }
}

// `p` normalised to an absolute path (null = unresolved: a variable, substitution, ~user,
// drive-relative C:foo, or a relative path with no base).
export function normalisePath(p, ctx) {
  const c = normaliseCtx(ctx)
  const s = expandWord(String(p), c)
  if (s === null) return null
  return toAbsolute(s, c, isWinMode(c, s), c.dirs.cwd)
}

const same = (a, b, win) => (win ? a.toLowerCase() === b.toLowerCase() : a === b)
function within(p, root, win) {
  const a = win ? p.toLowerCase() : p
  const r = win ? root.toLowerCase() : root
  return a === r || a.startsWith(r.endsWith('/') ? r : `${r}/`)
}

// Is `p` (absolute) the repo root or inside it? Case-insensitive in win-mode (D2).
export function isInside(p, root, ctx = {}) {
  const win = isWinMode({ platform: ctx.platform, repoRoot: root }, p)
  const a = toAbsolute(String(p), ctx, win, null)
  const r = toAbsolute(String(root), ctx, win, null)
  return a !== null && r !== null && within(a, r, win)
}

const isFsRoot = (p) => p === '/' || /^[A-Z]:\/$/i.test(p)

// The directories a relative path may resolve against: the session cwd, plus every directory an
// earlier cd/pushd in the same command may have moved to (null = a cd the guard could not follow).
const cwdsOf = (ctx) => ctx.cwds || [ctx.dirs.cwd]
const MAX_CWDS = 8
const SEVERITY = { inside: 0, norepo: 1, root: 2, git: 3, unresolved: 4, outside: 5 }

function classOfAbs(abs, ctx, win) {
  if (abs === null) return 'unresolved'
  const { repo, home } = ctx.dirs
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
function targetClass(word, ctx) {
  const expanded = expandWord(word, ctx)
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
  let worst = 'inside'
  for (const base of cwdsOf(ctx)) {
    const c = classOfAbs(toAbsolute(target, ctx, win, base), ctx, win)
    if (SEVERITY[c] > SEVERITY[worst]) worst = c
  }
  return worst
}

// The cwds after `seg` runs: a cd/pushd adds its target (resolved against each cwd), an
// unresolvable one (a variable, `-`, popd, pushd with no directory) adds null.
function nextCwds(argv, ctx, cwds) {
  const name = argv.length ? cmdName(argv[0]) : ''
  if (name !== 'cd' && name !== 'pushd' && name !== 'popd' && name !== 'chdir') return cwds
  let k = 1
  while (k < argv.length && /^-[LPe@n]+$/.test(argv[k])) k++
  if (argv[k] === '--') k++
  let dest = argv[k]
  if (dest === undefined && (name === 'cd' || name === 'chdir')) dest = '~'
  const add = []
  const expanded = name === 'popd' || dest === undefined || dest === '-' ? null : expandWord(dest, ctx)
  if (expanded === null) add.push(null)
  else {
    const win = isWinMode(ctx, expanded)
    for (const base of cwds) add.push(toAbsolute(expanded, ctx, win, base))
  }
  const next = [...cwds]
  for (const d of add) if (!next.includes(d)) next.push(d)
  return next.length > MAX_CWDS ? [...next.slice(0, MAX_CWDS), null] : next
}

// ── rules ────────────────────────────────────────────────────────────────────

function ruleRm(args, ctx) {
  let recursive = false
  let force = false
  const targets = []
  let opts = true
  for (const a of args) {
    if (opts && a === '--') { opts = false; continue }
    if (opts && a.startsWith('--')) {
      if (a === '--recursive') recursive = true
      if (a === '--force') force = true
      continue
    }
    if (opts && a.length > 1 && a.startsWith('-')) {
      if (/[rR]/.test(a)) recursive = true
      if (a.includes('f')) force = true
      continue
    }
    targets.push(a)
  }
  if (!recursive || !targets.length) return ALLOW_NONE
  const kind = force ? 'rm -rf (recursive, forced)' : 'recursive rm'
  const classes = targets.map((t) => [t, targetClass(t, ctx)])
  const outside = classes.find(([, c]) => c === 'outside')
  if (outside) return verdict('deny', 'rm-rf-outside', `${kind} of ${outside[0]}, which is outside the repository`)
  if (!ctx.dirs.repo) return verdict('ask', 'rm-rf-no-repo', `${kind} outside any git repository`)
  for (const [t, c] of classes) {
    if (c === 'root') return verdict('ask', 'rm-rf-repo-root', `${kind} of ${t}, which is the repository root`)
    if (c === 'git') return verdict('ask', 'rm-rf-git-dir', `${kind} of ${t}, which is the .git directory`)
    if (c === 'unresolved') return verdict('ask', 'rm-rf-unresolved', `${kind} of ${t}, which could resolve outside the repository`)
  }
  return verdict('allow', 'rm-rf-inside', `${kind} of targets inside the repository`)
}

const GIT_GLOBAL_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env'])
const PUSH_VALUE = new Set(['--repo', '--push-option', '--receive-pack', '--exec'])
const stripHeads = (ref) => ref.replace(/^refs\/heads\//, '')

function rulePush(args, ctx) {
  let force = false
  let mirror = false
  let all = false
  let del = false
  let repoFlag = false
  const pos = []
  for (let k = 0; k < args.length; k++) {
    const a = args[k]
    if (a === '--') { pos.push(...args.slice(k + 1)); break }
    if (a.startsWith('--')) {
      const name = a.split('=')[0]
      if (name === '--force' || name === '--force-with-lease') force = true
      else if (name === '--mirror') mirror = true
      else if (name === '--all' || name === '--branches') all = true
      else if (name === '--delete') del = true
      if (name === '--repo') repoFlag = true
      if (!a.includes('=') && PUSH_VALUE.has(name)) k++
      continue
    }
    if (/^-[A-Za-z0-9]+$/.test(a)) {
      if (a === '-o') { k++; continue }
      if (a.includes('f')) force = true
      if (a.includes('d')) del = true
      continue
    }
    pos.push(a)
  }
  if (mirror) return verdict('deny', 'git-push-mirror', 'git push --mirror can delete remote branches')
  if (all && force) return verdict('deny', 'git-push-all-force', 'git push --all with force rewrites every remote branch')
  // With --repo the remote is not positional, so every positional is a refspec.
  const refspecs = repoFlag ? pos : pos.slice(1)
  for (const rs of refspecs) {
    const deleted = del ? stripHeads(rs.replace(/^\+/, '')) : rs.startsWith(':') ? stripHeads(rs.slice(1)) : null
    if (deleted !== null && PROTECTED_BRANCH_RE.test(deleted)) {
      return verdict('deny', 'git-push-delete-protected', `git push deletes the remote ${deleted} branch`)
    }
  }
  if (del) return ALLOW_NONE
  const branch = ctx.branch
  const protectedHit = (dst) => verdict('deny', 'git-push-force-protected', `force push to ${dst}`)
  const unknown = verdict('ask', 'git-push-force-unknown-branch', 'force push with no explicit target, and the current branch cannot be read')
  const other = verdict('allow', 'git-push-force-other', 'force push to a branch other than main/master')
  const forced = refspecs.filter((rs) => !rs.startsWith(':') && (force || rs.startsWith('+')))
  if (!refspecs.length) {
    if (!force) return ALLOW_NONE
    if (branch === null) return unknown
    return PROTECTED_BRANCH_RE.test(branch) ? protectedHit(branch) : other
  }
  let result = ALLOW_NONE
  for (const rs of forced) {
    const body = rs.replace(/^\+/, '')
    let dst = stripHeads(body.includes(':') ? body.slice(body.indexOf(':') + 1) : body)
    if (dst === 'HEAD') dst = branch
    if (dst === null) result = stricter(result, unknown)
    else if (PROTECTED_BRANCH_RE.test(dst)) return protectedHit(dst)
    else result = stricter(result, other)
  }
  return result
}

function ruleGit(args, ctx) {
  let k = 0
  while (k < args.length && args[k].startsWith('-')) k += GIT_GLOBAL_VALUE.has(args[k]) ? 2 : 1
  const sub = args[k]
  const rest = args.slice(k + 1)
  if (sub === 'push') return rulePush(rest, ctx)
  if (sub === 'reset' && rest.includes('--hard')) return verdict('ask', 'git-reset-hard', 'git reset --hard discards uncommitted work')
  if (sub === 'clean' && rest.some((a) => a === '--force' || /^-[A-Za-z]*f/.test(a))) {
    return verdict('ask', 'git-clean-force', 'git clean -f deletes untracked files')
  }
  const discard = verdict('ask', 'git-discard-worktree', `git ${sub} discards uncommitted changes in the worktree`)
  if (sub === 'checkout') {
    const dd = rest.indexOf('--')
    if (dd >= 0 && dd < rest.length - 1) return discard
    if (rest.some((a) => a === '.' || a === './')) return discard
  }
  if (sub === 'restore') {
    const has = (long, short) => rest.some((a) => a === long || (/^-[A-Za-z]+$/.test(a) && a.includes(short)))
    if (!has('--staged', 'S') || has('--worktree', 'W')) return discard
  }
  return ALLOW_NONE
}

function ruleFind(args, ctx) {
  if (!args.includes('-delete')) return ALLOW_NONE
  let k = 0
  while (k < args.length && /^-[HLP]$|^-O\d*$/.test(args[k])) k++
  if (args[k] === '-D') k += 2
  const starts = []
  while (k < args.length && !/^[-(!,]/.test(args[k])) starts.push(args[k++])
  if (!starts.length) starts.push('.')
  for (const s of starts) {
    const c = targetClass(s, ctx)
    if (c !== 'inside' && c !== 'root' && c !== 'git') {
      return verdict('ask', 'find-delete-outside', `find -delete starting at ${s}, which is outside the repository or unresolved`)
    }
  }
  return ALLOW_NONE
}

const XARGS_VALUE = new Set(['-n', '-L', '-P', '-I', '-d', '-E', '-s', '-a', '-e',
  '--max-args', '--max-lines', '--max-procs', '--replace', '--delimiter', '--eof', '--max-chars', '--arg-file'])
function ruleXargs(args) {
  let k = 0
  while (k < args.length && args[k].startsWith('-')) k += XARGS_VALUE.has(args[k]) ? 2 : 1
  const run = stripPrefixes(args.slice(k))
  if (run.length && cmdName(run[0]) === 'rm') return verdict('ask', 'xargs-rm', 'xargs rm deletes paths the guard cannot see')
  return ALLOW_NONE
}

const DROP_RE = /\bDROP\s+(TABLE|SCHEMA|DATABASE)\b/i
const TRUNCATE_RE = /\bTRUNCATE\b/i
const DELETE_RE = /\bDELETE\s+FROM\b/i
const WHERE_RE = /\bWHERE\b/i
function isDestructiveSql(sql) {
  return DROP_RE.test(sql) || TRUNCATE_RE.test(sql) || sql.split(';').some((s) => DELETE_RE.test(s) && !WHERE_RE.test(s))
}

// `db` immediately followed by `sub`, wherever it sits: valued global flags
// (`supabase --workdir sb db reset`) cannot push it out of place.
const hasDbSub = (args, sub) => args.some((a, k) => a === 'db' && args[k + 1] === sub)

function ruleSql(name, args, seg) {
  const executor = SQL_EXECUTORS.has(name) || ((name === 'supabase' || name === 'prisma') && hasDbSub(args, 'execute'))
  if (!executor) return null
  // Each argument, the heredoc and the piped-in text is its own statement source, so a WHERE in
  // one `-c` cannot cover a DELETE in another.
  const sql = [...args, seg.heredoc, pipeText(seg)].join(';\n')
  if (isDestructiveSql(sql)) return verdict('deny', 'sql-destructive', `${name} runs destructive SQL (DROP, TRUNCATE or DELETE without WHERE)`)
  return ALLOW_NONE
}

function ruleSupabaseReset(args) {
  if (!hasDbSub(args, 'reset')) return null
  if (args.some((a) => a === '--linked' || a === '--db-url' || a.startsWith('--db-url='))) {
    return verdict('deny', 'supabase-reset-remote', 'supabase db reset against a remote database')
  }
  return verdict('ask', 'supabase-reset-local', 'supabase db reset wipes the local database')
}

const VERCEL_VALUE = new Set(['--scope', '--token', '-t', '--target', '--cwd', '--local-config', '-A', '--global-config',
  '-Q', '--team', '-S', '--env', '-e', '--build-env', '-b', '--meta', '-m', '--archive'])
function ruleVercel(args) {
  const deny = (why) => verdict('deny', 'vercel-prod', `vercel ${why} changes production`)
  let sub = null
  for (let k = 0; k < args.length; k++) {
    const a = args[k]
    if (a === '--prod' || a.startsWith('--prod=')) return deny('--prod')
    if (a === '--target' && /^production$/i.test(args[k + 1] || '')) return deny('--target production')
    if (/^--target=production$/i.test(a)) return deny('--target=production')
    if (VERCEL_VALUE.has(a)) { k++; continue }
    if (a.startsWith('-')) continue
    if (sub === null) sub = a
  }
  if (sub === 'promote' || sub === 'rm' || sub === 'remove') return deny(sub)
  return ALLOW_NONE
}

// ── classify ─────────────────────────────────────────────────────────────────

const isUnresolvedWord = (w) => w.startsWith('$') || w.includes(SUBST)
const isSoleVariable = (w) => /^(\$[A-Za-z_][A-Za-z0-9_]*|\$\{[^}]*\}|\u0000SUBST\u0000)$/.test(w)

// Where a shell gets its script: { script } (-c text or a heredoc; null = none), { file: true }
// (a script on disk, which the guard does not read) or { stdin: true } (piped in, or interactive).
function shellInput(argv, seg) {
  let cflag = false
  let sflag = false
  for (let k = 1; k < argv.length; k++) {
    const w = argv[k]
    if (w === '--' || w === '-') {
      if (cflag) return { script: argv[k + 1] ?? null }
      if (w === '-' || sflag || argv[k + 1] === undefined) break
      return { file: true }
    }
    if (w === '-o' || w === '+o' || w === '-O' || w === '+O') { k++; continue }
    if (/^-[A-Za-z]+$/.test(w)) { if (w.includes('c')) cflag = true; if (w.includes('s')) sflag = true; continue }
    if (w.startsWith('--') || w.startsWith('+')) continue
    if (cflag) return { script: w }
    if (sflag) break
    return { file: true }
  }
  if (cflag) return { script: null }
  if (seg.heredoc) return { script: seg.heredoc }
  return { stdin: true }
}

// A shell reading the pipe: literal echo/printf text is classified as the script; anything
// else (cat, curl, a substitution) is opaque and asks.
function pipedScript(seg, ctx, depth) {
  if (!seg.pipeFrom) return ALLOW_NONE
  const up = stripPrefixes(seg.pipeFrom.argv)
  const name = up.length ? cmdName(up[0]) : ''
  let words = up.slice(1)
  if ((name === 'echo' || name === 'printf') && !words.some((w) => w.includes(SUBST))) {
    if (name === 'echo') while (words.length && /^-[neE]+$/.test(words[0])) words = words.slice(1)
    const text = words.join(' ').replace(/\\n/g, '\n').replace(/\\t/g, '\t')
    return classifyText(text, ctx, depth + 1)
  }
  return verdict('ask', 'shell-stdin', `${name || 'a command'} pipes a script into a shell, and the guard cannot see it`)
}

function classifySegment(seg, ctx, depth) {
  const argv = stripPrefixes(seg.argv)
  if (!argv.length) return ALLOW_NONE
  if (isUnresolvedWord(argv[0])) return verdict('ask', 'variable-command', 'the command name is a variable or substitution the guard cannot see through')
  const name = cmdName(argv[0])
  const args = argv.slice(1)
  if (SHELLS.has(name)) {
    const input = shellInput(argv, seg)
    if (input.stdin) return pipedScript(seg, ctx, depth)
    const script = input.script ?? null
    return script === null ? ALLOW_NONE : classifyText(script, ctx, depth + 1)
  }
  if (name === 'eval') {
    if (!args.length) return ALLOW_NONE
    if (args.every(isSoleVariable)) return verdict('ask', 'eval-variable', 'eval of a variable the guard cannot see through')
    return classifyText(args.join(' '), ctx, depth + 1)
  }
  if (name === 'rm') return ruleRm(args, ctx)
  if (name === 'git') return ruleGit(args, ctx)
  if (name === 'find') return ruleFind(args, ctx)
  if (name === 'xargs') return ruleXargs(args)
  if (name === 'vercel') return ruleVercel(args)
  const sql = ruleSql(name, args, seg)
  if (sql && sql !== ALLOW_NONE) return sql
  if (name === 'supabase') return ruleSupabaseReset(args) || ALLOW_NONE
  return ALLOW_NONE
}

function classifyText(text, ctx, depth) {
  if (depth > MAX_UNWRAP_DEPTH) return verdict('ask', 'unwrap-depth', `the command is wrapped more than ${MAX_UNWRAP_DEPTH} levels deep`)
  const parsed = splitCommand(text)
  // An unparsable or unterminated text asks, but an earlier deny still wins (strictest wins).
  let best = ALLOW_NONE
  if (parsed.unparsable) best = verdict('ask', 'unparsable', 'unbalanced quotes or an unterminated substitution')
  else if (parsed.unterminatedHeredoc) best = verdict('ask', 'unterminated-heredoc', 'a heredoc has no terminator')
  let segCtx = ctx
  for (const seg of parsed.segments) {
    best = stricter(best, classifySegment(seg, segCtx, depth))
    const cwds = cwdsOf(segCtx)
    const next = nextCwds(stripPrefixes(seg.argv), segCtx, cwds)
    if (next !== cwds) segCtx = { ...ctx, cwds: next }
  }
  for (const body of parsed.nested) best = stricter(best, classifyText(body, ctx, depth + 1))
  return best
}

function normaliseCtx(ctx = {}) {
  const branch = typeof ctx.branch === 'string' && ctx.branch && ctx.branch !== 'HEAD' ? ctx.branch : null
  const c = {
    repoRoot: ctx.repoRoot || null,
    home: ctx.home || null,
    unattended: ctx.unattended === true,
    cwd: ctx.cwd || ctx.repoRoot || null,
    branch,
    platform: ctx.platform || process.platform,
  }
  c.dirs = baseDirs(c)
  return c
}

// Pure: no fs, env or spawn. ctx = { repoRoot, home, unattended, cwd?, branch?, platform? }.
export function classify(command, ctx) {
  const text = typeof command === 'string' ? command : ''
  if (!hasKeyword(text)) return { ...ALLOW_NONE }
  const c = normaliseCtx(ctx)
  const r = classifyText(text, c, 0)
  const reason = r.reason.split(SUBST).join('$(…)')
  if (r.decision === 'ask' && c.unattended) return verdict('deny', r.rule, UNATTENDED_PREFIX + reason)
  return verdict(r.decision, r.rule, reason)
}

// ── hook runner ──────────────────────────────────────────────────────────────

const oneLine = (v) => String(v).replace(/\r?\n/g, ' ').trim()
const errText = (e) => oneLine((e && e.message) || e)
const defaultWarn = (line) => process.stderr.write(`${line}\n`)

// A marker that cannot be stat'ed for any reason other than ENOENT is reported once through
// `warn`, and the run is treated as attended (asks stay asks).
export function isUnattended(markerFile, nowMs, statFn = fs.statSync, warn = defaultWarn) {
  try {
    return nowMs - statFn(markerFile).mtimeMs < UNATTENDED_MAX_AGE_MS
  } catch (e) {
    if (!e || e.code !== 'ENOENT') {
      warn(`forge-guard: unattended-marker check degraded (${(e && e.code) || 'error'}): ${errText(e)}; asks stay asks`)
    }
    return false
  }
}

// The one git helper: `git rev-parse --show-toplevel --abbrev-ref HEAD`. In a repo with no
// commits git prints the toplevel and then fails on HEAD; the toplevel is still usable, the
// branch is not. stderr is captured so a failure can say why.
function defaultGit(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel', '--abbrev-ref', 'HEAD'],
      { cwd, encoding: 'utf8', timeout: 2000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (e) {
    const first = String(e.stdout || '').split(/\r?\n/)[0].trim()
    if (first) return `${first}\n`
    throw e
  }
}

// "Not in a repo" is a normal answer, not a fault: git missing (ENOENT) or "not a git repository".
const isNotRepo = (e) => Boolean(e) && (e.code === 'ENOENT' ||
  /not a git repository/i.test(`${e.message || ''} ${e.stderr || ''}`))

const SILENT = Object.freeze({ code: 0, stdout: '', stderr: '' })

function readRepo(git, cwd, warn) {
  try {
    const lines = String(git(cwd)).split(/\r?\n/)
    return { repoRoot: lines[0].trim() || null, branch: (lines[1] || '').trim() || null }
  } catch (e) {
    if (!isNotRepo(e)) {
      warn(`forge-guard: git repo check degraded (${(e && e.code) || 'error'}): ${errText(e)}; marker and forge.json checks skipped`)
    }
    return { repoRoot: null, branch: null } // classify treats both as unreadable
  }
}

function guardDisabledByConfig(repoRoot, readFileFn, warn) {
  const file = path.join(repoRoot, '.a5c', 'forge.json')
  let text
  try { text = readFileFn(file) } catch (e) {
    if (!e || e.code !== 'ENOENT') warn(`forge-guard: .a5c/forge.json check degraded (${(e && e.code) || 'error'}): ${errText(e)}; the guard stays on`)
    return false
  }
  try {
    return JSON.parse(text).guard === false
  } catch (e) {
    warn(`forge-guard: .a5c/forge.json check degraded (invalid JSON): ${errText(e)}; the guard stays on`)
    return false
  }
}

export function runHook(opts = {}) {
  const {
    stdinText = '',
    env = process.env,
    now = Date.now(),
    statFn = fs.statSync,
    readFileFn = (p) => fs.readFileSync(p, 'utf8'),
    git = defaultGit,
    classifyFn = classify,
  } = opts
  const warnings = []
  const warn = (line) => { warnings.push(`${oneLine(line)}\n`) }
  try {
    const input = JSON.parse(stdinText)
    if (!input || input.tool_name !== 'Bash') return { ...SILENT }
    const command = input.tool_input && input.tool_input.command
    if (typeof command !== 'string' || !command.trim()) return { ...SILENT }
    if (String(env.FORGE_GUARD ?? '').trim().toLowerCase() === 'off') return { ...SILENT }
    if (!hasKeyword(command)) return { ...SILENT }
    const cwd = typeof input.cwd === 'string' && input.cwd ? input.cwd : process.cwd()
    const { repoRoot, branch } = readRepo(git, cwd, warn)
    if (repoRoot && guardDisabledByConfig(repoRoot, readFileFn, warn)) return { ...SILENT, stderr: warnings.join('') }
    const unattended = Boolean(repoRoot) && isUnattended(markerPath(repoRoot), now, statFn, warn)
    const home = env.HOME || env.USERPROFILE || os.homedir()
    const r = classifyFn(command, { repoRoot, home, unattended, cwd, branch, platform: process.platform })
    if (!r || typeof r !== 'object' || !Object.hasOwn(RANK, r.decision)) {
      throw new Error(`invalid verdict ${String(JSON.stringify(r))}`)
    }
    if (r.decision === 'allow') return { ...SILENT, stderr: warnings.join('') }
    const out = { hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: r.decision,
      permissionDecisionReason: `forge-guard [${r.rule}]: ${r.reason}`,
    } }
    return { code: 0, stdout: `${JSON.stringify(out)}\n`, stderr: warnings.join('') }
  } catch (e) {
    return { code: 0, stdout: '', stderr: `${warnings.join('')}forge-guard: error, allowed: ${errText(e)}\n` }
  }
}

// ── unattended marker (ship.md) ──────────────────────────────────────────────

const markerPath = (repoRoot) => path.join(repoRoot, ...MARKER_REL.split('/'))

// Errors from the marker CLI name the path they were about, even when fs left it off.
function withPath(e, p) {
  if (e && typeof e === 'object' && !e.path) e.path = p
  return e
}

function refuseSymlink(p, fsImpl) {
  let st
  try { st = fsImpl.lstatSync(p) } catch (e) {
    if (e && e.code === 'ENOENT') return
    throw withPath(e, p)
  }
  if (st.isSymbolicLink()) {
    const e = new Error(`refusing to write through a symlink: ${p}`)
    e.code = 'ESYMLINK'
    e.path = p
    throw e
  }
}

function ensureIgnored(gi, fsImpl) {
  let existing = null
  try { existing = fsImpl.readFileSync(gi, 'utf8') } catch (e) { if (e.code !== 'ENOENT') throw withPath(e, gi) }
  try {
    if (existing === null) {
      fsImpl.writeFileSync(gi, '# Forge run files that stay out of git.\nunattended\n')
    } else if (!existing.split(/\r?\n/).some((l) => l.trim() === 'unattended')) {
      fsImpl.writeFileSync(gi, `${existing}${existing && !existing.endsWith('\n') ? '\n' : ''}unattended\n`)
    }
  } catch (e) { throw withPath(e, gi) }
}

// The .gitignore entry is written BEFORE the marker, so a failure there leaves no orphan marker.
// Neither file is written through a symlink.
export function markUnattended(repoRoot, fsImpl = fs) {
  const marker = markerPath(repoRoot)
  const dir = path.dirname(marker)
  const gi = path.join(dir, '.gitignore')
  try { fsImpl.mkdirSync(dir, { recursive: true }) } catch (e) { throw withPath(e, dir) }
  refuseSymlink(gi, fsImpl)
  refuseSymlink(marker, fsImpl)
  ensureIgnored(gi, fsImpl)
  const id = `ship-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`
  try { fsImpl.writeFileSync(marker, `run=${id}\nstarted=${new Date().toISOString()}\n`) } catch (e) { throw withPath(e, marker) }
  return id
}

function clearStatus(repoRoot, runId, fsImpl) {
  const marker = markerPath(repoRoot)
  let body
  try { body = fsImpl.readFileSync(marker, 'utf8') } catch (e) {
    if (e.code === 'ENOENT') return 'none'
    throw withPath(e, marker)
  }
  const m = /^run=(.*)$/m.exec(body)
  if (!m || m[1].trim() !== runId) return 'other'
  try { fsImpl.unlinkSync(marker) } catch (e) { throw withPath(e, marker) }
  return 'cleared'
}

export function clearUnattended(repoRoot, runId, fsImpl = fs) {
  return clearStatus(repoRoot, runId, fsImpl) === 'cleared'
}

function repoTop(cwd) {
  try {
    return String(defaultGit(cwd)).split(/\r?\n/)[0].trim() || null
  } catch (e) {
    if (isNotRepo(e)) return null
    throw withPath(e, cwd)
  }
}

// The marker CLI ship.md calls. Returns the process exit code: unlike the hook it does NOT fail
// open, so ship.md can see a failure. Outside a repo --mark-unattended prints no run id and
// exits 0 (pinned by tests/forge-guard.test.mjs); ship.md stops when no run id is printed.
function markerCli(args) {
  const mark = args[0] === '--mark-unattended'
  const repoRoot = repoTop(process.cwd())
  if (!repoRoot) {
    process.stderr.write(`forge-guard: not a git repo; unattended marker not ${mark ? 'set' : 'cleared'}\n`)
    return mark ? 0 : 1
  }
  if (mark) {
    process.stdout.write(`FORGE_UNATTENDED_RUN_ID=${markUnattended(repoRoot)}\n`)
    return 0
  }
  const id = args[1]
  if (!id) { process.stderr.write('forge-guard: --clear-unattended needs the run id printed by --mark-unattended\n'); return 1 }
  const status = clearStatus(repoRoot, id, fs)
  const lines = {
    cleared: 'forge-guard: unattended marker cleared',
    other: 'forge-guard: marker belongs to another run; left in place',
    none: 'forge-guard: no marker',
  }
  process.stdout.write(`${lines[status]}\n`)
  return 0
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8')
}

const isMarkerCli = (args) => args[0] === '--mark-unattended' || args[0] === '--clear-unattended'

// Returns the exit code. The hook path always exits 0 (fail-open); the marker CLI does not.
async function main(args) {
  if (isMarkerCli(args)) {
    try { return markerCli(args) } catch (e) {
      process.stderr.write(`forge-guard: ${errText(e)} (code=${(e && e.code) || 'none'}, path=${(e && e.path) || 'none'})\n`)
      return 1
    }
  }
  let stdinText
  try { stdinText = await readStdin() } catch (e) {
    process.stderr.write(`forge-guard: error, allowed: ${errText(e)}\n`)
    return 0
  }
  const r = runHook({ stdinText })
  if (r.stdout) process.stdout.write(r.stdout)
  if (r.stderr) process.stderr.write(r.stderr)
  return 0
}

function isEntryPoint() {
  if (!process.argv[1]) return false
  const self = pathToFileURL(path.resolve(process.argv[1])).href
  return process.platform === 'win32' ? self.toLowerCase() === import.meta.url.toLowerCase() : self === import.meta.url
}

if (isEntryPoint()) {
  const args = process.argv.slice(2)
  main(args).then(
    (code) => { process.exitCode = code },
    (e) => {
      process.stderr.write(`forge-guard: error${isMarkerCli(args) ? '' : ', allowed'}: ${errText(e)}\n`)
      process.exitCode = isMarkerCli(args) ? 1 : 0
    },
  )
}
