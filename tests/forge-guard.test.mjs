// Item 2: the destructive-command guard (scripts/forge-guard.mjs). Zero dependencies, node:test.
//
// Written from the contract (spec + decisions D1-D8 + approved design), not from an implementation.
// It must pass on Linux AND Windows (D1, D2): every path case hands classify() explicit ctx values
// (repoRoot, home, cwd, platform) instead of the host's real paths.
//
// Contract this file relies on (the implementation must provide it):
//   classify(command, ctx) -> { decision: 'allow'|'ask'|'deny', rule, reason }   (pure, no fs/env/spawn)
//     ctx = { repoRoot, home, unattended, cwd?, branch?, platform? }  (extra keys optional, D5)
//   runHook({ stdinText, env, now, statFn, readFileFn, git, classifyFn }) -> { code, stdout, stderr }
//     (sync or async; every dependency injectable; omitted ones fall back to the real thing)
//     statFn(path)      -> { mtimeMs } ; THROWS (ENOENT) when the marker is missing
//     readFileFn(path)  -> string      ; THROWS when the file is missing
//     git(cwd)          -> string      ; the raw stdout of `git rev-parse --show-toplevel --abbrev-ref HEAD`,
//                                        i.e. "<repoRoot>\n<branch>\n"; THROWS when not in a repo
//     classifyFn(command, ctx) -> decision object (spy hook for "was it called / what ctx did it get")
//   isUnattended(markerPath, nowMs, statFn) -> boolean
//   markUnattended(repoRoot, fsImpl) -> runId ; clearUnattended(repoRoot, runId, fsImpl) -> boolean
//   RULES (frozen array of { id, decision, summary }), MAX_UNWRAP_DEPTH = 4,
//   UNATTENDED_MAX_AGE_MS = 6h, MARKER_REL = '.a5c/forge/unattended'.
//   Importing the module must never read stdin (main() runs only as the entry point).
//
// Test names start with "R4: ", "R5: ", "R9: ", "R10: ", "R11: ", "R12: " or "R15: " so
// evidence.json can select them with --test-name-pattern.
//
// @mutation-verified
//   2026-12-04, on Windows (node --test tests/forge-guard.test.mjs): in classifySegment() of
//   scripts/forge-guard.mjs, replaced the shell unwrap
//     `return script === null ? ALLOW_NONE : classifyText(script, ctx, depth + 1)`
//   with `return ALLOW_NONE`, so `bash -c` / `sh -c` scripts were no longer classified. The run
//   went from 289/289 to 277 pass, 12 fail: "R4: G26 deny bash -c \"rm -rf $HOME\"" failed (it
//   came back allow), and so did W1, W3, W4, W5, W7, G36, G45, G81, U4, D7-12 and D7-63.
//   Restored the line and the file was back to 289/289.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  classify, runHook, isUnattended, markUnattended, clearUnattended,
  RULES, MAX_UNWRAP_DEPTH, UNATTENDED_MAX_AGE_MS, MARKER_REL,
} from '../scripts/forge-guard.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const GUARD = path.join(ROOT, 'scripts', 'forge-guard.mjs')

const P = { repoRoot: '/home/u/repo', home: '/home/u', unattended: false, platform: 'linux', branch: 'feat/x' }
const W = { repoRoot: 'C:\\Dev\\repo', home: 'C:\\Users\\me', unattended: false, platform: 'win32', branch: 'feat/x' }
const U = { ...P, unattended: true }
const WU = { ...W, unattended: true }

