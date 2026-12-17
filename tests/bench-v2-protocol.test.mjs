// Protocol v2 (owner decision 2026-12-17) — the protocol, the task draw, the frozen edge-case tests
// and the grader's network.
//
// The edge-case tests (bench/edge/<task>/…) are authored before any run and frozen by hash:
// bench/edge/MANIFEST.json lists every file with its SHA-256, and the protocol states the hash of
// that list. Changing, adding or removing an edge test after the freeze breaks these tests.
//
// @mutation-verified (2026-12-17, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - edge.mjs verifyEdgeFiles without the hash comparison: 1 failed, "changing, adding or dropping one edge test is detected".
// - edge.mjs edgeHash without the file hashes: 1 failed, "the files match the manifest, and the protocol states the manifest hash".
// - bench/edge/ufo-287/test/bench-edge-1.test.ts edited after the freeze: 1 failed, same test.
// - egress-proxy.mjs DEFAULT_ALLOW with api.openai.com:443 added: 1 failed, "the OpenAI API is reachable only from the grader container ...".
// - grader.mjs GRADER_MODEL changed to gpt-6.2-sol: 1 failed, "the primary metric is proven defects ..., graded blind by a pinned OpenAI model".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { protocolHashOf } from '../bench/lib/protocol.mjs'
import { loadTasks } from '../bench/lib/task.mjs'
import { selectTasks } from '../bench/lib/select.mjs'
import { loadEdgeManifest, edgeHash, verifyEdgeFiles } from '../bench/lib/edge.mjs'
import { GRADER_MODEL, GRADER_EFFORT } from '../bench/lib/grader.mjs'
import { DEFAULT_ALLOW, GRADER_ALLOW } from '../bench/container/egress-proxy.mjs'
import { EGRESS_PROBES, GRADER_EGRESS_PROBES } from '../bench/lib/container.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const BENCH = path.join(ROOT, 'bench')
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n')
const PROTOCOL = read('bench/PROTOCOL.md')
const V1_HASH = '509ece8359cfb0eba1168192bfe51dca96265d6a6df67dc3d03ba4725c6956af'
const PRICES = JSON.parse(read('bench/prices.json'))

test('v2 protocol: v1 is kept unchanged under its own name with hash 509ece83…, and v2 replaces it', () => {
  assert.equal(protocolHashOf(read('bench/PROTOCOL-v1-superseded.md')), V1_HASH)
  assert.notEqual(protocolHashOf(PROTOCOL), V1_HASH)
  assert.match(PROTOCOL.split('\n')[0], /protocol v2/i)
  assert.match(read('bench/SUPERSEDED.md'), /PROTOCOL-AMENDMENT-2026-12-17\.md/)
  assert.equal(protocolHashOf(read('bench/PROTOCOL-AMENDMENT-2026-12-17.md')), '922d68c1eff7bf5756406673710cdefd1bbc2444926d375147a183421dd224a7', 'the amendment is unchanged')
})

test('v2 protocol: the primary metric is proven defects remaining per task, graded blind by a pinned OpenAI model', () => {
  assert.match(PROTOCOL, /Primary metric: proven defects remaining per task/i)
  assert.ok(PROTOCOL.includes(`\`${GRADER_MODEL}\``), `the grader model ${GRADER_MODEL} is pinned in the protocol`)
  assert.ok(PROTOCOL.includes(`reasoning effort \`${GRADER_EFFORT}\``))
  assert.ok(PRICES.models[GRADER_MODEL], 'the grader model has a pinned price')
  assert.match(PRICES.models[GRADER_MODEL].source, /developers\.openai\.com/)
  for (const s of ['hidden PR tests', 'Frozen edge-case tests', 'Security findings introduced', 'Regressions', 'Mutation score', 'Unrelated files changed', 'Cost and time', 'unfinished', 'never pooled']) assert.ok(PROTOCOL.includes(s), s)
  assert.doesNotMatch(PROTOCOL, /per-run cap of \$|--run-cap-usd \d/, 'no per-run cap in v2')
})

