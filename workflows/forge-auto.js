export const meta = {
  name: 'forge-ship',
  description: 'Autonomous forge arc: reuse-audit → plan → freeze requirements → TDD → implement → scope → review battery → verify → resolve → gate → do-NOT-merge PR → gap-audit. No human breakpoints; merge and prod-migration apply stay human. Bounded by hard agent/budget ceilings and diff-scaled depth.',
  phases: [
    { title: 'Plan' },
    { title: 'Implement' },
    { title: 'Review' },
    { title: 'Verify' },
    { title: 'Resolve' },
    { title: 'Gate' },
    { title: 'Evidence' },
    { title: 'Ship' },
    { title: 'Gap-audit' },
  ],
}

// ---------------------------------------------------------------------------
// HARD CEILINGS — these actually fire mid-flight (checked before EVERY agent
// spawn), unlike the old MAX_BUDGET which was only checked between rounds and
// let a single review round / gate loop blow past it.
//
// NOTE ON WALL-CLOCK: the Workflow runtime forbids Date.now()/new Date(), so a
// wall-clock ceiling cannot be enforced from inside this script. It must be
// enforced by the operator/monitor (watch /workflows; TaskStop if it stalls).
// The agent-count + budget ceilings below are the in-script backstops.
// ---------------------------------------------------------------------------
const MAX_BUDGET = 750_000                                   // output-token self-cap
const MAX_AGENTS = budget.total ? Math.min(400, Math.floor(budget.total / 12_000)) : 60
const MAX_FINDER_ROUNDS = budget.total ? 3 : 1
const MAX_VERIFY_FINDINGS = 8                                // only verify top-N by severity
const HIGH_VOTES = budget.total ? 3 : 2                      // CRITICAL/HIGH skeptic votes
const MED_VOTES = 1                                          // MEDIUM gets 1; LOW is not verified
const MAX_GATE_REPAIRS = 2

// args may arrive as an object OR a JSON-encoded string — tolerate both.
let _args = args
if (typeof _args === 'string') { try { _args = JSON.parse(_args) } catch (e) { _args = {} } }
if (!_args || typeof _args !== 'object') _args = {}
const task = _args.task ? String(_args.task) : null
const baseBranch = _args.baseBranch ? String(_args.baseBranch) : 'main'
// Cross-model lens mode. The Workflow runtime cannot read environment variables, so
// /forge:ship passes the user's FORGE_CODEX value in as args.codex. The runner script also
// re-reads FORGE_CODEX itself, so "off" is enforced on both sides.
const CODEX_MODES = ['auto', 'cli', 'api', 'off']
const codexMode = CODEX_MODES.includes(String(_args.codex || '').trim().toLowerCase())
  ? String(_args.codex).trim().toLowerCase()
  : 'auto'

// --- guarded agent wrapper: enforces MAX_AGENTS + MAX_BUDGET before spawning --
let agentCount = 0
let aborted = false
// True when the ceiling is reached: sets `aborted` and logs once. Checked before every spawn,
// the fallback retry included.
function ceilingHit() {
  if (aborted) return true
  if (agentCount >= MAX_AGENTS || budget.spent() >= MAX_BUDGET) {
    aborted = true
    log(`ceiling hit — agents=${agentCount} spent=${Math.round(budget.spent() / 1000)}k; degrading to ship`)
    return true
  }
  return false
}
// An error from agent() that says the agent type itself is unknown / not registered.
const UNKNOWN_AGENT_TYPE_RE = /\b(unknown|unregistered|not registered|not found|no such|invalid)\b.*\bagent\b|\bagent\b.*\b(unknown|unregistered|not registered|not found|does not exist)\b/i
async function A(prompt, opts) {
  if (ceilingHit()) return null
  agentCount += 1
  try {
    return await agent(prompt, opts)
  } catch (e) {
    // A bundled reviewer runs as forge:<name>. If that call throws for ANY reason (an
    // unregistered agent type — an older Claude Code, a renamed plugin — or any other failure),
    // retry ONCE as the default subagent with the same prompt, so a review is never skipped.
    // The retry is always logged with the real cause, and it is still bound by the ceilings.
    // Calls without an agentType propagate the error unchanged.
    if (!opts || !opts.agentType) throw e
    const reason = String((e && e.message) || e).split('\n')[0]
    if (UNKNOWN_AGENT_TYPE_RE.test(reason)) {
      log(`agent type ${opts.agentType} unavailable — falling back to the default subagent (${reason})`)
    } else {
      log(`${opts.agentType} call failed (${reason}) — retrying once with the default subagent`)
    }
    if (ceilingHit()) return null
    const rest = { ...opts }
    delete rest.agentType
    agentCount += 1
    return agent(prompt, rest)
  }
}

