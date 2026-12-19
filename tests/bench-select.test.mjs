// WS-II2 (0.10.0, owner decision 2026-12-17) — the pre-committed task selection for the preliminary
// run (bench/lib/select.mjs) and the protocol amendment that records it. Pure: no network, no runs.
//
// @mutation-verified (2026-12-17, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - select.mjs: the id sort replaced by .reverse(): 1 failed, "R-II2a: the drawn tasks in the amendment are exactly what the stated rule gives".
// - select.mjs: failed tasks not skipped: 1 failed, "R-II2a: a drawn task that fails container validation is replaced ...".
// - select.mjs: unvalidated tasks eligible: 1 failed, "R-II2a: only validated tasks are eligible, ...".
// Disclosed test change (2026-12-17, protocol v2): the protocol the amendment amends is now kept as
// bench/PROTOCOL-v1-superseded.md (an unchanged copy); the test reads that file. Same assertions.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadTasks } from '../bench/lib/task.mjs'
import { selectTasks, drawOrder } from '../bench/lib/select.mjs'
import { protocolHashOf } from '../bench/lib/protocol.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const BENCH = path.join(ROOT, 'bench')
const AMENDMENT_FILE = path.join(BENCH, 'PROTOCOL-AMENDMENT-2026-12-17.md')
const AMENDMENT = fs.readFileSync(AMENDMENT_FILE, 'utf8').replace(/\r\n/g, '\n')
const tasks = loadTasks(path.join(BENCH, 'tasks'))
const RULE = { perSize: { S: 5, M: 5 }, seed: 20261217 }

// The "Drawn" table of the amendment: | Size | Task | Type | Kind | Post-cutoff |
function amendmentDraw() {
  const at = AMENDMENT.indexOf('**Drawn')
  const rows = AMENDMENT.slice(at).split('\n').filter((l) => /^\s*\| [SML] \| /.test(l))
  return rows.map((l) => l.split('|').map((c) => c.trim()).filter(Boolean)).map(([size, id, type, kind, post]) => ({ size, id, type, kind, post }))
}

test('R-II2a: the amendment pins the original protocol hash, which is unchanged', () => {
  const proto = protocolHashOf(fs.readFileSync(path.join(BENCH, 'PROTOCOL-v1-superseded.md'), 'utf8'))
  assert.ok(AMENDMENT.includes(proto), 'the amendment names the protocol hash it amends')
  assert.equal(proto, '509ece8359cfb0eba1168192bfe51dca96265d6a6df67dc3d03ba4725c6956af', 'the v1 protocol it amends is unchanged')
})

test('R-II2a: the drawn tasks in the amendment are exactly what the stated rule gives (no hand-picking)', () => {
  const drawn = amendmentDraw()
  assert.equal(drawn.length, 10)
  const sel = selectTasks({ tasks, ...RULE })
  assert.deepEqual(drawn.map((d) => d.id), sel.ids)
  for (const d of drawn) {
    const t = tasks.find((x) => x.id === d.id)
    assert.ok(t, `${d.id} is in the corpus`)
    assert.equal(t.size, d.size, d.id); assert.equal(t.type, d.type, d.id); assert.equal(t.kind, d.kind, d.id)
    assert.equal(t.postCutoff ? 'yes' : 'no', d.post, d.id)
  }
  assert.match(AMENDMENT, /seeded \*\*20261217\*\*/)
})

test('R-II2a: the draw is 5 small and 5 medium, no large task, all validated, reproducible', () => {
  const a = selectTasks({ tasks, ...RULE })
  assert.deepEqual(selectTasks({ tasks, ...RULE }), a, 'same seed, same draw')
  assert.equal(a.bySize.S.length, 5)
  assert.equal(a.bySize.M.length, 5)
  for (const id of a.ids) {
    const t = tasks.find((x) => x.id === id)
    assert.ok(['S', 'M'].includes(t.size))
    assert.equal(t.validation.ok, true)
  }
  assert.notDeepEqual(selectTasks({ tasks, ...RULE, seed: 1 }).ids, a.ids, 'a different seed gives a different draw')
})

test('R-II2a: a drawn task that fails container validation is replaced by the next one of the same size', () => {
  const order = drawOrder({ tasks, ...RULE })
  const first = selectTasks({ tasks, ...RULE })
  const failed = first.bySize.M[2]
  const again = selectTasks({ tasks, ...RULE, failed: [failed] })
  assert.ok(!again.ids.includes(failed))
  assert.deepEqual(again.bySize.S, first.bySize.S, 'the other size is untouched')
  assert.deepEqual(again.bySize.M, [...first.bySize.M.filter((x) => x !== failed), order.M[5]])
  assert.deepEqual(again.replaced, [failed])
})

test('R-II2a: only validated tasks are eligible, and a size with too few tasks throws', () => {
  const mk = (id, size, ok = true) => ({ id, size, validation: { ok } })
  const few = [mk('a', 'S'), mk('b', 'S'), mk('c', 'S', false)]
  assert.throws(() => selectTasks({ tasks: few, perSize: { S: 3 }, seed: 1 }), /only 2 eligible/)
  assert.deepEqual(selectTasks({ tasks: few, perSize: { S: 2 }, seed: 1 }).ids.sort(), ['a', 'b'])
})

test('R-II2a: the amendment states the run plan the owner decided', () => {
  for (const re of [/\$60/, /--budget-usd 60/, /1 repeat/, /hono-5693/, /2026-06/, /forge-no-review[^\n]*\*\*dropped\*\*|ablation is \*\*dropped\*\*/,
    /Preliminary: n=10, 1 repeat/, /no clear difference yet/, /never says "Forge is better"/, /registry\.npmjs\.org/, /api\.anthropic\.com/,
    /internal Docker network/, /fresh, empty Claude Code config directory/]) assert.match(AMENDMENT, re)
})
