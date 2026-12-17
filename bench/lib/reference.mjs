// The task's reference solution (PROTOCOL v2 §3): which files it touched, and a copy of the tree it
// produces. Uses git on the pinned clone or the fixture's solution patch only; nothing from a task
// repository is executed on the host.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { copyReal, copyFixture } from './workspace.mjs'

const git = (cwd, args) => execFileSync('git', args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 << 20 }).toString()

export function referenceFiles(task, { src, benchDir }) {
  if (task.kind === 'real') return git(src, ['diff', '--name-only', task.source.parentSha, task.source.mergeSha]).split('\n').map((s) => s.trim()).filter(Boolean)
  const patch = fs.readFileSync(path.join(benchDir, 'fixtures', task.source.solution), 'utf8')
  return [...patch.matchAll(/^diff --git a\/(.+?) b\/(.+)$/gm)].map((m) => m[2])
}

// A copy of the reference tree at dest: the merge commit (real) or the fixture plus its solution patch.
export function copyReference(task, { src, benchDir, dest }) {
  if (task.kind === 'real') return copyReal({ src, sha: task.source.mergeSha, dest })
  copyFixture({ src: path.join(benchDir, 'fixtures', task.source.fixture), dest })
  git(dest, ['apply', '--whitespace=nowarn', path.join(benchDir, 'fixtures', task.source.solution)])
  return dest
}

// A copy of an arm's result at dest: the pre-task base plus the arm's final diff (git apply only).
export function copyResult(task, { src, benchDir, dest, diffFile }) {
  if (task.kind === 'real') copyReal({ src, sha: task.source.parentSha, dest })
  else copyFixture({ src: path.join(benchDir, 'fixtures', task.source.fixture), dest })
  if (fs.statSync(diffFile).size > 0) git(dest, ['apply', '--binary', '--whitespace=nowarn', diffFile])
  return dest
}
