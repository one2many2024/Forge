#!/usr/bin/env node
// validate-edge.mjs — checks the frozen edge-case tests (PROTOCOL v2 §4.3) inside the benchmark image,
// before any run. No model is called and no key is used.
//
//   node bench/validate-edge.mjs --tasks <id,id> --babysitter-plugin <dir> --report <file.jsonl>
//        [--write-manifest] [--work C:/tmp/forge-bench] [--sources C:/tmp/gap-sources]
//
// Per task, in a container on the arms' network (installs only), then disconnected from every network:
//   at the pre-task base: each edge test is written in, run alone with the task's test command, removed
//   -> failsAtBase; at the reference solution, the same -> passesAtReference (it must be true).
// --write-manifest writes bench/edge/MANIFEST.json (paths, LF-normalised SHA-256, the two results, the
// test's own one-line description) and its hash; it refuses when any edge test fails on the reference.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { loadTasks } from './lib/task.mjs'
import { copyReal, copyFixture, fileCmd, assertOutsideRepos } from './lib/workspace.mjs'
import { copyReference } from './lib/reference.mjs'
import { edgeHash, fileSha } from './lib/edge.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FORGE_ROOT = path.resolve(HERE, '..')
const argv = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const die = (m) => { console.error(`[edge] ${m}`); process.exit(2) }
const ids = String(arg('--tasks', '')).split(',').filter(Boolean)
if (!ids.length) die('--tasks <id,id> is required')
const report = arg('--report', null)
if (!report) die('--report <file.jsonl> is required')
const workRoot = path.resolve(arg('--work', 'C:/tmp/forge-bench'))
assertOutsideRepos(workRoot, [FORGE_ROOT, 'C:/Dev'])
const sources = path.resolve(arg('--sources', 'C:/tmp/gap-sources'))
const tasks = new Map(loadTasks(path.join(HERE, 'tasks')).map((t) => [t.id, t]))

function edgeFiles(id) {
  const root = path.join(HERE, 'edge', id)
  const out = []
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(path.relative(root, p).replace(/\\/g, '/')) } }
  if (fs.existsSync(root)) walk(root)
  return out.sort().map((rel) => {
    const text = fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')
    const m = /^\/\/\s*bench edge case:\s*(.+)$/m.exec(text)
    return { path: rel, buf: Buffer.from(text), sha256: fileSha(text), case: m ? m[1].trim() : '' }
  })
}

const { buildImage, setupNetwork, teardownNetwork, egressCheck, startRun, isolate } = await import('./lib/container-infra.mjs')
const hostClaude = execFileSync('claude', ['--version'], { encoding: 'utf8' }).trim().split(/\s/)[0]
const img = buildImage({ forgeRoot: FORGE_ROOT, babysitterDir: path.resolve(arg('--babysitter-plugin', '.')), ctxRoot: workRoot, claudeCodeVersion: hostClaude, babysitterSdkVersion: arg('--babysitter-sdk', '6.0.3') })
setupNetwork(img.image)
const results = {}
try {
  const egress = egressCheck({ image: img.image, outDir: path.join(workRoot, 'egress-probe-out') })
  if (!egress.ok) die(`egress check FAILED: ${egress.failures.join('; ')}`)
  const opts = { timeoutMs: 10 * 60_000 }
  const runEach = (ex, task, edges) => edges.map((e) => { try { ex.write(e.path, e.buf); const r = ex.sh(fileCmd(task.testCmd, e.path), opts); return { ok: r.ok, code: r.code, tail: r.ok ? '' : r.tail.slice(-1200) } } finally { ex.rm(e.path) } })
  for (const id of ids) {
    const task = tasks.get(id) || die(`no task ${id}`)
    const edges = edgeFiles(id)
    if (edges.length < 3 || edges.length > 5) die(`${id}: ${edges.length} edge tests; 3 to 5 are required`)
    const src = task.kind === 'real' ? path.join(sources, task.source.repo.replace('/', '__')) : path.join(HERE, 'fixtures', task.source.fixture)
    const at = {}
    for (const side of ['base', 'reference']) {
      const dest = path.join(workRoot, 'validate-edge', `${id}-${side}`)
      if (side === 'base') { if (task.kind === 'real') copyReal({ src, sha: task.source.parentSha, dest }); else copyFixture({ src, dest }) }
      else copyReference(task, { src, benchDir: HERE, dest })
      const ex = startRun({ runId: `edge-${id}-${side}`, dir: dest, image: img.image, outDir: path.join(workRoot, 'validate-edge', `${id}-${side}-out`), diffName: 'edge.diff' })
      try {
        const i = ex.sh(task.install, { timeoutMs: 20 * 60_000 })
        if (!i.ok) die(`${id} ${side}: install failed: ${i.tail.slice(-400)}`)
        isolate(ex.name)
        at[side] = runEach(ex, task, edges)
      } finally { await ex.dispose() }
    }
    results[id] = edges.map((e, k) => ({ path: e.path, sha256: e.sha256, case: e.case, failsAtBase: !at.base[k].ok, passesAtReference: at.reference[k].ok, ...(at.reference[k].ok ? {} : { referenceTail: at.reference[k].tail }) }))
    const line = { task: id, date: new Date().toISOString().slice(0, 10), image: img.image, edges: results[id] }
    fs.appendFileSync(report, JSON.stringify(line) + '\n')
    for (const e of results[id]) console.log(`[edge] ${id} ${e.path}: reference ${e.passesAtReference ? 'PASS' : 'FAIL'}, base ${e.failsAtBase ? 'fails' : 'passes'}`)
  }
} finally { teardownNetwork() }

if (argv.includes('--write-manifest')) {
  const bad = Object.entries(results).flatMap(([id, list]) => list.filter((e) => !e.passesAtReference).map((e) => `${id}/${e.path}`))
  if (bad.length) die(`not writing the manifest: these edge tests fail on the reference: ${bad.join(', ')}`)
  const man = { note: 'Frozen edge-case tests (PROTOCOL v2 §4.3). Generated by bench/validate-edge.mjs; never hand-edited.', image: img.image, tasks: {} }
  for (const id of Object.keys(results).sort()) man.tasks[id] = results[id].map(({ referenceTail, ...e }) => e)
  man.hash = edgeHash(man)
  fs.writeFileSync(path.join(HERE, 'edge', 'MANIFEST.json'), JSON.stringify(man, null, 2) + '\n')
  console.log(`[edge] wrote bench/edge/MANIFEST.json, hash ${man.hash}`)
}
