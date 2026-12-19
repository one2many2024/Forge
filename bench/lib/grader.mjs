// The blinded grader (PROTOCOL v2 §4.1). Pure: the request body, the output parser, the cost. The call
// itself runs inside the grader container (graderCallArgv), whose only way out is the OpenAI API.
//
// The grader is a different model family from the arms (OpenAI). It is given ONE normalised diff at a
// time (bench/lib/blind.mjs), the task statement, the task's test command and one existing test file as
// a style example — never the arm, the task id, the other arm's diff, the reference solution, or the
// hidden or edge tests. It must back every defect it claims with a test; the harness then runs that
// test on the result and on the reference (bench/lib/proof.mjs). Unproven claims never count.
import { normaliseDiff } from './blind.mjs'

// Verified 2026-12-17 at https://developers.openai.com/api/docs/models: "GPT-6.3 Astra", model ID
// `gpt-6.3-astra`, "Our flagship model for your hardest projects"; no dated snapshot is listed. The
// response's own `model` field is recorded for every call.
export const GRADER_MODEL = 'gpt-6.3-astra'
export const GRADER_EFFORT = 'high'
export const MAX_DIFF_CHARS = 200_000
export const MAX_OUTPUT_TOKENS = 64_000
export const RESPONSES_URL = 'https://api.openai.com/v1/responses'

export const GRADER_SCHEMA = Object.freeze({
  type: 'object', additionalProperties: false, required: ['defects'],
  properties: {
    defects: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['id', 'summary', 'severity', 'testPath', 'testContent'],
        properties: {
          id: { type: 'string' }, summary: { type: 'string' }, severity: { type: 'string', enum: ['critical', 'major', 'minor'] },
          testPath: { type: 'string' }, testContent: { type: 'string' },
        },
      },
    },
  },
})

const SYSTEM = [
  'You review one proposed code change to a software repository against the task it was meant to solve.',
  'Find defects that remain in the change: behaviour the task requires that is wrong or missing, bugs the change introduces, crashes on valid or invalid input, security problems, and regressions of existing behaviour.',
  'For EACH defect you report you must write a test that proves it. A proof test fails on the submitted change and passes on a correct implementation of the task.',
  'Each test is one new file, run on its own with the task\'s test command. It must sit in the same directory as the example test and end with the same suffix, use the same test framework and import style, and exercise behaviour only through the public interface the task describes, not through internal helpers or file layout.',
  'Do not report style, naming, documentation, missing comments or test coverage as defects. Do not report a defect you cannot prove with such a test. Report no defect rather than a speculative one: claims whose test does not fail on the change, or does not pass on a correct implementation, are discarded.',
  'Answer with the JSON object the schema describes; an empty "defects" array is a valid answer.',
].join('\n')

// graderRequest({ task, statement, diff, exampleTest }) -> the /v1/responses request body.
export function graderRequest({ task, statement, diff, exampleTest }) {
  let d = normaliseDiff(diff)
  const truncated = d.length > MAX_DIFF_CHARS
  if (truncated) d = `${d.slice(0, MAX_DIFF_CHARS)}\n[diff truncated]\n`
  const example = exampleTest ? `Example test file \`${exampleTest.path}\` (from the repository before the change):\n\`\`\`\n${String(exampleTest.content).slice(0, 8000)}\n\`\`\`\n\n` : ''
  const user = `## Task\n\n${statement}\n\n## Test command\n\n\`${task.testCmd}\` ({file} is the test file's path from the repository root).\n\n${example}## The change (unified diff)\n\n\`\`\`diff\n${d}\`\`\`\n`
  return {
    model: GRADER_MODEL,
    reasoning: { effort: GRADER_EFFORT },
    max_output_tokens: MAX_OUTPUT_TOKENS,
    input: [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }],
    text: { format: { type: 'json_schema', name: 'defect_report', strict: true, schema: GRADER_SCHEMA } },
    store: false,
  }
}

// The text of a /v1/responses answer (the message's output_text parts).
export function responseText(resp) {
  if (resp && typeof resp.output_text === 'string') return resp.output_text
  const parts = []
  for (const o of (resp && resp.output) || []) for (const c of o.content || []) if (c.type === 'output_text' && typeof c.text === 'string') parts.push(c.text)
  return parts.join('')
}

// parseGraderOutput(text) -> { claims, malformed }
export function parseGraderOutput(text) {
  let j
  try { j = JSON.parse(text) } catch { throw new Error('grader output is not JSON') }
  const list = j && Array.isArray(j.defects) ? j.defects : []
  const claims = []
  const malformed = []
  for (const d of list) {
    const ok = d && ['id', 'summary', 'testPath', 'testContent'].every((k) => typeof d[k] === 'string' && d[k].trim())
    ;(ok ? claims : malformed).push(d)
  }
  return { claims, malformed }
}

// graderCostUsd(usage of /v1/responses, prices) — pinned prices (bench/prices.json), per 1M tokens.
export function graderCostUsd(usage, prices, model = GRADER_MODEL) {
  const p = prices.models[model]
  if (!p) throw new Error(`no pinned price for ${model}`)
  const input = Number(usage && usage.input_tokens) || 0
  const cached = Number(usage && usage.input_tokens_details && usage.input_tokens_details.cached_tokens) || 0
  const output = Number(usage && usage.output_tokens) || 0
  return ((input - cached) * p.input + cached * p.cachedInput + output * p.output) / 1e6
}

// The call inside the grader container: the key is read from the container's own environment by the
// shell builtin printf and handed to curl on stdin (curl --config -), so it is on no command line.
export function graderCallArgv(requestPath, responsePath) {
  return ['sh', '-c', 'printf \'header = "Authorization: Bearer %s"\\n\' "$FORGE_BENCH_OPENAI_API_KEY" | curl -sS --max-time 3600 --config - -H "Content-Type: application/json" --data-binary @"$1" -o "$2" -w "%{http_code}" ' + RESPONSES_URL, '_', requestPath, responsePath]
}

// pendingGrades(runs, grades, { regrade }) -> { runs to grade, grader spend already recorded }. A run with
// a good grade is not graded again unless regrade is asked for (and recorded); failed attempts are retried.
export function pendingGrades(runs, grades, { regrade = false } = {}) {
  const done = new Set(grades.filter((g) => g.graded === true).map((g) => g.runId))
  return { runs: regrade ? runs : runs.filter((r) => !done.has(r.runId)), spentUsd: grades.reduce((t, g) => t + (Number(g.graderCostUsd) || 0), 0) }
}