const SEV_RANK = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 }
const votesFor = (sev) => (sev === 'CRITICAL' || sev === 'HIGH') ? HIGH_VOTES : (sev === 'MEDIUM' ? MED_VOTES : 0)
const keyOf = (f) => `${f.file}:${f.line}:${f.summary}`

// --- schemas ---
const SCOPE_SCHEMA = {
  type: 'object',
  required: ['files', 'flags', 'trivial', 'branch'],
  properties: {
    files: { type: 'array', items: { type: 'string' } },
    // The branch the implement step actually created. Every later agent is
    // pinned to it — see BRANCH GUARD below.
    branch: { type: 'string' },
    // trivial = comment/doc/config-only, no logic/type/test/behaviour change.
    trivial: { type: 'boolean' },
    flags: {
      type: 'object',
      required: ['TOUCHES_DB', 'TOUCHES_API', 'TOUCHES_AUTH', 'TOUCHES_PERF', 'TOUCHES_UI', 'HAS_RTL', 'HAS_I18N'],
      properties: {
        TOUCHES_DB: { type: 'boolean' },
        TOUCHES_API: { type: 'boolean' },
        TOUCHES_AUTH: { type: 'boolean' },
        TOUCHES_PERF: { type: 'boolean' },
        TOUCHES_UI: { type: 'boolean' },
        // Repo signals, not diff flags: they gate the ui-reviewer's RTL and i18n lenses.
        HAS_RTL: { type: 'boolean' },
        HAS_I18N: { type: 'boolean' },
      },
    },
  },
}
const FINDINGS_SCHEMA = {
  type: 'object',
  required: ['findings'],
  properties: {
    findings: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'file', 'line', 'summary'],
        properties: {
          severity: { type: 'string', enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] },
          file: { type: 'string' },
          line: { type: 'integer' },
          summary: { type: 'string' },
        },
      },
    },
  },
}
// The cross-model lens returns the normal findings PLUS its own status, so a skipped lens is
// reported as skipped. FINDINGS_SCHEMA for every other reviewer is unchanged.
const CODEX_SCHEMA = {
  type: 'object',
  required: ['findings', 'codexStatus', 'codexBackend', 'codexReason'],
  properties: {
    findings: FINDINGS_SCHEMA.properties.findings,
    codexStatus: { type: 'string', enum: ['ok', 'unavailable', 'error', 'timeout', 'disabled'] },
    codexBackend: { type: 'string', enum: ['cli', 'api', 'none'] },
    codexReason: { type: 'string' },
  },
}
const PLAN_CHALLENGE_SCHEMA = {
  type: 'object',
  required: ['codexStatus', 'codexBackend', 'codexReason', 'objections'],
  properties: {
    codexStatus: { type: 'string', enum: ['ok', 'unavailable', 'error', 'timeout', 'disabled'] },
    codexBackend: { type: 'string', enum: ['cli', 'api', 'none'] },
    codexReason: { type: 'string' },
    objections: {
      type: 'array',
      items: {
        type: 'object',
        required: ['severity', 'summary'],
        properties: { severity: { type: 'string', enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] }, summary: { type: 'string' } },
      },
    },
  },
}
// Evidence: the agent only RUNS forge-evidence.mjs and copies its counts back. The script
// grades; no agent ever types a pass/fail status.
const EVIDENCE_RUNNER =
  'node scripts/forge-evidence.mjs (copy scripts/forge-evidence.mjs from this plugin into the ' +
  'repo\'s scripts/ first if absent)'
