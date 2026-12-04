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
//   node scripts/forge-guard.mjs --clear-unattended <id>    # removes <id>'s line only
// The marker holds one line per active run; the file is deleted when its last run clears.
//
// Dependency-free. Importing this module never reads stdin: main() runs only as the entry point.
// The lexer and keyword prefilter live in forge-guard-lex.mjs, prefixes and paths in
// forge-guard-paths.mjs, and the per-command rules in forge-guard-rules.mjs; this file keeps
// classify, the hook runner and the marker CLI.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { SUBST, SHELLS, splitCommand, hasKeyword, pipeSourceTexts } from './forge-guard-lex.mjs'
import { cmdName, stripPrefixes, cwdsOf, nextCwds, normaliseCtx } from './forge-guard-paths.mjs'
import {
  RANK, ALLOW_NONE, verdict, stricter,
  ruleRm, ruleGit, ruleFind, ruleXargs, ruleSql, ruleSupabaseReset, ruleVercel,
} from './forge-guard-rules.mjs'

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
  rule('sql-destructive', 'deny', 'DROP TABLE/SCHEMA/DATABASE, TRUNCATE, or DELETE FROM without WHERE through psql, mysql, mariadb, sqlite3, supabase db execute or prisma db execute'),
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
  const words = up.slice(1)
  if ((name === 'echo' || name === 'printf') && !words.some((w) => w.includes(SUBST))) {
    let best = ALLOW_NONE
    for (const text of pipeSourceTexts(name, words)) best = stricter(best, classifyText(text, ctx, depth + 1))
    return best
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

// Pure: no fs, env or spawn. ctx = { repoRoot, home, unattended, cwd?, branch?, platform?, realpath? }.
// realpath (path → real path or null) is injected by the hook so symlinks are resolved.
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

// classify's optional ctx.realpath: the real path of an existing path, else null (missing paths
// are expected, so no error is reported; classify then resolves the deepest existing ancestor).
function defaultRealpath(p) {
  try { return fs.realpathSync.native(p) } catch { return null }
}

export function runHook(opts = {}) {
  const {
    stdinText = '',
    env = process.env,
    realpath = defaultRealpath,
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
    const r = classifyFn(command, { repoRoot, home, unattended, cwd, branch, platform: process.platform, realpath })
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
  // One line per run, appended, so concurrent ship runs each keep their own entry. Any mark
  // refreshes the file's mtime, which is what the 6-hour freshness check reads.
  try { fsImpl.writeFileSync(marker, `started=${new Date().toISOString()} run=${id}\n`, { flag: 'a' }) } catch (e) { throw withPath(e, marker) }
  return id
}

const RUN_RE = /(?:^|\s)run=(\S+)\s*$/
const runOfLine = (line) => { const m = RUN_RE.exec(line); return m ? m[1] : null }

// Removes only `runId`'s line. The file is deleted when no run is left in it; otherwise it is
// rewritten with its old mtime, so a clear never extends another run's unattended window.
function clearStatus(repoRoot, runId, fsImpl) {
  const marker = markerPath(repoRoot)
  let body
  let st
  try {
    st = fsImpl.statSync(marker)
    body = fsImpl.readFileSync(marker, 'utf8')
  } catch (e) {
    if (e.code === 'ENOENT') return 'none'
    throw withPath(e, marker)
  }
  const runLines = body.split(/\r?\n/).filter((l) => runOfLine(l) !== null)
  const left = runLines.filter((l) => runOfLine(l) !== runId)
  if (left.length === runLines.length) return 'other'
  try {
    if (!left.length) { fsImpl.unlinkSync(marker); return 'cleared' }
    refuseSymlink(marker, fsImpl)
    fsImpl.writeFileSync(marker, `${left.join('\n')}\n`)
    fsImpl.utimesSync(marker, st.atime, st.mtime)
  } catch (e) { throw withPath(e, marker) }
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
