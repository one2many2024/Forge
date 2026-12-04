// D6 follow-up: the A() fallback in workflows/forge-auto.js logs the real cause of a failed
// forge:<name> call and re-checks the agent/budget ceilings before its one retry.
// Drives the whole engine under mocked Workflow globals, like tests/ui-reviewer.test.mjs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SRC = readFileSync(join(ROOT, 'workflows/forge-auto.js'), 'utf8').replace(/\r\n/g, '\n')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor
const FLAGS = { TOUCHES_DB: false, TOUCHES_API: false, TOUCHES_AUTH: false, TOUCHES_PERF: false, TOUCHES_UI: false, HAS_RTL: false, HAS_I18N: false }

async function runEngine({ throwFor, message, spent = () => 0 }) {
  const calls = []
  const logs = []
  const agent = async (prompt, opts = {}) => {
    calls.push({ label: opts.label, agentType: opts.agentType })
    if (opts.agentType === throwFor) throw new Error(message)
    const l = opts.label || ''
    if (l === 'plan-challenge:codex') return { codexStatus: 'unavailable', codexBackend: 'none', codexReason: '', objections: [] }
    if (l === 'scope') return { files: ['a.ts'], flags: { ...FLAGS }, trivial: false, branch: 'b' }
    if (l.startsWith('review:')) return { findings: [] }
    if (l.startsWith('verify:')) return { real: true, reason: '' }
    if (l.startsWith('gate:')) return { green: true, summary: 'PASS', branch: 'b' }
    if (l === 'ship') return 'https://github.com/o/r/pull/1'
    return 'ok'
  }
  const fn = new AsyncFunction('args', 'budget', 'agent', 'parallel', 'phase', 'log', SRC.replace(/^export /gm, ''))
  const parallel = async (fns) => Promise.all(fns.map((f) => f()))
  const result = await fn({ task: 't', codex: 'off' }, { total: 0, spent: () => spent(calls) }, agent, parallel, () => {}, (m) => logs.push(m))
  return { result, calls, logs }
}

test('R14: an unknown agent type keeps the D6 wording and adds the reason', async () => {
  const { logs } = await runEngine({ throwFor: 'forge:code-reviewer', message: 'unknown agent type: forge:code-reviewer' })
  const line = logs.find((l) => l.includes('agent type forge:code-reviewer unavailable — falling back to the default subagent'))
  assert.ok(line, 'D6 wording logged')
  assert.ok(line.includes('unknown agent type: forge:code-reviewer'), 'the reason is in the log line')
})

test('R14: a non-type failure logs its real message, not "unavailable", and still retries once', async () => {
  const { logs, calls } = await runEngine({ throwFor: 'forge:security-reviewer', message: 'request timed out after 600s' })
  const line = logs.find((l) => l.includes('forge:security-reviewer call failed'))
  assert.ok(line, `failure logged: ${logs.join(' | ')}`)
  assert.ok(line.includes('request timed out after 600s'), 'the real cause is logged')
  assert.match(line, /retrying once with the default subagent/)
  assert.ok(!logs.some((l) => /forge:security-reviewer unavailable/.test(l)), 'not mislabelled as unavailable')
  const mine = calls.filter((c) => c.label === 'review:security-reviewer')
  assert.equal(mine.length, 2, 'one attempt plus one retry')
  assert.equal(mine[1].agentType, undefined)
})

test('R14: a retry that would cross the budget ceiling does not spawn, and the ceiling is logged', async () => {
  // The budget is fine until the forge:code-reviewer call has thrown, then it is exhausted.
  let thrown = false
  const { logs, calls } = await runEngine({
    throwFor: 'forge:code-reviewer',
    message: 'socket hang up',
    spent: (cs) => {
      if (cs.some((c) => c.agentType === 'forge:code-reviewer')) thrown = true
      return thrown ? 10_000_000 : 0
    },
  })
  const mine = calls.filter((c) => c.label === 'review:code-reviewer')
  assert.equal(mine.length, 1, 'the retry was not spawned past the ceiling')
  assert.ok(logs.some((l) => /forge:code-reviewer call failed \(socket hang up\)/.test(l)), 'the failure is still logged')
  assert.ok(logs.some((l) => /^ceiling hit — /.test(l)), 'the ceiling is logged')
})
