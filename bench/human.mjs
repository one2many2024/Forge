#!/usr/bin/env node
// human.mjs — the owner's blinded check (PROTOCOL v2 §4.4). After the paired run.
//
//   node bench/human.mjs export --results <dir> [--n 5] [--seed 20261218]
//        Writes <dir>/human/pair-<k>.md (statement, the question, change A, change B; normalised diffs)
//        and <dir>/human-key.json (which arm is A and B; do not open it before the verdicts are in).
//   node bench/human.mjs record --results <dir> --pair pair-<k> --choice A|B|both|neither --why "<reason>"
//        Appends one verdict to <dir>/human-verdicts.jsonl. bench/analyze.mjs reports the verdicts in a
//        section of their own, never pooled with the grader's metric.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { exportPairs, recordVerdict } from './lib/human.mjs'
import { isScored } from './lib/completion.mjs'
import { loadTasks } from './lib/task.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const [cmd, ...argv] = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const die = (m) => { console.error(`[human] ${m}`); process.exit(2) }
const dir = path.resolve(arg('--results', ''))
const readJsonl = (f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : [])

if (cmd === 'export') {
  const tasks = new Map(loadTasks(path.join(HERE, 'tasks')).map((t) => [t.id, t]))
  const runs = readJsonl(path.join(dir, 'runs.jsonl')).filter(isScored)
  const pairs = [...new Set(runs.map((r) => r.task))].map((task) => {
    const f = runs.find((r) => r.task === task && r.arm === 'forge')
    const b = runs.find((r) => r.task === task && r.arm === 'baseline')
    return f && b ? { task, statement: tasks.get(task).statement, forgeDiff: fs.readFileSync(f.diffFile, 'utf8'), baselineDiff: fs.readFileSync(b.diffFile, 'utf8') } : null
  }).filter(Boolean)
  const n = Number(arg('--n', '5'))
  if (pairs.length < n) die(`only ${pairs.length} task(s) have a completed run in both arms; ${n} pairs wanted`)
  const ex = exportPairs({ pairs, n, seed: Number(arg('--seed', '20261218')) })
  const out = path.join(dir, 'human')
  fs.mkdirSync(out, { recursive: true })
  for (const it of ex.items) {
    fs.writeFileSync(path.join(out, `${it.pairId}.md`), `# ${it.pairId}\n\n## Task\n\n${it.statement}\n\n## ${it.question}\n\nRecord: \`node bench/human.mjs record --results ${path.relative(process.cwd(), dir)} --pair ${it.pairId} --choice A|B|both|neither --why "..."\`\n\n## Change A\n\n\`\`\`diff\n${it.A}\`\`\`\n\n## Change B\n\n\`\`\`diff\n${it.B}\`\`\`\n`)
  }
  fs.writeFileSync(path.join(dir, 'human-key.json'), JSON.stringify(ex.key, null, 2) + '\n')
  console.log(`[human] wrote ${ex.items.length} blinded pairs to ${out}; the key is ${path.join(dir, 'human-key.json')} (do not open it before recording the verdicts)`)
} else if (cmd === 'record') {
  const f = path.join(dir, 'human-verdicts.jsonl')
  let next
  try { next = recordVerdict(readJsonl(f), { pairId: arg('--pair', ''), choice: arg('--choice', ''), why: arg('--why', ''), recordedAt: new Date().toISOString() }) } catch (e) { die(e.message) }
  fs.appendFileSync(f, JSON.stringify(next.at(-1)) + '\n')
  console.log(`[human] recorded ${next.at(-1).pairId}: ${next.at(-1).choice}`)
} else die('usage: human.mjs export --results <dir> [--n 5] | record --results <dir> --pair pair-<k> --choice A|B|both|neither --why "<reason>"')