const FREEZE_SCHEMA = {
  type: 'object',
  required: ['frozen', 'source', 'ids'],
  properties: {
    frozen: { type: 'boolean' },
    source: { type: 'string' },
    ids: { type: 'array', items: { type: 'string' } },
  },
}
const EVIDENCE_SCHEMA = {
  type: 'object',
  required: ['branch', 'counts', 'ciRan'],
  properties: {
    // The branch the script MEASURED (`branch` in evidence.result.json). A mismatch forces every row open.
    branch: { type: 'string' },
    counts: {
      type: 'object',
      required: ['pass', 'fail', 'open', 'skipped'],
      properties: { pass: { type: 'integer' }, fail: { type: 'integer' }, open: { type: 'integer' }, skipped: { type: 'integer' } },
    },
    ciRan: { type: 'boolean' },
  },
}
// <evidence-guard> — a pure function; tests extract and run it. A result that measured another
// branch, or came back malformed, proves nothing: every row is reported open.
function guardEvidence(ev, branch) {
  const c = ev && ev.counts && typeof ev.counts === 'object' ? ev.counts : null
  if (!c) return { counts: { pass: 0, fail: 0, open: 0, skipped: 0 }, ciRan: false, branchMismatch: false, note: 'evidence not recorded' }
  const n = (k) => (Number.isInteger(c[k]) && c[k] > 0 ? c[k] : 0)
  const total = n('pass') + n('fail') + n('open') + n('skipped')
  const measured = ev.branch ? String(ev.branch).trim() : ''
  if (branch && measured !== branch) {
    return { counts: { pass: 0, fail: 0, open: total, skipped: 0 }, ciRan: !!ev.ciRan, branchMismatch: true, note: `measured \`${measured || '?'}\`, not \`${branch}\` — every row forced open` }
  }
  return { counts: { pass: n('pass'), fail: n('fail'), open: n('open'), skipped: n('skipped') }, ciRan: !!ev.ciRan, branchMismatch: false, note: '' }
}
// </evidence-guard>

const CODEX_RUNNER =
  'node scripts/forge-codex-review.mjs (copy scripts/forge-codex-review.mjs and BOTH ' +
  'scripts/forge-codex-review.schema.*.json from this plugin into the repo\'s scripts/ first if absent)'

// <select-reviewers> — a pure function; tests/reviewer-selection.test.mjs extracts and runs it.
// Trivial ⇒ a minimal lens set; else the full battery gated by flags, plus the optional
// cross-model lens unless FORGE_CODEX=off.
function selectReviewers(trivial, flags, codexMode) {
  if (trivial) return ['code-reviewer', 'security-reviewer']
  return [
    'code-reviewer', 'security-reviewer', 'typescript-reviewer',
    'silent-failure-hunter', 'refactor-cleaner',
  ]
    .concat(flags.TOUCHES_PERF ? ['performance-optimizer'] : [])
    .concat((flags.TOUCHES_DB || flags.TOUCHES_API || flags.TOUCHES_AUTH) ? ['database-reviewer'] : [])
    .concat(flags.TOUCHES_UI ? ['ui-reviewer'] : [])
    .concat(codexMode !== 'off' ? ['codex-reviewer'] : [])
}
// </select-reviewers>

// <agent-types> — a pure function; tests extract it. Claude Code registers plugin agents as
// forge:<name>, so a same-named user agent can never stand in for a bundled reviewer.
function agentTypeFor(name) {
  return `forge:${name}`
}
// </agent-types>

// <ui-signals> — a pure function; tests extract it. Only the ui-reviewer prompt carries it.
function uiSignals(flags) {
  const rtl = flags && flags.HAS_RTL ? 1 : 0
  const i18n = flags && flags.HAS_I18N ? 1 : 0
  return `Repo signals: HAS_RTL=${rtl} HAS_I18N=${i18n}. Raise RTL findings only when HAS_RTL=1 and i18n findings only when HAS_I18N=1.\n\n`
}
// </ui-signals>