test('v2 protocol: the task draw is the stated seeded rule, and the calibration tasks are the first of each size', () => {
  const m = /seed \*\*(\d+)\*\*/.exec(PROTOCOL)
  assert.ok(m, 'the draw seed is stated')
  const seed = Number(m[1])
  const sel = selectTasks({ tasks: loadTasks(path.join(BENCH, 'tasks')), perSize: { S: 5, M: 5 }, seed })
  for (const id of sel.ids) assert.ok(PROTOCOL.includes(`| ${id} |`), `drawn task ${id} is listed`)
  const cal = /Calibration tasks: \*\*([a-z0-9-]+)\*\* \(S\) and \*\*([a-z0-9-]+)\*\* \(M\)/.exec(PROTOCOL)
  assert.ok(cal, 'the calibration tasks are stated')
  assert.deepEqual([cal[1], cal[2]], [sel.bySize.S[0], sel.bySize.M[0]])
})

test('v2 edge tests: every drawn task has 3 to 5 frozen edge tests, each passing on the reference', () => {
  const man = loadEdgeManifest(BENCH)
  const seed = Number(/seed \*\*(\d+)\*\*/.exec(PROTOCOL)[1])
  const sel = selectTasks({ tasks: loadTasks(path.join(BENCH, 'tasks')), perSize: { S: 5, M: 5 }, seed })
  for (const id of sel.ids) {
    const list = man.tasks[id]
    assert.ok(Array.isArray(list) && list.length >= 3 && list.length <= 5, `${id}: ${list && list.length}`)
    for (const e of list) {
      assert.equal(e.passesAtReference, true, `${id} ${e.path}`)
      assert.equal(typeof e.failsAtBase, 'boolean', `${id} ${e.path}: failsAtBase recorded`)
      assert.match(e.sha256, /^[0-9a-f]{64}$/)
    }
  }
})

test('v2 edge tests: the files match the manifest, and the protocol states the manifest hash', () => {
  const man = loadEdgeManifest(BENCH)
  assert.deepEqual(verifyEdgeFiles(BENCH, man), [])
  const h = edgeHash(man)
  assert.ok(PROTOCOL.includes(h), `the protocol states the edge-test hash ${h}`)
  assert.equal(man.hash, h)
})

test('v2 edge tests: changing, adding or dropping one edge test is detected', () => {
  const man = loadEdgeManifest(BENCH)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-v2-edge-'))
  fs.cpSync(path.join(BENCH, 'edge'), path.join(tmp, 'edge'), { recursive: true })
  const [id] = Object.keys(man.tasks)
  const first = path.join(tmp, 'edge', id, man.tasks[id][0].path)
  fs.appendFileSync(first, '\n// changed after the freeze\n')
  assert.match(verifyEdgeFiles(tmp, man).join(), /hash/)
  fs.writeFileSync(path.join(tmp, 'edge', id, 'extra.test.ts'), 'x')
  assert.match(verifyEdgeFiles(tmp, man).join(), /not in the manifest/)
  const dropped = { ...man, tasks: { ...man.tasks, [id]: man.tasks[id].slice(1) } }
  assert.notEqual(edgeHash(dropped), edgeHash(man))
  fs.rmSync(tmp, { recursive: true, force: true })
})

test('v2 network: the OpenAI API is reachable only from the grader container, never from an arm', () => {
  assert.ok(!DEFAULT_ALLOW.some((a) => /openai/i.test(a)), 'the arms\' allowlist has no OpenAI host')
  assert.deepEqual([...GRADER_ALLOW], ['api.openai.com:443'])
  assert.ok(EGRESS_PROBES.some((p) => /api\.openai\.com/.test(p.url) && p.viaProxy && p.expect === 'deny'), 'the arm egress check proves OpenAI is blocked')
  assert.ok(GRADER_EGRESS_PROBES.some((p) => /api\.openai\.com/.test(p.url) && p.expect === 'allow'))
  for (const host of ['api.anthropic.com', 'registry.npmjs.org', 'example.com']) assert.ok(GRADER_EGRESS_PROBES.some((p) => p.url.includes(host) && p.expect === 'deny'), `grader denies ${host}`)
})