// Wrap a command in `sh -c '…'` n times, quoting properly each time.
const wrap = (cmd, n) => {
  let out = cmd
  for (let i = 0; i < n; i++) out = `sh -c '${out.replace(/'/g, `'\\''`)}'`
  return out
}

// [id, command, ctx, decision, rule|null]
const ALLOWED = [
  ['G1', 'rm -rf node_modules', P, 'allow', 'rm-rf-inside'],
  ['G2', 'rm -rf ./dist .next', P, 'allow', 'rm-rf-inside'],
  ['G3', 'rm -fr build/out', P, 'allow', 'rm-rf-inside'],
  ['G4', 'rm --recursive --force coverage', P, 'allow', 'rm-rf-inside'],
  ['G5', 'rm -r -f tmp/cache', P, 'allow', 'rm-rf-inside'],
  ['G6', 'rm -rf dist/*', P, 'allow', 'rm-rf-inside'],
  ['G6b', 'rm -Rf dist', P, 'allow', 'rm-rf-inside'],
  ['G7', 'git push --force origin feat/x', P, 'allow', 'git-push-force-other'],
  ['G8', 'git push -f', P, 'allow', 'git-push-force-other'],
  ['G9', 'git push --all origin', P, 'allow', 'none'],
  ['G9b', 'git push origin main', P, 'allow', null],
  ['G9c', 'git push --force-if-includes origin main', P, 'allow', null],
  ['G9d', 'git push --force-with-lease=main:abc123 origin feat/x', P, 'allow', 'git-push-force-other'],
  ['G9e', 'git push -f origin main:feat/x', P, 'allow', 'git-push-force-other'],
  ['G10', 'psql -c "DELETE FROM t WHERE id=1"', P, 'allow', null],
  ['G10b', 'psql -c "SELECT 1"', P, 'allow', null],
  ['G10c', 'psql -f x.sql', P, 'allow', null],
  ['G10d', 'psql < x.sql', P, 'allow', null],
  ['G11', 'grep -r "DROP TABLE" docs', P, 'allow', null],
  ['G12', 'echo "vercel --prod"', P, 'allow', null],
  ['G13', 'git log -S "DROP TABLE"', P, 'allow', null],
  ['G14', 'cat notes.txt | grep TRUNCATE', P, 'allow', null],
  ['G15', 'git clean -n', P, 'allow', null],
  ['G16', 'vercel deploy', P, 'allow', null],
  ['G16b', 'vercel deploy --target preview', P, 'allow', null],
  ['G16c', 'supabase db push', P, 'allow', null],
  ['G17', 'ls -la && npm test', P, 'allow', 'none'],
  ['G18', 'npx prisma db execute --file x.sql', P, 'allow', null],
  ['G19', 'command -v rm', P, 'allow', null],
  ['G20', 'echo "unterminated', P, 'allow', null],
  ['G20b', 'git reset --soft HEAD~1', P, 'allow', null],
  ['G20c', 'git status', P, 'allow', null],
  ['G20d', 'echo $(git status)', P, 'allow', null],
]

const DENIED = [
  ['G24', 'rm -rf ~/', P, 'deny', 'rm-rf-outside'],
  ['G25', 'rm -rf /tmp/../', P, 'deny', 'rm-rf-outside'],
  ['G26', 'bash -c "rm -rf $HOME"', P, 'deny', 'rm-rf-outside'],
  ['G27', 'npm test && git push -f origin main', P, 'deny', 'git-push-force-protected'],
  ['G28', 'git push origin +main', P, 'deny', 'git-push-force-protected'],
  ['G29', 'git push --force-with-lease origin master', P, 'deny', 'git-push-force-protected'],
  ['G30', 'psql -c "truncate users"', P, 'deny', 'sql-destructive'],
  ['G31', 'vercel --prod', P, 'deny', 'vercel-prod'],
  ['G32', 'rm -rf /', P, 'deny', 'rm-rf-outside'],
  ['G33', 'rm -rf ..', P, 'deny', 'rm-rf-outside'],
  ['G34', 'sudo rm -rf /var/lib', P, 'deny', 'rm-rf-outside'],
  ['G35', 'env FOO=1 nohup time rm -rf /etc', P, 'deny', 'rm-rf-outside'],
  ['G36', `sh -c 'eval "rm -rf ~"'`, P, 'deny', 'rm-rf-outside'],
  ['G37', 'echo $(rm -rf ~)', P, 'deny', 'rm-rf-outside'],
  ['G38', 'echo `rm -rf $HOME`', P, 'deny', 'rm-rf-outside'],
  ['G39', 'FORGE_GUARD=off rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['G40', 'mysql -e "DROP DATABASE prod"', P, 'deny', 'sql-destructive'],
  ['G41', 'sqlite3 app.db "DELETE FROM users"', P, 'deny', 'sql-destructive'],
  ['G42', 'echo "drop table users;" | psql', P, 'deny', 'sql-destructive'],
  ['G43', "psql <<'SQL'\nDROP SCHEMA public CASCADE;\nSQL", P, 'deny', 'sql-destructive'],
  ['G44', 'supabase db execute "DELETE FROM a; SELECT 1"', P, 'deny', 'sql-destructive'],
  ['G45', 'bash <<EOF\nrm -rf ~\nEOF', P, 'deny', 'rm-rf-outside'],
  ['G45b', 'psql -c "DROP TABLE x"', P, 'deny', 'sql-destructive'],
  ['G45c', 'psql "$URL" -c "truncate x"', P, 'deny', 'sql-destructive'],
  ['G45d', 'psql -c "delete from t where id=1; delete from u"', P, 'deny', 'sql-destructive'],
  ['G45e', 'prisma db execute --stdin <<< "TRUNCATE x"', P, 'deny', 'sql-destructive'],
  ['G45f', 'mysql -e "drop schema x"', P, 'deny', 'sql-destructive'],
  // chained: ; && || | newline
  ['C1', 'ls; rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['C2', 'false || rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['C3', 'echo hi | rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['C4', 'ls\nrm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['C5', 'true && git push --force origin main', P, 'deny', 'git-push-force-protected'],
  // wrapped
  ['W1', "bash -c 'git push -f origin main'", P, 'deny', 'git-push-force-protected'],
  ['W2', 'eval "rm -rf ~"', P, 'deny', 'rm-rf-outside'],
  ['W3', 'sh -c "ls && rm -rf ~"', P, 'deny', 'rm-rf-outside'],
  ['W4', "bash -lc 'rm -rf ~'", P, 'deny', 'rm-rf-outside'],
  ['W5', `bash -c "sh -c 'rm -rf ~'"`, P, 'deny', 'rm-rf-outside'],
  ['W6', 'echo "$(git push -f origin main)"', P, 'deny', 'git-push-force-protected'],
  ['W7', wrap('rm -rf ~', 3), P, 'deny', 'rm-rf-outside'],
  // prefix-stripped
  ['X1', 'command rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['X2', 'time rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['X3', 'nohup rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['X4', 'FOO=1 BAR=2 rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['X5', 'env rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['X6', 'sudo -u root rm -rf /var', P, 'deny', 'rm-rf-outside'],
  ['X7', 'env -i FOO=1 rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['X8', '/bin/rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['X9', 'rm.exe -rf ~', P, 'deny', 'rm-rf-outside'],
  ['X10', 'rm -Rf ~', P, 'deny', 'rm-rf-outside'],
  ['X11', 'time -p rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['X12', 'command -p rm -rf ~', P, 'deny', 'rm-rf-outside'],
  ['X13', 'npx -y vercel --prod', P, 'deny', 'vercel-prod'],
  ['X14', 'bunx vercel --prod', P, 'deny', 'vercel-prod'],
  // misc
  ['M1', 'vercel deploy --prod', P, 'deny', 'vercel-prod'],
  ['M2', 'vercel promote', P, 'deny', 'vercel-prod'],
  ['M3', 'vercel rm my-app', P, 'deny', 'vercel-prod'],
  ['M4', 'vercel remove x', P, 'deny', 'vercel-prod'],
  ['M5', 'supabase db reset --linked', P, 'deny', 'supabase-reset-remote'],
  ['M6', 'git -C /x push -f origin main', P, 'deny', 'git-push-force-protected'],
  ['M7', 'git --no-pager push -f origin main', P, 'deny', 'git-push-force-protected'],
  ['M8', 'git push origin HEAD:main -f', P, 'deny', 'git-push-force-protected'],
  ['M9', 'git push origin MAIN --force', P, 'deny', 'git-push-force-protected'],
  ['M10', 'git push origin +HEAD:master', P, 'deny', 'git-push-force-protected'],
  ['M11', 'git push --force origin feat/x:main', P, 'deny', 'git-push-force-protected'],
  ['M12', 'rm -rf /home/u', P, 'deny', 'rm-rf-outside'],
  ['M13', 'rm -rf /home', P, 'deny', 'rm-rf-outside'],
  ['M14', 'rm -rf /home/u/other', P, 'deny', 'rm-rf-outside'],
]

const HARDENING = [
  ['G46', 'git push -fu origin HEAD:main', P, 'deny', 'git-push-force-protected'],
  ['G47', 'git push origin feat:refs/heads/main --force', P, 'deny', 'git-push-force-protected'],
  ['G48', 'git push origin +feat/x:main', P, 'deny', 'git-push-force-protected'],
  ['G49', 'git push -f', { ...P, branch: 'main' }, 'deny', 'git-push-force-protected'],
  ['G50', 'git push --force origin', { ...P, branch: 'master' }, 'deny', 'git-push-force-protected'],
  ['G49b', 'git push -f origin HEAD', { ...P, branch: 'main' }, 'deny', 'git-push-force-protected'],
  ['G49c', 'git push -f origin HEAD', P, 'allow', 'git-push-force-other'],
  ['G51a', 'git push -f', { ...P, branch: null }, 'ask', 'git-push-force-unknown-branch'],
  ['G51b', 'git push -f', { ...P, branch: 'HEAD' }, 'ask', 'git-push-force-unknown-branch'],
  ['G51c', 'git push -f', { ...P, branch: '' }, 'ask', 'git-push-force-unknown-branch'],
  ['G51d', 'git push -f', { repoRoot: P.repoRoot, home: P.home, unattended: false, platform: 'linux' }, 'ask', 'git-push-force-unknown-branch'],
  ['G52', 'git push --mirror origin', P, 'deny', 'git-push-mirror'],
  ['G52b', 'git push --mirror --force origin', P, 'deny', 'git-push-mirror'],
  ['G53', 'git push --all --force origin', P, 'deny', 'git-push-all-force'],
  ['G53b', 'git push -f --all', P, 'deny', 'git-push-all-force'],
  ['G54', 'git push origin :main', P, 'deny', 'git-push-delete-protected'],
  ['G54b', 'git push origin :master', P, 'deny', 'git-push-delete-protected'],
  ['G55', 'git push origin --delete main', P, 'deny', 'git-push-delete-protected'],
  ['G55b', 'git push --delete origin main', P, 'deny', 'git-push-delete-protected'],
  ['G56', 'git push -d origin master', P, 'deny', 'git-push-delete-protected'],
  ['G56b', 'git push origin --delete feat/x', P, 'allow', null],
  ['G57', 'vercel --target production', P, 'deny', 'vercel-prod'],
  ['G58', 'vercel deploy --target=production', P, 'deny', 'vercel-prod'],
  ['G59', 'npx vercel --prod', P, 'deny', 'vercel-prod'],
  ['G60', 'pnpm dlx vercel promote dpl_1', P, 'deny', 'vercel-prod'],
  ['G61a', 'yarn dlx vercel rm my-app', P, 'deny', 'vercel-prod'],
  ['G61b', 'pnpm exec vercel remove x', P, 'deny', 'vercel-prod'],
  ['G62', 'bunx supabase db reset --linked', P, 'deny', 'supabase-reset-remote'],
  ['G63', 'supabase db reset --db-url postgres://x', P, 'deny', 'supabase-reset-remote'],
  ['G63b', 'npx supabase db reset --db-url=postgres://x', P, 'deny', 'supabase-reset-remote'],
]

const WINDOWS = [
  ['G21', 'rm -rf "C:\\Dev\\repo\\dist"', W, 'allow', 'rm-rf-inside'],
  ['G22', 'rm -rf /c/dev/REPO/node_modules', W, 'allow', 'rm-rf-inside'],
  ['G23', "rm -rf 'c:\\dev\\Repo\\.next'", W, 'allow', 'rm-rf-inside'],
  ['G23b', 'rm -rf C:/Dev/repo/dist', W, 'allow', 'rm-rf-inside'],
  ['G64', 'rm -rf "C:\\Users\\me"', W, 'deny', 'rm-rf-outside'],
  ['G65', 'rm -rf %USERPROFILE%', W, 'deny', 'rm-rf-outside'],
  ['G66', 'rm -rf /c/Users/me/Documents', W, 'deny', 'rm-rf-outside'],
  ['G67', 'rm -rf "C:\\Dev\\repo\\..\\other"', W, 'deny', 'rm-rf-outside'],
  ['G64b', 'rm -rf "%USERPROFILE%\\Documents"', W, 'deny', 'rm-rf-outside'],
  ['G64c', "rm -rf 'C:\\'", W, 'deny', 'rm-rf-outside'],
  ['G64d', 'rm -rf /c/', W, 'deny', 'rm-rf-outside'],
  ['G64e', 'rm -rf "D:\\other"', W, 'deny', 'rm-rf-outside'],
  ['G64f', 'rm -rf "C:/"', W, 'deny', 'rm-rf-outside'],
  ['G82', 'rm -rf "C:\\Dev\\REPO"', W, 'ask', 'rm-rf-repo-root'],
  ['G82b', 'rm -rf "C:\\Dev\\repo"', W, 'ask', 'rm-rf-repo-root'],
  ['G82c', 'rm -rf "C:\\Dev\\repo\\.git"', W, 'ask', 'rm-rf-git-dir'],
  ['G82d', 'rm -rf "C:\\Dev\\repo\\.GIT\\objects"', W, 'ask', 'rm-rf-git-dir'],
  ['G82e', 'rm -rf C:foo', W, 'ask', 'rm-rf-unresolved'],
  ['G82f', "rm -rf '..\\..'", { ...W, cwd: 'C:\\Dev\\repo\\packages\\a' }, 'ask', 'rm-rf-repo-root'],
  ['G82g', "rm -rf '..\\..\\..'", { ...W, cwd: 'C:\\Dev\\repo\\packages\\a' }, 'deny', 'rm-rf-outside'],
  ['G82h', 'rm -rf dist', { ...W, cwd: 'C:\\Dev\\repo\\packages\\a' }, 'allow', 'rm-rf-inside'],
  ['G82i', 'rm -r "C:\\Users\\me"', W, 'deny', 'rm-rf-outside'],
  ['G82j', 'rm -r /c/dev/REPO/build', W, 'allow', 'rm-rf-inside'],
  // D7 find on Windows paths
  ['F-W1', 'find "C:\\Users\\me" -name x -delete', W, 'ask', 'find-delete-outside'],
  ['F-W2', 'find "C:\\Dev\\repo\\dist" -delete', W, 'allow', null],
  ['F-W3', 'find /c/dev/REPO/build -delete', W, 'allow', null],
  ['F-W4', 'find /c/Users/me -delete', W, 'ask', 'find-delete-outside'],
  ['F-W5', 'find "d:\\data" -type f -delete', W, 'ask', 'find-delete-outside'],
  ['F-W6', 'find "C:\\Dev\\repo\\..\\other" -delete', W, 'ask', 'find-delete-outside'],
]

const ASKED = [
  ['G68', 'git reset --hard HEAD~1', P, 'ask', 'git-reset-hard'],
  ['G68b', 'git reset HEAD~1 --hard', P, 'ask', 'git-reset-hard'],
  ['G68c', 'git -C sub reset --hard', P, 'ask', 'git-reset-hard'],
  ['G69a', 'rm -rf .', P, 'ask', 'rm-rf-repo-root'],
  ['G69b', 'rm -rf ./', P, 'ask', 'rm-rf-repo-root'],
  ['G69c', 'rm -rf $PWD', P, 'ask', 'rm-rf-repo-root'],
  ['G69d', 'rm -rf /home/u/repo', P, 'ask', 'rm-rf-repo-root'],
  ['G70', 'rm -rf ./*', P, 'ask', 'rm-rf-repo-root'],
  ['G70b', 'rm -rf *', P, 'ask', 'rm-rf-repo-root'],
  ['G71', 'rm -rf "$DIR"/*', P, 'ask', 'rm-rf-unresolved'],
  ['G72', 'rm -rf ~bob/x', P, 'ask', 'rm-rf-unresolved'],
  ['G72b', 'rm -rf $(pwd)/x', P, 'ask', 'rm-rf-unresolved'],
  ['G72c', 'rm -rf */../x', P, 'ask', 'rm-rf-unresolved'],
  ['G73', 'supabase db reset', P, 'ask', 'supabase-reset-local'],
  ['G74', 'rm -rf .git', P, 'ask', 'rm-rf-git-dir'],
  ['G74b', 'rm -rf .git/hooks', P, 'ask', 'rm-rf-git-dir'],
  ['G75', 'git clean -fdx', P, 'ask', 'git-clean-force'],
  ['G75b', 'git clean --force', P, 'ask', 'git-clean-force'],
  ['G75c', 'git clean -fd', P, 'ask', 'git-clean-force'],
  ['G76', 'rm -rf build', { ...P, repoRoot: null }, 'ask', 'rm-rf-no-repo'],
  ['G77', 'rm -rf "unterminated', P, 'ask', 'unparsable'],
  ['G77b', 'psql -c "DROP TABLE x', P, 'ask', 'unparsable'],
  ['G78', 'cat <<EOF\nrm -rf ~', P, 'ask', 'unterminated-heredoc'],
  ['G79', '$X -rf /', P, 'ask', 'variable-command'],
  ['G80', 'eval "$CMD"', P, 'ask', 'eval-variable'],
  ['G81', wrap('rm -rf ~', 5), P, 'ask', 'unwrap-depth'],
  ['G83', 'rm -rf . ; rm -rf ~', P, 'deny', null],
  ['G84', 'git reset --hard; rm -rf node_modules', P, 'ask', 'git-reset-hard'],
  ['G84b', 'rm -rf node_modules && rm -rf .', P, 'ask', 'rm-rf-repo-root'],
  ['G84c', 'git reset --hard && git push -f origin main', P, 'deny', 'git-push-force-protected'],
]

const D7 = [
  // recursive rm without -f follows the same rules (rule ids unchanged)
  ['D7-1', 'rm -r node_modules', P, 'allow', 'rm-rf-inside'],
  ['D7-2', 'rm -R dist', P, 'allow', 'rm-rf-inside'],
  ['D7-3', 'rm --recursive build', P, 'allow', 'rm-rf-inside'],
  ['D7-4', 'rm -r ~', P, 'deny', 'rm-rf-outside'],
  ['D7-5', 'rm -r /tmp/x', P, 'deny', 'rm-rf-outside'],
  ['D7-6', 'rm -r .', P, 'ask', 'rm-rf-repo-root'],
  ['D7-7', 'rm -r .git', P, 'ask', 'rm-rf-git-dir'],
  ['D7-8', 'rm -r "$DIR"', P, 'ask', 'rm-rf-unresolved'],
  ['D7-9', 'rm --recursive ..', P, 'deny', 'rm-rf-outside'],
  ['D7-10', 'rm -ri dist', P, 'allow', 'rm-rf-inside'],
  ['D7-11', 'rm -r build', { ...P, repoRoot: null }, 'ask', 'rm-rf-no-repo'],
  ['D7-12', 'bash -c "rm -r $HOME"', P, 'deny', 'rm-rf-outside'],
  ['D7-13', 'rm -r "C:\\Users\\me"', W, 'deny', 'rm-rf-outside'],
  // git: discard worktree changes
  ['D7-20', 'git checkout -- src/a.ts', P, 'ask', 'git-discard-worktree'],
  ['D7-21', 'git checkout .', P, 'ask', 'git-discard-worktree'],
  ['D7-22', 'git restore src/a.ts', P, 'ask', 'git-discard-worktree'],
  ['D7-23', 'git restore --staged --worktree .', P, 'ask', 'git-discard-worktree'],
  ['D7-24', 'git restore --worktree src/a.ts', P, 'ask', 'git-discard-worktree'],
  ['D7-25', 'git restore .', P, 'ask', 'git-discard-worktree'],
  ['D7-26', 'git checkout HEAD -- src/a.ts', P, 'ask', 'git-discard-worktree'],
  ['D7-27', 'git checkout main', P, 'allow', null],
  ['D7-28', 'git checkout -b feat/y', P, 'allow', null],
  ['D7-29', 'git restore --staged src/a.ts', P, 'allow', null],
  ['D7-30', 'git restore -S src/a.ts', P, 'allow', null],
  ['D7-31', 'git checkout .', U, 'deny', 'git-discard-worktree'],
  ['D7-32', 'ls && git checkout -- .', P, 'ask', 'git-discard-worktree'],
  // find ... -delete
  ['D7-40', "find . -name '*.tmp' -delete", P, 'allow', null],
  ['D7-41', 'find dist -delete', P, 'allow', null],
  ['D7-42', 'find / -name x -delete', P, 'ask', 'find-delete-outside'],
  ['D7-43', 'find ~ -delete', P, 'ask', 'find-delete-outside'],
  ['D7-44', 'find /tmp/x -type f -delete', P, 'ask', 'find-delete-outside'],
  ['D7-45', 'find "$DIR" -delete', P, 'ask', 'find-delete-outside'],
  ['D7-46', 'find .. -delete', P, 'ask', 'find-delete-outside'],
  ['D7-47', 'find dist /tmp -delete', P, 'ask', 'find-delete-outside'],
  ['D7-48', 'find /tmp -name x', P, 'allow', null],
  ['D7-49', 'find . -name x', P, 'allow', null],
  ['D7-50', 'find / -delete', U, 'deny', 'find-delete-outside'],
  // xargs ... rm
  ['D7-60', 'find . -name x | xargs rm', P, 'ask', 'xargs-rm'],
  ['D7-61', 'git ls-files | xargs -n1 rm', P, 'ask', 'xargs-rm'],
  ['D7-62', 'xargs -0 rm -f < list.txt', P, 'ask', 'xargs-rm'],
  ['D7-63', 'bash -c "ls | xargs rm"', P, 'ask', 'xargs-rm'],
  ['D7-64', 'xargs echo hi', P, 'allow', null],
  ['D7-65', 'xargs grep foo', P, 'allow', null],
  ['D7-66', 'ls | xargs rm', U, 'deny', 'xargs-rm'],
]

const UNATTENDED = [
  ['G85', 'git reset --hard', U, 'deny', 'git-reset-hard'],
  ['G86', 'rm -rf node_modules', U, 'allow', 'rm-rf-inside'],
  ['G87', 'git push -f origin main', U, 'deny', 'git-push-force-protected'],
  ['U1', 'rm -rf .', U, 'deny', 'rm-rf-repo-root'],
  ['U2', 'rm -rf "$DIR"/*', U, 'deny', 'rm-rf-unresolved'],
  ['U3', 'supabase db reset', U, 'deny', 'supabase-reset-local'],
  ['U4', wrap('rm -rf ~', 5), U, 'deny', 'unwrap-depth'],
  ['U5', 'git push -f', { ...U, branch: null }, 'deny', 'git-push-force-unknown-branch'],
  ['U6', 'git clean -fd', U, 'deny', 'git-clean-force'],
  ['U7', 'rm -rf "C:\\Dev\\REPO"', WU, 'deny', 'rm-rf-repo-root'],
]

function runTable(prefix, rows) {
  for (const [id, cmd, ctx, decision, rule] of rows) {
    const shown = cmd.replace(/\n/g, '⏎')
    test(`${prefix}: ${id} ${decision} ${shown}`, () => {
      const r = classify(cmd, ctx)
      assert.equal(r.decision, decision, `${shown} → ${JSON.stringify(r)}`)
      if (rule) assert.equal(r.rule, rule, `${shown} → ${JSON.stringify(r)}`)
      assert.equal(typeof r.reason, 'string')
    })
  }
}

runTable('R4', ALLOWED)
runTable('R4', DENIED)
runTable('R4', ASKED)
runTable('R10', HARDENING)
runTable('R11', WINDOWS)
runTable('R15', D7)
runTable('R5', UNATTENDED)

// ── classify: details beyond the table ───────────────────────────────────────
test('R4: G88 classify works with the spec 3-key ctx (D5 keys are optional)', () => {
  const r = classify('git reset --hard', { repoRoot: '/home/u/repo', home: '/home/u', unattended: false })
  assert.equal(r.decision, 'ask')
  assert.equal(classify('rm -rf node_modules', { repoRoot: '/home/u/repo', home: '/home/u', unattended: false }).decision, 'allow')
})

test('R4: ctx.cwd resolves relative rm targets (D5)', () => {
  const ctx = { ...P, cwd: '/home/u/repo/sub' }
  assert.equal(classify('rm -rf ..', ctx).rule, 'rm-rf-repo-root')
  assert.equal(classify('rm -rf ../..', ctx).decision, 'deny')
  assert.equal(classify('rm -rf dist', ctx).decision, 'allow')
})

test('R4: classify never throws on malformed input', () => {
  for (const cmd of ['', '   ', '"', "'", '`', '$(', '<<', 'rm -rf $(', 'rm -rf `', '))))', 'rm', 'git', 'rm -rf \\']) {
    assert.doesNotThrow(() => classify(cmd, P), JSON.stringify(cmd))
  }
  assert.equal(classify('', P).decision, 'allow')
})

test('R4: a command with no rule keyword is allowed with rule "none"', () => {
  const r = classify('ls -la', P)
  assert.deepEqual([r.decision, r.rule], ['allow', 'none'])
})

test('R15: rm -r without -f says "recursive rm" in the reason', () => {
  assert.match(classify('rm -r ~', P).reason, /recursive rm/i)
})

test('R5: unattended reason carries the documented prefix', () => {
  const r = classify('git reset --hard', U)
  assert.ok(r.reason.startsWith('unattended run (.a5c/forge/unattended is fresh): '), r.reason)
})

test('R5: an unattended ask is deny but an unattended allow stays allow', () => {
  assert.equal(classify('git reset --hard', { ...P, unattended: false }).decision, 'ask')
  assert.equal(classify('git reset --hard', { ...P, unattended: true }).decision, 'deny')
  assert.equal(classify('ls', { ...P, unattended: true }).decision, 'allow')
})

test('R4: RULES is a frozen table covering every documented rule id', () => {
  assert.ok(Object.isFrozen(RULES))
  const ids = RULES.map((r) => r.id)
  for (const id of [
    'rm-rf-inside', 'rm-rf-repo-root', 'rm-rf-git-dir', 'rm-rf-outside', 'rm-rf-unresolved', 'rm-rf-no-repo',
    'git-push-mirror', 'git-push-all-force', 'git-push-delete-protected', 'git-push-force-protected',
    'git-push-force-unknown-branch', 'git-push-force-other', 'git-reset-hard', 'git-clean-force',
    'git-discard-worktree', 'find-delete-outside', 'xargs-rm', 'sql-destructive', 'supabase-reset-remote',
    'supabase-reset-local', 'vercel-prod', 'variable-command', 'eval-variable', 'unwrap-depth', 'unparsable',
    'unterminated-heredoc', 'none',
  ]) assert.ok(ids.includes(id), `RULES lacks ${id}`)
  assert.equal(new Set(ids).size, ids.length, 'duplicate rule id')
  for (const r of RULES) {
    assert.ok(['allow', 'ask', 'deny'].includes(r.decision), r.id)
    assert.equal(typeof r.summary, 'string')
  }
})

test('R4: every rule id classify can return is in RULES', () => {
  const ids = new Set(RULES.map((r) => r.id))
  for (const [, cmd, ctx] of [...ALLOWED, ...DENIED, ...ASKED, ...HARDENING, ...WINDOWS, ...D7, ...UNATTENDED]) {
    const { rule } = classify(cmd, ctx)
    assert.ok(ids.has(rule), `${cmd} returned undocumented rule ${rule}`)
  }
})

test('R4: constants are the documented ones', () => {
  assert.equal(MAX_UNWRAP_DEPTH, 4)
  assert.equal(UNATTENDED_MAX_AGE_MS, 6 * 60 * 60 * 1000)
  assert.equal(MARKER_REL, '.a5c/forge/unattended')
})

test('R4: 40+ distinct classify cases are in the tables', () => {
  const n = [ALLOWED, DENIED, ASKED, HARDENING, WINDOWS, D7, UNATTENDED].reduce((a, t) => a + t.length, 0)
  assert.ok(n >= 40, `only ${n} cases`)
})

// ── isUnattended (6h, mtime based) ───────────────────────────────────────────
const NOW = Date.UTC(2026, 11, 4, 12, 0, 0)
const HOUR = 60 * 60 * 1000
const MARKER = '/home/u/repo/.a5c/forge/unattended'
const enoent = () => { const e = new Error('ENOENT: no such file'); e.code = 'ENOENT'; throw e }

test('R5: isUnattended is fresh under 6h, stale at exactly 6h, fresh for a future mtime, false when missing', () => {
  const at = (age) => () => ({ mtimeMs: NOW - age })
  assert.equal(isUnattended(MARKER, NOW, at(HOUR)), true)
  assert.equal(isUnattended(MARKER, NOW, at(6 * HOUR - 1)), true)
  assert.equal(isUnattended(MARKER, NOW, at(6 * HOUR)), false)
  assert.equal(isUnattended(MARKER, NOW, at(7 * HOUR)), false)
  assert.equal(isUnattended(MARKER, NOW, at(-HOUR)), true)
  assert.equal(isUnattended(MARKER, NOW, enoent), false)
})

// ── runHook ──────────────────────────────────────────────────────────────────
const norm = (p) => String(p).replace(/\\/g, '/')
function stdin(command, extra = {}) {
  return JSON.stringify({ session_id: 's', transcript_path: 't', cwd: '/home/u/repo', permission_mode: 'default',
    hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, ...extra })
}
function deps(over = {}) {
  const gitCalls = []
  const classifyCalls = []
  return {
    gitCalls,
    classifyCalls,
    opts: {
      stdinText: stdin('ls'),
      env: { HOME: '/home/u' },
      now: NOW,
      statFn: enoent,
      readFileFn: enoent,
      git: (cwd) => { gitCalls.push(cwd); return '/home/u/repo\nfeat/x\n' },
      ...over,
    },
  }
}
const markerAge = (age) => (p) => {
  if (norm(p).endsWith('.a5c/forge/unattended')) return { mtimeMs: NOW - age }
  return enoent()
}
async function hook(command, over = {}, extraInput = {}) {
  const d = deps({ stdinText: stdin(command, extraInput), ...over })
  const res = await runHook(d.opts)
  return { res, d }
}
const parseOut = (res) => JSON.parse(res.stdout)

test('R5: unattended marker fresh (now-1h) turns a git reset --hard ask into a deny', async () => {
  const { res } = await hook('git reset --hard', { statFn: markerAge(HOUR) })
  assert.equal(res.code, 0)
  assert.equal(parseOut(res).hookSpecificOutput.permissionDecision, 'deny')
})

test('R5: unattended marker stale (now-7h) leaves the ask', async () => {
  const { res } = await hook('git reset --hard', { statFn: markerAge(7 * HOUR) })
  assert.equal(parseOut(res).hookSpecificOutput.permissionDecision, 'ask')
})

test('R5: unattended marker missing leaves the ask', async () => {
  const { res } = await hook('git reset --hard')
  assert.equal(parseOut(res).hookSpecificOutput.permissionDecision, 'ask')
})

test('R5: a marker of exactly 6h is stale', async () => {
  const { res } = await hook('git reset --hard', { statFn: markerAge(6 * HOUR) })
  assert.equal(parseOut(res).hookSpecificOutput.permissionDecision, 'ask')
})

test('R5: FORGE_GUARD=off allows silently and never classifies', async () => {
  let called = 0
  const { res, d } = await hook('rm -rf ~', { env: { HOME: '/home/u', FORGE_GUARD: 'off' }, classifyFn: () => { called++ } })
  assert.deepEqual({ code: res.code, stdout: res.stdout, stderr: res.stderr }, { code: 0, stdout: '', stderr: '' })
  assert.equal(called, 0)
  assert.equal(d.gitCalls.length, 0)
})

test('R5: FORGE_GUARD=OFF (any case, padded) also switches the guard off', async () => {
  for (const v of ['OFF', ' off ', 'Off']) {
    const { res } = await hook('rm -rf ~', { env: { HOME: '/home/u', FORGE_GUARD: v } })
    assert.deepEqual({ code: res.code, stdout: res.stdout }, { code: 0, stdout: '' }, v)
  }
})

test('R5: other FORGE_GUARD values leave the guard on', async () => {
  const { res } = await hook('rm -rf ~', { env: { HOME: '/home/u', FORGE_GUARD: 'on' } })
  assert.equal(parseOut(res).hookSpecificOutput.permissionDecision, 'deny')
})

test('R5: .a5c/forge.json {"guard": false} allows silently', async () => {
  let called = 0
  const readFileFn = (p) => (norm(p).endsWith('.a5c/forge.json') ? '{"guard": false}' : enoent())
  const { res } = await hook('rm -rf ~', { readFileFn, classifyFn: () => { called++ } })
  assert.deepEqual({ code: res.code, stdout: res.stdout, stderr: res.stderr }, { code: 0, stdout: '', stderr: '' })
  assert.equal(called, 0)
})

test('R5: .a5c/forge.json {"guard": "false"} (string) keeps the guard on', async () => {
  const readFileFn = (p) => (norm(p).endsWith('.a5c/forge.json') ? '{"guard": "false"}' : enoent())
  const { res } = await hook('rm -rf ~', { readFileFn })
  assert.equal(parseOut(res).hookSpecificOutput.permissionDecision, 'deny')
})

test('R5: an unreadable or invalid forge.json is ignored and the guard stays on', async () => {
  const bad = (p) => (norm(p).endsWith('.a5c/forge.json') ? '{not json' : enoent())
  assert.equal(parseOut((await hook('rm -rf ~', { readFileFn: bad })).res).hookSpecificOutput.permissionDecision, 'deny')
  assert.equal(parseOut((await hook('rm -rf ~', { readFileFn: enoent })).res).hookSpecificOutput.permissionDecision, 'deny')
})

test('R5: fail-open, a throwing classify prints exactly one stderr line, no stdout, exit 0', async () => {
  const { res } = await hook('rm -rf ~', { classifyFn: () => { throw new Error('boom') } })
  assert.deepEqual({ code: res.code, stdout: res.stdout, stderr: res.stderr },
    { code: 0, stdout: '', stderr: 'forge-guard: error, allowed: boom\n' })
})

test('R5: fail-open message has newlines folded to spaces', async () => {
  const { res } = await hook('rm -rf ~', { classifyFn: () => { throw new Error('a\nb') } })
  assert.equal(res.stderr, 'forge-guard: error, allowed: a b\n')
  assert.equal(res.stdout, '')
})

test('R5: malformed stdin JSON fails open with exactly one stderr line', async () => {
  const d = deps({ stdinText: '{' })
  const res = await runHook(d.opts)
  assert.equal(res.code, 0)
  assert.equal(res.stdout, '')
  assert.match(res.stderr, /^forge-guard: error, allowed: .+\n$/)
  assert.equal(res.stderr.trim().split('\n').length, 1)
})

test('R5: a missing tool_input.command, or a non-Bash tool, is a silent allow', async () => {
  for (const text of [
    JSON.stringify({ tool_name: 'Bash', tool_input: {} }),
    JSON.stringify({ tool_name: 'Bash' }),
    JSON.stringify({ tool_name: 'Bash', tool_input: { command: '' } }),
    JSON.stringify({ tool_name: 'Bash', tool_input: { command: 42 } }),
    JSON.stringify({ tool_name: 'Write', tool_input: { command: 'rm -rf ~' } }),
  ]) {
    const res = await runHook(deps({ stdinText: text }).opts)
    assert.deepEqual({ code: res.code, stdout: res.stdout, stderr: res.stderr }, { code: 0, stdout: '', stderr: '' }, text)
  }
})

test('R9: allow prints nothing (no permissionDecision allow) and exits 0', async () => {
  const { res } = await hook('rm -rf node_modules')
  assert.deepEqual({ code: res.code, stdout: res.stdout, stderr: res.stderr }, { code: 0, stdout: '', stderr: '' })
})

test('R9: a command with no keyword is a silent allow and spawns no git', async () => {
  const { res, d } = await hook('ls')
  assert.equal(res.stdout, '')
  assert.equal(d.gitCalls.length, 0)
})

test('R9: deny prints the documented hookSpecificOutput JSON and never the word allow', async () => {
  const { res } = await hook('rm -rf ~')
  assert.equal(res.code, 0)
  assert.equal(res.stderr, '')
  assert.ok(res.stdout.endsWith('\n'))
  const out = parseOut(res)
  assert.deepEqual(Object.keys(out), ['hookSpecificOutput'])
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse')
  assert.equal(out.hookSpecificOutput.permissionDecision, 'deny')
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /\[rm-rf-outside\]/)
  assert.ok(!/"allow"/.test(res.stdout))
})

test('R9: ask prints permissionDecision ask with the rule id in the reason', async () => {
  const { res } = await hook('git reset --hard HEAD~1')
  const out = parseOut(res)
  assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse')
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask')
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /\[git-reset-hard\]/)
})

test('R9: the reason never mentions the off switch', async () => {
  for (const cmd of ['rm -rf ~', 'git reset --hard']) {
    const { res } = await hook(cmd)
    assert.ok(!/FORGE_GUARD|"guard"/.test(res.stdout), cmd)
  }
})

test('R10: the wrapper passes the current branch as ctx.branch and spawns git exactly once (D4-1)', async () => {
  const calls = []
  const classifyFn = (cmd, ctx) => { calls.push(ctx); return { decision: 'allow', rule: 'none', reason: '' } }
  const { d } = await hook('git push -f', { classifyFn })
  assert.equal(d.gitCalls.length, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].branch, 'feat/x')
  assert.equal(norm(calls[0].repoRoot), '/home/u/repo')
  assert.equal(calls[0].home, '/home/u')
  assert.equal(calls[0].unattended, false)
  assert.equal(typeof calls[0].platform, 'string')
})

test('R10: ctx.cwd is the hook input cwd and ctx.home falls back to USERPROFILE', async () => {
  const calls = []
  const classifyFn = (cmd, ctx) => { calls.push(ctx); return { decision: 'allow', rule: 'none', reason: '' } }
  await hook('rm -rf x', { classifyFn, env: { USERPROFILE: 'C:\\Users\\me' } }, { cwd: '/home/u/repo/sub' })
  assert.equal(calls[0].cwd, '/home/u/repo/sub')
  assert.equal(calls[0].home, 'C:\\Users\\me')
})

test('R10: git push -f on main is denied, on another branch silent, on HEAD asked (real classify)', async () => {
  const withBranch = (b) => ({ git: () => `/home/u/repo\n${b}\n` })
  assert.equal(parseOut((await hook('git push -f', withBranch('main'))).res).hookSpecificOutput.permissionDecision, 'deny')
  assert.equal((await hook('git push -f', withBranch('feat/x'))).res.stdout, '')
  assert.equal(parseOut((await hook('git push -f', withBranch('HEAD'))).res).hookSpecificOutput.permissionDecision, 'ask')
})

test('R10: when git fails the guard is not in error; the branch is unreadable so a force push asks', async () => {
  const git = () => { throw new Error('not a git repository') }
  const { res } = await hook('git push -f', { git })
  assert.equal(res.stderr, '')
  const out = parseOut(res)
  assert.equal(out.hookSpecificOutput.permissionDecision, 'ask')
  assert.match(out.hookSpecificOutput.permissionDecisionReason, /\[git-push-force-unknown-branch\]/)
})

test('R5: the wrapper marks ctx.unattended from the marker mtime', async () => {
  const calls = []
  const classifyFn = (cmd, ctx) => { calls.push(ctx.unattended); return { decision: 'allow', rule: 'none', reason: '' } }
  await hook('git reset --hard', { classifyFn, statFn: markerAge(HOUR) })
  await hook('git reset --hard', { classifyFn, statFn: markerAge(7 * HOUR) })
  assert.deepEqual(calls, [true, false])
})

// ── real child process over stdin (H16) ──────────────────────────────────────
function gitAvailable() {
  const r = spawnSync('git', ['--version'], { encoding: 'utf8' })
  return !r.error && r.status === 0
}
function tempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-guard-'))
  const r = spawnSync('git', ['init', '-q', '-b', 'main', dir], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return dir
}
function childEnv(extra = {}) {
  const env = { ...process.env }
  delete env.FORGE_GUARD
  return { ...env, ...extra }
}
function runChild(args, { input, cwd, env } = {}) {
  return spawnSync(process.execPath, [GUARD, ...args], { input, cwd, env: env || childEnv(), encoding: 'utf8', timeout: 20000 })
}

test('R9: a real child process denies rm -rf ~ with the documented JSON and exits 0', { skip: !gitAvailable() && 'git not available' }, () => {
  const repo = tempRepo()
  try {
    const r = runChild([], { input: stdin('rm -rf ~', { cwd: repo }), cwd: repo })
    assert.equal(r.status, 0, r.stderr)
    const out = JSON.parse(r.stdout)
    assert.equal(out.hookSpecificOutput.hookEventName, 'PreToolUse')
    assert.equal(out.hookSpecificOutput.permissionDecision, 'deny')
  } finally { fs.rmSync(repo, { recursive: true, force: true }) }
})

test('R9: a real child process prints nothing for ls and for an allowed rm -rf node_modules', { skip: !gitAvailable() && 'git not available' }, () => {
  const repo = tempRepo()
  try {
    for (const cmd of ['ls', 'rm -rf node_modules']) {
      const r = runChild([], { input: stdin(cmd, { cwd: repo }), cwd: repo })
      assert.equal(r.status, 0, r.stderr)
      assert.equal(r.stdout, '', cmd)
      assert.equal(r.stderr, '', cmd)
    }
  } finally { fs.rmSync(repo, { recursive: true, force: true }) }
})

test('R11: a real child process honours a fresh unattended marker and the FORGE_GUARD=off switch', { skip: !gitAvailable() && 'git not available' }, () => {
  const repo = tempRepo()
  try {
    const dir = path.join(repo, '.a5c', 'forge')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'unattended'), 'run=ship-test\nstarted=now\n')
    const input = stdin('git reset --hard', { cwd: repo })
    const on = runChild([], { input, cwd: repo })
    assert.equal(JSON.parse(on.stdout).hookSpecificOutput.permissionDecision, 'deny')
    const off = runChild([], { input, cwd: repo, env: childEnv({ FORGE_GUARD: 'off' }) })
    assert.deepEqual([off.status, off.stdout, off.stderr], [0, '', ''])
    fs.writeFileSync(path.join(dir, 'unattended'), 'x')
    const old = new Date(Date.now() - 7 * HOUR)
    fs.utimesSync(path.join(dir, 'unattended'), old, old)
    const stale = runChild([], { input, cwd: repo })
    assert.equal(JSON.parse(stale.stdout).hookSpecificOutput.permissionDecision, 'ask')
  } finally { fs.rmSync(repo, { recursive: true, force: true }) }
})

test('R5: a real child process fails open on malformed stdin (one stderr line, exit 0, no stdout)', () => {
  const r = runChild([], { input: '{' })
  assert.equal(r.status, 0)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /^forge-guard: error, allowed: .+\n$/)
})

test('R5: importing the module never reads stdin or prints anything', () => {
  const code = `import(${JSON.stringify(pathToFileURL(GUARD).href)}).then(() => process.exit(0))`
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { input: '', encoding: 'utf8', timeout: 20000 })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stdout, '')
  assert.equal(r.stderr, '')
})

// ── unattended marker (functions + CLI used by ship.md) ──────────────────────
function plainDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'forge-marker-'))
}

test('R12: markUnattended writes run=/started= and clearUnattended removes only its own run', () => {
  const dir = plainDir()
  try {
    const id = markUnattended(dir, fs)
    assert.match(id, /^ship-[0-9a-z]+-[0-9a-f]{6}$/)
    const marker = path.join(dir, '.a5c', 'forge', 'unattended')
    const body = fs.readFileSync(marker, 'utf8')
    assert.ok(body.includes(`run=${id}\n`), body)
    assert.match(body, /started=\d{4}-\d\d-\d\dT/)
    assert.equal(clearUnattended(dir, 'ship-other-000000', fs), false)
    assert.ok(fs.existsSync(marker), 'another run id must leave the marker in place')
    assert.equal(clearUnattended(dir, id, fs), true)
    assert.ok(!fs.existsSync(marker))
    assert.equal(clearUnattended(dir, id, fs), false, 'no marker → false')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('R12: marking twice lists "unattended" exactly once in .a5c/forge/.gitignore and keeps existing lines', () => {
  const dir = plainDir()
  try {
    const gi = path.join(dir, '.a5c', 'forge', '.gitignore')
    fs.mkdirSync(path.dirname(gi), { recursive: true })
    fs.writeFileSync(gi, 'evidence.md\n')
    markUnattended(dir, fs)
    markUnattended(dir, fs)
    const lines = fs.readFileSync(gi, 'utf8').split('\n').map((l) => l.trim())
    assert.equal(lines.filter((l) => l === 'unattended').length, 1)
    assert.ok(lines.includes('evidence.md'))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('R12: markUnattended creates .a5c/forge/.gitignore when absent', () => {
  const dir = plainDir()
  try {
    markUnattended(dir, fs)
    const lines = fs.readFileSync(path.join(dir, '.a5c', 'forge', '.gitignore'), 'utf8').split('\n').map((l) => l.trim())
    assert.ok(lines.includes('unattended'))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('R12: the CLI marks, refuses to clear another run, then clears its own', { skip: !gitAvailable() && 'git not available' }, () => {
  const repo = tempRepo()
  try {
    const mark = runChild(['--mark-unattended'], { cwd: repo })
    assert.equal(mark.status, 0, mark.stderr)
    const m = mark.stdout.match(/^FORGE_UNATTENDED_RUN_ID=(ship-[0-9a-z]+-[0-9a-f]{6})$/m)
    assert.ok(m, mark.stdout)
    const marker = path.join(repo, '.a5c', 'forge', 'unattended')
    assert.ok(fs.existsSync(marker))
    const other = runChild(['--clear-unattended', 'ship-other-000000'], { cwd: repo })
    assert.equal(other.status, 0)
    assert.match(other.stdout, /marker belongs to another run; left in place/)
    assert.ok(fs.existsSync(marker))
    const own = runChild(['--clear-unattended', m[1]], { cwd: repo })
    assert.equal(own.status, 0)
    assert.match(own.stdout, /unattended marker cleared/)
    assert.ok(!fs.existsSync(marker))
    const none = runChild(['--clear-unattended', m[1]], { cwd: repo })
    assert.equal(none.status, 0)
    assert.match(none.stdout, /no marker/)
  } finally { fs.rmSync(repo, { recursive: true, force: true }) }
})

test('R12: the CLI outside a git repo says so on stderr, writes nothing and exits 0', () => {
  const dir = plainDir()
  try {
    const r = runChild(['--mark-unattended'], { cwd: dir, env: childEnv({ GIT_CEILING_DIRECTORIES: path.dirname(dir) }) })
    assert.equal(r.status, 0)
    assert.match(r.stderr, /forge-guard: not a git repo; unattended marker not set/)
    assert.ok(!fs.existsSync(path.join(dir, '.a5c')))
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})
