// forge-guard-rules.mjs — the per-command rule helpers of the destructive-command guard
// (scripts/forge-guard.mjs): rm, git, find, xargs, SQL, supabase and vercel. Pure: no fs, env or spawn.

import { pipeText } from './forge-guard-lex.mjs'
import { cmdName, stripPrefixes, targetClass, cwdLeftRepo } from './forge-guard-paths.mjs'

export const RANK = { allow: 0, ask: 1, deny: 2 }
const SQL_EXECUTORS = new Set(['psql', 'mysql', 'mariadb', 'sqlite3'])
const PROTECTED_BRANCH_RE = /^(main|master)$/i
export const ALLOW_NONE = Object.freeze({ decision: 'allow', rule: 'none', reason: 'no rule matched' })

export const verdict = (decision, ruleId, reason) => ({ decision, rule: ruleId, reason })
export const stricter = (a, b) => {
  if (RANK[b.decision] > RANK[a.decision]) return b
  if (RANK[b.decision] === RANK[a.decision] && a.rule === 'none' && b.rule !== 'none') return b
  return a
}

// ── rules ────────────────────────────────────────────────────────────────────

export function ruleRm(args, ctx) {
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

// Global options that point git at another repository: the current branch no longer applies.
const OTHER_REPO_RE = /^(-C|--git-dir|--work-tree)(=|$)/

export function ruleGit(args, ctx) {
  let k = 0
  let otherRepo = false
  while (k < args.length && args[k].startsWith('-')) {
    if (OTHER_REPO_RE.test(args[k])) otherRepo = true
    k += GIT_GLOBAL_VALUE.has(args[k]) ? 2 : 1
  }
  const sub = args[k]
  const rest = args.slice(k + 1)
  // After a cd out of the repo (or one the guard could not follow), or with -C / --git-dir /
  // --work-tree, the branch read from the hook's cwd is not the branch being pushed.
  if (sub === 'push') return rulePush(rest, otherRepo || cwdLeftRepo(ctx) ? { ...ctx, branch: null } : ctx)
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

export function ruleFind(args, ctx) {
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
export function ruleXargs(args) {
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

export function ruleSql(name, args, seg) {
  const executor = SQL_EXECUTORS.has(name) || ((name === 'supabase' || name === 'prisma') && hasDbSub(args, 'execute'))
  if (!executor) return null
  // Each argument, the heredoc and the piped-in text is its own statement source, so a WHERE in
  // one `-c` cannot cover a DELETE in another.
  const sql = [...args, seg.heredoc, pipeText(seg)].join(';\n')
  if (isDestructiveSql(sql)) return verdict('deny', 'sql-destructive', `${name} runs destructive SQL (DROP, TRUNCATE or DELETE without WHERE)`)
  return ALLOW_NONE
}

export function ruleSupabaseReset(args) {
  if (!hasDbSub(args, 'reset')) return null
  if (args.some((a) => a === '--linked' || a === '--db-url' || a.startsWith('--db-url='))) {
    return verdict('deny', 'supabase-reset-remote', 'supabase db reset against a remote database')
  }
  return verdict('ask', 'supabase-reset-local', 'supabase db reset wipes the local database')
}

const VERCEL_VALUE = new Set(['--scope', '--token', '-t', '--target', '--cwd', '--local-config', '-A', '--global-config',
  '-Q', '--team', '-S', '--env', '-e', '--build-env', '-b', '--meta', '-m', '--archive'])
export function ruleVercel(args) {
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