const VERDICT_SCHEMA = { type: 'object', required: ['real', 'reason'], properties: { real: { type: 'boolean' }, reason: { type: 'string' } } }
// `branch` is required so a gate result carries the branch it MEASURED. Agents
// share one working tree; a checkout by any one of them can move the tree under
// the others. On the 2026-08-03 branch-C run the fast gate reported PASS with
// "Branch: docs/linkedin-export-verified" — a different branch entirely — and
// the run then reported a gate result for work it had never compiled.
const GATE_SCHEMA = {
  type: 'object',
  required: ['green', 'summary', 'branch'],
  properties: { green: { type: 'boolean' }, summary: { type: 'string' }, branch: { type: 'string' } },
}

async function run() {
  if (!task) return { error: 'forge-ship: no task provided (args.task is empty).' }

  // -- Plan -----------------------------------------------------------------
  phase('Plan')
  const plan = await A(
    `PLAN phase of an autonomous forge run. Task:\n\n${task}\n\nDo a REUSE-AUDIT first ` +
    `(existing migrations, routes, env vars, deps — flag anything already on ${baseBranch}). ` +
    `Then a concrete plan: files to touch, whether it needs tests, any migration. Branch from ` +
    `${baseBranch} as feat/… or fix/…. Return the plan as text.`,
    { phase: 'Plan', label: 'plan' },
  )
  if (aborted) return finish(null, { green: false, summary: 'aborted before implement' }, [], 0, plan)

  // -- Freeze the requirements BEFORE implementation. No human is present, so the list comes
  // from the repo's acceptance spec or the task prompt only — never from the plan.
  const frozen = await A(
    `FREEZE the requirements (forwarder only — do not edit, reword or add any). Write the task ` +
    `below VERBATIM to a temp file, then run ${EVIDENCE_RUNNER} \`freeze --base ${baseBranch} ` +
    `--prompt-file <that file>\` (it uses the repo's acceptance spec instead when one applies). Do ` +
    `NOT pass --plan-file and NEVER --force. Commit .a5c/forge/requirements.json as the FIRST ` +
    `commit on the new working branch, before any test or implementation. Return frozen ` +
    `(exit 0), the source it printed and the requirement ids.\n\nTASK:\n${task}`,
    { phase: 'Plan', label: 'freeze', schema: FREEZE_SCHEMA },
  )
  const frozenIds = frozen && Array.isArray(frozen.ids) ? frozen.ids : []
  if (!frozen || !frozen.frozen) log('WARNING: requirements were not frozen — the Evidence section will report nothing graded')

  // -- Plan challenge: one adversarial cross-model pass over the plan (fail-open) --
  const codexLens = { status: codexMode === 'off' ? 'disabled' : 'not run', backend: 'none', reason: codexMode === 'off' ? 'FORGE_CODEX=off' : '', rawFindings: 0, confirmed: 0, planObjections: 0 }
  let objectionsBlock = ''
  if (codexMode !== 'off' && !aborted) {
    const pc = await A(
      `Cross-model PLAN CHALLENGE (forwarder only — form no opinion of your own). Write the plan ` +
      `below verbatim to a temp file, then run ${CODEX_RUNNER} with ` +
      `\`--mode plan --plan-file <that file>\`. It prints ONE JSON envelope and always exits 0. ` +
      `Return its status as codexStatus, its backend as codexBackend ("none" if null), its reason ` +
      `as codexReason ("" if null) and its objections VERBATIM. Never print env vars or keys.\n\nPLAN:\n${plan}`,
      { phase: 'Plan', label: 'plan-challenge:codex', schema: PLAN_CHALLENGE_SCHEMA },
    )
    if (pc) {
      codexLens.reason = pc.codexReason || ''
      const objs = Array.isArray(pc.objections) ? pc.objections : []
      codexLens.planObjections = objs.length
      log(`cross-model plan challenge: ${pc.codexStatus} via ${pc.codexBackend} (${pc.codexReason || 'no reason'}) — ${objs.length} objection(s)`)
      if (pc.codexStatus === 'ok' && objs.length) {
        objectionsBlock =
          `\n\nCROSS-MODEL OBJECTIONS (${pc.codexBackend}) — address each in the implementation or ` +
          `explicitly reject it with a one-line reason in the PR body:\n` +
          objs.map((o) => `- ${o.severity}: ${o.summary}`).join('\n')
      }
    }
  }

  // -- Implement (TDD-first UNLESS the change is trivial) --------------------
  phase('Implement')
  await A(
    `Implement the task on a new branch off ${baseBranch}. TDD-first (author tests from the ` +
    `contract, confirm RED, implement to GREEN) UNLESS the change is trivial (comment/doc/config ` +
    `only) — then no tests. Read before write; scope edits to the live path. Write any migration ` +
    `additively (IF NOT EXISTS) but DO NOT apply it to prod. EVIDENCE: for each frozen ` +
    `requirement in .a5c/forge/requirements.json${frozenIds.length ? ` (${frozenIds.join(', ')})` : ''}, ` +
    `record in .a5c/forge/evidence.json WHERE its proof is — {type:"test"|"e2e", file, name, ` +
    `mocked} | {type:"command", run:[argv…], expectExit, expectStdout} | {type:"manual"|"skip", ` +
    `reason} — and NEVER a status: forge-evidence.mjs re-runs every proof and computes it. Never ` +
    `edit requirements.json. Plan:\n\n${plan}${objectionsBlock}`,
    { phase: 'Implement', label: 'implement' },
  )

  // -- Scope: changed-file set, TOUCHES_* flags + repo signals, and a TRIVIAL judgement --
  const scope = await A(
    `Run \`bash scripts/forge-scope.sh ${baseBranch}\` (copy it from this plugin into scripts/ ` +
    `first if absent). Return its changed-file set and flags. Copy TOUCHES_DB, TOUCHES_API, ` +
    `TOUCHES_AUTH, TOUCHES_PERF, TOUCHES_UI, HAS_RTL and HAS_I18N exactly from the script output ` +
    `(1 → true, 0 → false); do not judge any flag yourself. Also return \`branch\` = the output ` +
    `of \`git rev-parse --abbrev-ref HEAD\` (the branch implement created — NOT ${baseBranch}), ` +
    `and trivial=true ONLY if the whole diff is comment/doc/config with zero ` +
    `logic/type/test/behaviour change.`,
    { phase: 'Implement', label: 'scope', schema: SCOPE_SCHEMA },
  )
  const files = (scope && scope.files) ? scope.files : []
  const flags = (scope && scope.flags) ? scope.flags : {}
  const trivial = !!(scope && scope.trivial)
  const branch = (scope && scope.branch) ? String(scope.branch).trim() : ''
  const scopeLine = files.length ? files.join('\n') : '(scope empty — review the working diff)'

  // --- BRANCH GUARD ---------------------------------------------------------
  // Every agent from here on shares ONE working tree. Without this, a checkout
  // by any agent silently relocates the review/gate/ship steps to whatever
  // branch the tree happens to be on, and the run reports results for code it
  // never looked at. Prepended to every downstream prompt; the gate result also
  // reports the branch it measured, and a mismatch is treated as NOT green.
  const onBranch = branch
    ? `WORKING BRANCH: \`${branch}\`. Before anything else run ` +
      `\`git rev-parse --abbrev-ref HEAD\`; if it is not \`${branch}\`, run \`git checkout ${branch}\`. ` +
      `Never review, gate or measure any other branch — say so and stop instead.\n\n`
    : ''
  if (!branch) log('WARNING: scope did not report a branch — the branch guard is INACTIVE for this run')

  const activeReviewers = selectReviewers(trivial, flags, codexMode)
  if (codexMode !== 'off' && !activeReviewers.includes('codex-reviewer')) {
    codexLens.reason = 'trivial diff — cross-model review lens not selected'
  }

  // -- Review (barrier per round) → dedup+cap → severity-tiered verify -------
  phase('Review')
  const confirmed = []
  const seen = new Set()
  let round = 0
  while (round < MAX_FINDER_ROUNDS && !aborted) {
    round += 1

    // The cross-model lens runs in round 1 only: later rounds re-review the same diff, and each
    // call is billed to the user's OpenAI/ChatGPT account and can take minutes.
    const roundReviewers = round === 1 ? activeReviewers : activeReviewers.filter((r) => r !== 'codex-reviewer')
    const roundFindings = (await parallel(roundReviewers.map((r) => () => {
      if (r === 'codex-reviewer') {
        return A(
          `${onBranch}codex-reviewer (cross-model FORWARDER — form no opinion of your own). Write these ` +
          `changed files, one per line, to a temp file:\n${scopeLine}\n\nThen run ${CODEX_RUNNER} with ` +
          `\`--mode review --base ${baseBranch} --files-from <that file>\`. It prints ONE JSON envelope ` +
          `and always exits 0. Return its findings VERBATIM (severity, file, line, summary — no ` +
          `adding, editing, re-ranking or dropping), its status as codexStatus, its backend as ` +
          `codexBackend ("none" if null) and its reason as codexReason ("" if null). On any non-ok ` +
          `status return an EMPTY findings array. Never print env vars or keys.`,
          { phase: 'Review', label: 'review:codex-reviewer', schema: CODEX_SCHEMA, agentType: agentTypeFor(r) },
        ).then((x) => {
          if (!x) return []
          codexLens.status = x.codexStatus
          codexLens.backend = x.codexBackend
          codexLens.reason = x.codexReason || codexLens.reason
          const got = (x.codexStatus === 'ok' && Array.isArray(x.findings)) ? x.findings : []
          codexLens.rawFindings = got.length
          log(`cross-model: ${x.codexStatus} via ${x.codexBackend} (${x.codexReason || 'no reason'}) — ${got.length} raw finding(s)`)
          return got.map((f) => ({ ...f, source: 'codex' }))
        })
      }
      return A(
        `${onBranch}${r === 'ui-reviewer' ? uiSignals(flags) : ''}${r}: review ONLY these changed files ` +
        `(never audit the repo):\n${scopeLine}\n\nRound ` +
        `${round}. Return compact findings — severity · file:line · one-line. If the change is ` +
        `genuinely fine, return an EMPTY findings array; do not invent issues.`,
        { phase: 'Review', label: `review:${r}`, schema: FINDINGS_SCHEMA, agentType: agentTypeFor(r) },
      ).then((x) => (x && x.findings) ? x.findings : [])
    }))).filter(Boolean).flat()

    // Dedup vs everything seen, then cap to the top-N by severity (kills the N×votes blow-up).
    const fresh = roundFindings.filter((f) => f && !seen.has(keyOf(f)))
    fresh.forEach((f) => seen.add(keyOf(f)))
    const ranked = fresh
      .sort((a, b) => (SEV_RANK[a.severity] ?? 9) - (SEV_RANK[b.severity] ?? 9))
      .slice(0, MAX_VERIFY_FINDINGS)

    phase('Verify')
    const verified = await parallel(ranked.map((f) => () => {
      const n = votesFor(f.severity)
      if (n === 0 || aborted) return Promise.resolve({ ...f, real: false }) // LOW is not worth a vote
      return parallel(Array.from({ length: n }, (_, i) => () =>
        A(
          `${onBranch}Adversarially verify — try to REFUTE with evidence (cite file:line). Default real=false ` +
          `if uncertain.\n${f.severity} ${f.file}:${f.line} — ${f.summary}\n(skeptic ${i + 1})`,
          { phase: 'Verify', label: `verify:${f.file}:${f.line}`, schema: VERDICT_SCHEMA },
        ),
      )).then((votes) => {
        const good = votes.filter(Boolean)
        return { ...f, real: good.length > 0 && good.filter((v) => v.real).length * 2 >= good.length }
      })
    }))

    const added = verified.filter((f) => f && f.real)
    confirmed.push(...added)
    codexLens.confirmed += added.filter((f) => f.source === 'codex').length
    log(`round ${round}: reviewed ${roundReviewers.length}, ${fresh.length} fresh, +${added.length} confirmed; agents=${agentCount} spent=${Math.round(budget.spent() / 1000)}k`)
    if (added.length === 0) break // dry round — stop
  }

  // -- Resolve confirmed CRITICAL/HIGH/MEDIUM -------------------------------
  phase('Resolve')
  const mustFix = confirmed.filter((f) => f.severity !== 'LOW')
  if (mustFix.length && !aborted) {
    await A(
      `${onBranch}Resolve these verified findings — fix each, or justify inline with a code comment. Do not ` +
      `"fix" non-bugs; NEVER edit tests/specs to make them pass.\n` +
      mustFix.map((f) => `- ${f.severity} ${f.file}:${f.line} — ${f.summary}`).join('\n'),
      { phase: 'Resolve', label: 'resolve' },
    )
  }

  // -- Gate: FAST gate with bounded source-only repair; SLOW gate ONCE, no loop
  phase('Gate')
  let fast = { green: false, summary: 'not run' }
  let repairs = 0
  while (repairs <= MAX_GATE_REPAIRS && !aborted) {
    fast = (await A(
      `${onBranch}Run the FAST gate through \`bash scripts/gate-summary.sh "<label>" "<command>"\`: lint, ` +
      `tsc (tsconfig.ci if present), and unit tests. Report PASS/failing-excerpt per gate. Return ` +
      `green=true only if ALL passed for real (a skip is NOT a pass). Do NOT run build or e2e here.`,
      { phase: 'Gate', label: `gate:fast-${repairs}`, schema: GATE_SCHEMA },
    )) || { green: false, summary: 'aborted' }
    if (fast.green || aborted) break
    repairs += 1
    if (repairs > MAX_GATE_REPAIRS) break
    await A(
      `${onBranch}The FAST gate is RED. Fix SOURCE only. NEVER edit tests/specs, and do NOT touch e2e. If the ` +
      `failure is pre-existing or flaky rather than caused by this change (verify with ` +
      `git log ${baseBranch}..HEAD), STOP and report it instead of forcing green.\n${fast.summary}`,
      { phase: 'Gate', label: `gate:repair-${repairs}` },
    )
  }

  // Slow gate (build + e2e) runs AT MOST ONCE, never in a loop, and only for a
  // non-trivial UI/build-affecting change whose fast gate is already green.
  let slow = { green: true, summary: 'skipped (trivial / no UI / fast not green)' }
  const needSlow = !trivial && fast.green && (flags.TOUCHES_UI || flags.TOUCHES_API) && !aborted && budget.spent() < MAX_BUDGET
  if (needSlow) {
    slow = (await A(
      `${onBranch}Run the SLOW gate ONCE (no repair loop): build, e2e (Playwright), and any Supabase/RALPH ` +
      `checks, each via gate-summary.sh. Return green + a summary. Do NOT edit tests to pass.`,
      { phase: 'Gate', label: 'gate:slow', schema: GATE_SCHEMA },
    )) || { green: false, summary: 'aborted' }
  }
  // A gate that measured a DIFFERENT branch proves nothing about this one. Treat
  // the mismatch as red rather than inheriting a green from unrelated code.
  const measuredWrong = (g) => branch && g && g.branch && String(g.branch).trim() !== branch
  const wrongBranchGates = [['fast', fast], ['slow', slow]].filter(([, g]) => measuredWrong(g))
  for (const [which, g] of wrongBranchGates) {
    log(`GATE DISCARDED — the ${which} gate measured \`${String(g.branch).trim()}\`, not \`${branch}\``)
    g.green = false
    g.summary = `measured the WRONG branch (${String(g.branch).trim()} ≠ ${branch}) — result discarded. ${g.summary}`
  }
  const gateGreen = fast.green && slow.green

  // -- Evidence: the script re-runs every proof and grades; pinned to the branch like the gate.
  phase('Evidence')
  const evRaw = await A(
    `${onBranch}Run ${EVIDENCE_RUNNER} \`--base ${baseBranch}${branch ? ` --branch ${branch}` : ''}\` ` +
    `(forwarder only — it always exits 0). Then read .a5c/forge/evidence.result.json and return its ` +
    `\`branch\`, its \`counts\` VERBATIM and \`ci.ran\` as ciRan. Do not edit evidence.json, ` +
    `requirements.json or any test to change a result.`,
    { phase: 'Evidence', label: 'evidence', schema: EVIDENCE_SCHEMA },
  )
  const evidence = guardEvidence(evRaw, branch)
  if (evidence.branchMismatch) log(`EVIDENCE DISCARDED — ${evidence.note}`)
  const evidenceLine = `${evidence.counts.pass}✅ ${evidence.counts.fail}❌ ${evidence.counts.open}⚠️ ${evidence.counts.skipped}⏭`

  // -- Ship: commit, push named branch, open do-NOT-merge PR ----------------
  phase('Ship')
  const ship = await A(
    `${onBranch}Commit per logical step and push the named branch (only that branch) off ${baseBranch}. Open ` +
    `a PR marked "do NOT merge to main without review". ` +
    (gateGreen
      ? `Gate GREEN — open a normal PR.`
      : `Gate RED — open a DRAFT PR titled "[gate-red] …" with the failing diagnosis; do NOT force ` +
        `it green.`) +
    ` Build the PR body from .a5c/forge/pr-body.md (the repo's own PR template with the ` +
    `forge-evidence Evidence section inserted; if the file is missing, re-run ${EVIDENCE_RUNNER}) — ` +
    `keep every template section and the Evidence section byte-for-byte` +
    (evidence.branchMismatch ? `, and state that the evidence run measured the wrong branch so every row is open` : '') +
    `. Add a substantive body around it (inventory, decisions, gate results). If a migration exists, post the ` +
    `Supabase Migration Required comment and note it was NOT applied to prod (human-gated); else ` +
    `post "No Supabase action needed for this branch." ` +
    (codexMode === 'off' ? '' :
      `Include a "Cross-model review" section: ${codexLensLine(codexLens)}; list each plan ` +
      `objection and how it was handled (addressed, or rejected with a one-line reason). `) +
    `Return the PR URL as text.`,
    { phase: 'Ship', label: 'ship' },
  )

  // -- Gap-audit ------------------------------------------------------------
  phase('Gap-audit')
  const gapAudit = await A(
    `Audit the original task item-by-item: ✅ done & verified / ⚠️ consciously omitted (reason) / ` +
    `⛔ open / 🧹 housekeeping. Only claim what passed its gate.\n\nTASK:\n${task}\nFIXED: ` +
    `${mustFix.length}  GATE GREEN: ${gateGreen}  PR: ${ship}\nEVIDENCE (computed by forge-evidence.mjs): ` +
    `${evidenceLine}${evidence.note ? ` — ${evidence.note}` : ''}. Drive the audit from ` +
    `.a5c/forge/evidence.result.json: a requirement is ✅ done & verified ONLY if its evidence row is ✅ ` +
    `(and never when the evidence run measured another branch); ❌/⚠️ rows are ⛔ open or ⚠️ omitted with the row's note.` +
    (codexMode === 'off' ? '' :
      `\nCROSS-MODEL LENS: ${codexLensLine(codexLens)}. List it as ✅ ran (via cli|api) ONLY if ` +
      `status is ok; otherwise ⚠️ skipped (reason) — never ✅ for a skipped lens.`),
    { phase: 'Gap-audit', label: 'gap-audit' },
  )

  return finish(ship, { green: gateGreen, summary: `fast=${fast.summary}; slow=${slow.summary}` }, confirmed, round, gapAudit, codexLens, evidence)
}

