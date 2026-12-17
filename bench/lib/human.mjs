// The human check (PROTOCOL v2 §4.4). Pure. Five blinded pairs for the owner, "which would you merge,
// and why"; the verdicts are a separate, labelled metric and are never pooled with the grader's.
import { normaliseDiff } from './blind.mjs'
import { mulberry32 } from './stats.mjs'

export const HUMAN_QUESTION = 'Which would you merge, and why?'
export const CHOICES = Object.freeze(['A', 'B', 'both', 'neither'])

function shuffle(xs, rng) {
  const a = [...xs]
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] }
  return a
}

// exportPairs({ pairs: [{ task, statement, forgeDiff, baselineDiff }], n, seed }) -> { items, key }
// Pairs are drawn and sides assigned with one seeded generator; sides are balanced (as near half A as
// possible) so neither arm sits on one side throughout. `key` maps pairId -> { A, B } arm; it is
// written to a separate file and is not shown with the items.
export function exportPairs({ pairs, n = 5, seed }) {
  const rng = mulberry32(seed)
  const chosen = shuffle(pairs, rng).slice(0, n)
  const sides = shuffle(chosen.map((_, i) => i % 2 === 0), rng)
  const items = []
  const key = {}
  chosen.forEach((p, i) => {
    const pairId = `pair-${i + 1}`
    const forgeFirst = sides[i]
    const f = normaliseDiff(p.forgeDiff)
    const b = normaliseDiff(p.baselineDiff)
    items.push({ pairId, task: p.task, statement: p.statement, question: HUMAN_QUESTION, A: forgeFirst ? f : b, B: forgeFirst ? b : f })
    key[pairId] = forgeFirst ? { A: 'forge', B: 'baseline' } : { A: 'baseline', B: 'forge' }
  })
  return { items, key }
}

// recordVerdict(verdicts, { pairId, choice, why }) -> a NEW list with the verdict appended.
export function recordVerdict(verdicts, { pairId, choice, why, recordedAt = null }) {
  if (typeof pairId !== 'string' || !pairId.trim()) throw new Error('pairId must name an exported pair')
  if (!CHOICES.includes(choice)) throw new Error(`choice must be one of ${CHOICES.join(', ')}`)
  if (typeof why !== 'string' || !why.trim()) throw new Error('why is required: the reason is part of the verdict')
  if (verdicts.some((v) => v.pairId === pairId)) throw new Error(`a verdict for ${pairId} is already recorded`)
  return [...verdicts, { pairId, choice, why: why.trim(), ...(recordedAt ? { recordedAt } : {}) }]
}

// humanSummary(verdicts, key) -> counts per arm, labelled as the owner's own metric.
export function humanSummary(verdicts, key) {
  const s = { label: `Owner's verdicts (human, ${verdicts.length} pairs; a separate metric, never pooled with the grader)`, pairs: verdicts.length, wouldMergeForge: 0, wouldMergeBaseline: 0, both: 0, neither: 0 }
  for (const v of verdicts) {
    if (v.choice === 'both') s.both++
    else if (v.choice === 'neither') s.neither++
    else {
      const arm = key[v.pairId] && key[v.pairId][v.choice]
      if (arm === 'forge') s.wouldMergeForge++
      else if (arm === 'baseline') s.wouldMergeBaseline++
      else throw new Error(`no key for ${v.pairId}`)
    }
  }
  return s
}
