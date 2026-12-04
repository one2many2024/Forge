// Item 2, the files around the guard: hooks/hooks.json (H1), the unattended marker owned by
// commands/ship.md (D3), forge-auto.js having no marker step, the git-ignore entry (G4) and the
// README's guard section. Text contracts only; zero dependencies.
//
// Test names start with "R4: ", "R8: " or "R12: " so evidence.json can select them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RULES } from '../scripts/forge-guard.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (p) => readFileSync(join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')

function section(md, headingTest) {
  const lines = md.split('\n')
  const start = lines.findIndex((l) => /^## /.test(l) && headingTest(l))
  if (start < 0) return null
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) if (/^## /.test(lines[i])) { end = i; break }
  return lines.slice(start, end).join('\n')
}

// ── hooks/hooks.json (H1) ────────────────────────────────────────────────────
test('R4: hooks/hooks.json registers a PreToolUse Bash command hook under the "hooks" key', () => {
  assert.ok(existsSync(join(ROOT, 'hooks', 'hooks.json')), 'hooks/hooks.json is missing')
  const j = JSON.parse(read('hooks/hooks.json'))
  assert.deepEqual(Object.keys(j), ['hooks'], 'the top-level key must be "hooks" (a bare PreToolUse fails to load)')
  assert.ok(Array.isArray(j.hooks.PreToolUse) && j.hooks.PreToolUse.length >= 1)
  const entry = j.hooks.PreToolUse[0]
  assert.equal(entry.matcher, 'Bash')
  assert.ok(Array.isArray(entry.hooks) && entry.hooks.length === 1)
  const h = entry.hooks[0]
  assert.equal(h.type, 'command')
  assert.equal(typeof h.timeout, 'number')
  assert.ok(h.timeout > 0 && h.timeout <= 30, `timeout ${h.timeout}`)
})

test('R4: the hook command uses the literal ${CLAUDE_PLUGIN_ROOT}, never an expanded path', () => {
  const cmd = JSON.parse(read('hooks/hooks.json')).hooks.PreToolUse[0].hooks[0].command
  assert.ok(cmd.includes('${CLAUDE_PLUGIN_ROOT}/scripts/forge-guard.mjs'), cmd)
  assert.match(cmd, /^node /)
  assert.ok(!/plugins[\\/]cache/.test(cmd), cmd)
  assert.ok(!/[A-Za-z]:[\\/]/.test(cmd), cmd)
  assert.ok(!/\/(home|Users)\//.test(cmd), cmd)
})

// ── ship.md owns the marker (D3) ─────────────────────────────────────────────
test('R12: ship.md writes the marker before the Workflow call and clears it after, on every outcome', () => {
  const md = read('commands/ship.md')
  const mark = md.indexOf('--mark-unattended')
  const call = md.indexOf('Invoke the `Workflow` tool')
  const clear = md.indexOf('--clear-unattended')
  assert.ok(mark >= 0, 'ship.md has no --mark-unattended step')
  assert.ok(call >= 0, 'ship.md lost its Workflow invocation')
  assert.ok(clear >= 0, 'ship.md has no --clear-unattended step')
  assert.ok(mark < call, 'the marker must be written BEFORE the Workflow call')
  assert.ok(call < clear, 'the marker must be cleared AFTER the Workflow call')
  assert.ok(md.includes('forge-guard.mjs'), 'ship.md must call scripts/forge-guard.mjs')
  assert.ok(md.includes('.a5c/forge/unattended'))
  assert.ok(md.includes('FORGE_UNATTENDED_RUN_ID'), 'the run id printed by --mark-unattended must be carried to the clear step')
  assert.match(md, /every outcome/i)
})

test('R12: ship.md clears the marker for success, error, abort and TaskStop, and before reporting', () => {
  const md = read('commands/ship.md')
  const clear = md.indexOf('--clear-unattended')
  const report = md.indexOf('**After it returns**')
  assert.ok(report >= 0)
  assert.ok(clear < md.indexOf('PR link', report) || clear < report + 400, 'clearing must come first in the "After it returns" step')
  const around = md.slice(Math.max(0, clear - 600), clear + 200)
  for (const word of [/success/i, /error/i, /abort/i, /TaskStop/]) assert.match(around, word)
})

test('R12: ship.md says the guard turns ask into deny while the marker is fresh and that forge-auto.js never touches it', () => {
  const md = read('commands/ship.md')
  assert.match(md, /ask/i)
  assert.match(md, /6 hours/)
  assert.match(md, /forge-auto\.js[^.\n]*never touch/i)
})

test('R12: forge-auto.js has no marker step', () => {
  const js = read('workflows/forge-auto.js')
  assert.ok(!/unattended/i.test(js), 'forge-auto.js must not mention the unattended marker')
  assert.ok(!js.includes('forge-guard'), 'forge-auto.js must not call the guard')
  assert.ok(!js.includes('--mark-unattended') && !js.includes('--clear-unattended'))
})

test('R12: .a5c/forge/.gitignore lists unattended so the marker stays out of git', () => {
  const lines = read('.a5c/forge/.gitignore').split('\n').map((l) => l.trim())
  assert.ok(lines.includes('unattended'), lines.join(' | '))
})

// ── README (R4, R8) ──────────────────────────────────────────────────────────
test('R8: README has a Destructive-command guard section with scope, off switches, docs and every rule id', () => {
  const sec = section(read('README.md'), (l) => /destructive-command guard/i.test(l))
  assert.ok(sec, 'README has no "## Destructive-command guard" section')
  assert.match(sec, /\*\*The guard runs in every Claude Code session where Forge is installed, not just Forge runs\.\*\*/)
  assert.ok(sec.includes('FORGE_GUARD=off'))
  assert.ok(sec.includes('"guard": false'))
  assert.ok(sec.includes('https://code.claude.com/docs/en/hooks'))
  assert.ok(sec.includes('https://code.claude.com/docs/en/plugins-reference'))
  for (const r of RULES) assert.ok(sec.includes('`' + r.id + '`'), `README guard section lacks a row for ${r.id}`)
})

test('R8: README guard section states the limits, fail-open, allow-prints-nothing and the ship.md marker', () => {
  const sec = section(read('README.md'), (l) => /destructive-command guard/i.test(l))
  assert.ok(sec)
  assert.match(sec, /sandbox/i)
  assert.match(sec, /fail-open|fails open|fail open/i)
  assert.match(sec, /permission prompt/i)
  assert.match(sec, /ship\.md/)
  assert.ok(sec.includes('.a5c/forge/unattended'))
  assert.ok(!/forge-auto\.js (writes|creates)/i.test(sec))
})

test('R8: README Helper scripts lists forge-guard.mjs', () => {
  const sec = section(read('README.md'), (l) => /helper scripts/i.test(l))
  assert.ok(sec, 'no Helper scripts section')
  assert.ok(sec.includes('forge-guard.mjs'))
})