function codexLensLine(c) {
  return `status=${c.status} backend=${c.backend}${c.reason ? ` reason="${c.reason}"` : ''} ` +
    `raw findings=${c.rawFindings} confirmed=${c.confirmed} plan objections=${c.planObjections}`
}

function finish(prUrl, gate, confirmed, rounds, gapAudit, codexLens, evidence) {
  return {
    prUrl: prUrl || null,
    gateGreen: !!(gate && gate.green),
    gateSummary: gate ? gate.summary : 'n/a',
    confirmedFindings: confirmed ? confirmed.length : 0,
    reviewRounds: rounds || 0,
    agentsSpawned: agentCount,
    tokensSpent: budget.spent(),
    aborted,
    cappedReason: aborted ? (agentCount >= MAX_AGENTS ? `MAX_AGENTS (${MAX_AGENTS})` : `MAX_BUDGET (${MAX_BUDGET})`) : null,
    gapAudit: gapAudit || null,
    evidence: evidence || { counts: { pass: 0, fail: 0, open: 0, skipped: 0 }, ciRan: false, branchMismatch: false, note: 'evidence not recorded' },
    codexLens: codexLens || { status: codexMode === 'off' ? 'disabled' : 'not run', backend: 'none', reason: codexMode === 'off' ? 'FORGE_CODEX=off' : '', rawFindings: 0, confirmed: 0, planObjections: 0 },
  }
}

return await run()
