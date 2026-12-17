// Where the benchmark's API keys come from (PROTOCOL v2 §7). Pure.
//
// Only from variables set explicitly for the benchmark: FORGE_BENCH_ANTHROPIC_API_KEY for the arms,
// FORGE_BENCH_OPENAI_API_KEY for the grader. Never from a local secrets file or a helper that loads one,
// never from a plain ANTHROPIC_API_KEY / OPENAI_API_KEY in the host environment (tested in
// tests/bench-v2-keys.test.mjs). Inside a container the arms' key is exposed as ANTHROPIC_API_KEY,
// the name Claude Code expects; the grader's keeps its benchmark name. Both go in by name only: the
// value travels in the docker client's environment, never on a command line.
export const ARM_KEY_VAR = 'FORGE_BENCH_ANTHROPIC_API_KEY'
export const GRADER_KEY_VAR = 'FORGE_BENCH_OPENAI_API_KEY'
export const ARM_KEY_IN_CONTAINER = 'ANTHROPIC_API_KEY'
export const GRADER_KEY_IN_CONTAINER = 'FORGE_BENCH_OPENAI_API_KEY'

const ROLES = { arm: [ARM_KEY_VAR, ARM_KEY_IN_CONTAINER], grader: [GRADER_KEY_VAR, GRADER_KEY_IN_CONTAINER] }
const present = (v) => typeof v === 'string' && v.trim() !== ''

// missingKeys(env, { arms, grader }) -> the benchmark variable names that are absent or blank.
export function missingKeys(env, { arms = true, grader = true } = {}) {
  const out = []
  if (arms && !present(env[ARM_KEY_VAR])) out.push(ARM_KEY_VAR)
  if (grader && !present(env[GRADER_KEY_VAR])) out.push(GRADER_KEY_VAR)
  return out
}

// keyEnvFor('arm' | 'grader', env) -> { <in-container name>: value }. Throws when it is missing.
export function keyEnvFor(role, env) {
  const r = ROLES[role]
  if (!r) throw new Error(`unknown key role ${role}: the roles are arm, grader`)
  const [from, to] = r
  if (!present(env[from])) throw new Error(`${from} is not set; the benchmark reads its ${role} key from it and from nowhere else`)
  return { [to]: env[from] }
}
