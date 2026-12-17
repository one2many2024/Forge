// Task selection for a run smaller than the whole corpus (PROTOCOL-AMENDMENT-2026-12-17 §2). Pure.
//
// The rule is fixed before any run so the draw cannot be chosen after seeing results:
//   1. eligible = validated tasks (validation.ok === true), sorted by id;
//   2. for each size in `perSize` order, the eligible tasks of that size are shuffled with
//      Fisher-Yates driven by ONE Mulberry32 generator seeded with `seed` (shared across sizes,
//      sizes taken in the order given);
//   3. the first `perSize[size]` of each shuffled list are drawn; the rest of the list, in order,
//      is the replacement queue for that size (a drawn task that fails validation inside the
//      container is replaced by the next task in its own size's queue).
import { mulberry32 } from './stats.mjs'

export function drawOrder({ tasks, perSize, seed }) {
  const rng = mulberry32(seed)
  const eligible = tasks.filter((t) => t && t.validation && t.validation.ok === true).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const out = {}
  for (const size of Object.keys(perSize)) {
    const list = eligible.filter((t) => t.size === size).map((t) => t.id)
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [list[i], list[j]] = [list[j], list[i]] }
    out[size] = list
  }
  return out
}

// selectTasks({ tasks, perSize, seed, failed }) -> { ids, bySize, replaced }
// `failed` lists task ids that failed container validation; each is skipped and the next task in
// its size's queue takes its place. Throws when a size has too few tasks left.
export function selectTasks({ tasks, perSize, seed, failed = [] }) {
  const order = drawOrder({ tasks, perSize, seed })
  const bad = new Set(failed)
  const bySize = {}
  const replaced = []
  for (const [size, want] of Object.entries(perSize)) {
    const picked = []
    for (const id of order[size]) {
      if (picked.length === want) break
      if (bad.has(id)) { replaced.push(id); continue }
      picked.push(id)
    }
    if (picked.length < want) throw new Error(`size ${size}: only ${picked.length} eligible task(s) left, ${want} wanted`)
    bySize[size] = picked
  }
  return { ids: Object.values(bySize).flat(), bySize, replaced }
}
