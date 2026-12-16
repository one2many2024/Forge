#!/usr/bin/env node
// forge-summary.mjs — end-of-run token/time meter + defensibility verdict + SKIPPED open-items.
//
// Forge's token lever #5: instead of the model hand-tallying usage into prose, this reads the
// authoritative on-disk meter (the Claude Code session transcript JSONL, which records per-turn
// `usage` for the orchestration loop AND every subagent's `subagent_tokens` in its task
// notification) and prints ONE compact, fixed-format summary. Works for both /forge:build
// (babysitter) and /forge:ship (Workflow) because both write agent notifications + main-loop
// turns to the same session transcript. Node-only (needs fs); the /forge command's main loop
// runs it as the final step (a Workflow can't do fs).
//
// Usage:
//   node scripts/forge-summary.mjs [--session <path>] [--base <ref>] [--budget <n>] [--cwd <dir>]
//   --session  explicit transcript JSONL; else the newest .jsonl under the derived project dir
//   --base     git base ref for the changed-file count + SKIPPED 🆕 diff (default: main).
//              Resolved to origin/<base> when that exists — a local ref of the same name
//              is routinely stale. See resolveBase().
//   --since    ISO 8601 cut-off. A transcript spans the whole SESSION, which may hold
//              several forge runs; pass the run's createdAt to scope the table and the
//              verdict to ONE run. Without it the footer says so rather than implying a
//              per-run figure.
//   --budget   ship's token target (budget.total), for the verdict's spent/budget check
//   --cwd      repo root (default: process.cwd()) — used to derive the transcript dir + git
//   --evidence  path to forge-evidence.mjs's evidence.result.json (default:
//              .a5c/forge/evidence.result.json). Prints `Evidence: n✅ n❌ n⚠️ n⏭`, or
//              "not recorded" when the file is absent. Counts are copied, never recomputed.
//   --qa-result  Preview QA's qa.result.json (default .a5c/forge/qa.result.json). Prints the
//              `QA:` line right after Evidence: "not configured" unless .a5c/forge.json has
//              qa.enabled === true, else "⚠️ skipped — <reason>", "⚠️ open — <why>" (no rows, or
//              HEAD moved past the tested commit) or "<routes>×<viewports>, <n> findings".
//   --findings-dir  where forge-prove.mjs keeps its ledger (default .a5c/forge). Prints the
//              `Findings: N raised · P proven · F fixed · S set aside · V voted (R refuted)` line
//              right after QA, computed by forge-prove.mjs; "not recorded" when there is no ledger.
//   --benchmark  the published benchmark summary (default: this plugin's docs/benchmark-summary.json).
//              Prints the Value block right after Findings (scripts/forge-value.mjs): one line
//              "Value: No benchmark data for this task size yet" when there is no file or the
//              run's size bucket has under 5 tasks; else "Measured in this run" and, separately,
//              "Expected compared to not using Forge" with every number labelled benchmark/estimate.
//   --gate-fixes, --regressions-caught  counts from the workflow result for the measured part
//              ("not recorded" without them).
//   --codex-lens  the ship workflow result's `codexLens` as JSON. Without it, the cross-model
//              line falls back to the envelopes forge-codex-review.mjs persists in
//              <git-dir>/forge/, and otherwise says "not recorded". It never guesses.
//
// Output tokens are the headline (matches the statusline `↓ tokens` + Workflow budget.spent()).

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// ── args ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2)
const arg = (k, d) => { const i = argv.indexOf(k); return i >= 0 && argv[i + 1] ? argv[i + 1] : d }
const CWD = path.resolve(arg('--cwd', process.cwd()))
const BASE = arg('--base', 'main')
const BUDGET = Number(arg('--budget', '')) || null
// A session transcript spans the whole SESSION, which may contain several forge runs back
// to back. Without a cut-off the table sums all of them and the verdict divides a
// session-wide agent count by one run's changed files — a number that is accurate and
// answers the wrong question.
const SINCE_RAW = arg('--since', null)
const SINCE = SINCE_RAW ? Date.parse(SINCE_RAW) : null
if (SINCE_RAW && Number.isNaN(SINCE)) {
  console.error(`[forge-summary] --since "${SINCE_RAW}" is not a parseable date (want ISO 8601).`)
  process.exit(2)
}

// ── ordered agent-name → phase classifier (edit here to retune grouping) ───────
// First match wins. Keep recon/battery/resolve BEFORE the generic review/implement patterns.
const PHASE_RULES = [
  [/^implement\b|^fix\b/i, 'Implementation'], // "Implement …"/"Fix …" win before generic keyword matches
  [/recon|ground.?truth|find.*surface|match.*presentation|migrations.*i18n|reconnaissance|\bexplore\b|\bsweep\b/i, 'Recon'],
  [/design|blueprint|architect/i, 'Design'],
  [/author.*test|frozen.*test|\btdd\b|test.?author/i, 'Tests (TDD)'],
  [/battery|lens|auditor|api.?security|rls.?audit/i, 'Review battery'],
  [/resolve|apply.*finding|apply.*fix|gate.?fix/i, 'Resolve / fix'],
  [/review|refute|adversar/i, 'Per-step review'],
  [/implement|impl|fix\b|ssrf|wiring|integration|stream|digest|surfaces|inbound|backfill|migration/i, 'Implementation'],
  [/regenerat|database\.ts|gen.?types|pr\b|commit|open.?pr/i, 'Post-processing'],
]
const PHASE_ORDER = ['Recon', 'Design', 'Tests (TDD)', 'Implementation', 'Per-step review', 'Review battery', 'Resolve / fix', 'Post-processing', 'Other']
const phaseOf = (name) => { for (const [re, p] of PHASE_RULES) if (re.test(name)) return p; return 'Other' }

// ── locate the session transcript ──────────────────────────────────────────────
function projectDir(cwd) {
  // Claude Code stores transcripts under its CONFIG dir, which is ~/.claude only by
  // DEFAULT — `CLAUDE_CONFIG_DIR` relocates it, and per-project setups in the wild do
  // exactly that (e.g. ~/.claude-<project>). Hardcoding ~/.claude does not fail loudly:
  // if any stale transcript happens to sit there, the meter reads THAT and prints a
  // confident, wrong table. Observed on signatura for three consecutive runs — "0 agents
  // / 3K tokens" from a four-day-old unrelated session while the real one held ~827K
  // across 10 agents. Note this is the same "~0 agents" symptom the Workflow-dir scan
  // below was added for; that fix addressed a different cause of it, not this one.
  const slug = cwd.replace(/[^A-Za-z0-9]/g, '-') // each non-alnum → one dash, no collapsing (C:\ → C--)
  const roots = []
  if (process.env.CLAUDE_CONFIG_DIR) roots.push(process.env.CLAUDE_CONFIG_DIR)
  roots.push(path.join(os.homedir(), '.claude'))
  for (const r of roots) {
    const candidate = path.join(r, 'projects', slug)
    if (fs.existsSync(candidate)) return candidate
  }
  return path.join(roots[roots.length - 1], 'projects', slug)
}
function newestJsonl(dir) {
  if (!fs.existsSync(dir)) return null
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f))
  if (!files.length) return null
  return files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0]
}
const sessionFile = arg('--session', null) || newestJsonl(projectDir(CWD))
if (!sessionFile || !fs.existsSync(sessionFile)) {
  console.error(`[forge-summary] no session transcript found (looked in ${projectDir(CWD)}). Pass --session <path>.`)
  process.exit(2)
}

// ── locate a Workflow run's transcript dir ────────────────────────────────────
// /forge:ship drives a background Workflow whose agents NEVER write
// `subagent_tokens` notifications into the session transcript — they write their
// own agent-<id>.jsonl under
//   <projectDir>/<sessionId>/subagents/workflows/wf_<runId>/
// so a session-only read reports "~0 agents" for a run that spawned dozens. That
// is what happened on the branch-C ship run (26 agents read as 0). Scan the run
// dir too, and prefer it whenever the session transcript yielded no agents.
function newestWorkflowDir(cwd) {
  const root = projectDir(cwd)
  if (!fs.existsSync(root)) return null
  const runs = []
  for (const session of fs.readdirSync(root)) {
    const wfRoot = path.join(root, session, 'subagents', 'workflows')
    if (!fs.existsSync(wfRoot)) continue
    for (const run of fs.readdirSync(wfRoot)) {
      if (!run.startsWith('wf_')) continue
      const dir = path.join(wfRoot, run)
      try { runs.push({ dir, mtime: fs.statSync(dir).mtimeMs }) } catch { /* unreadable run dir */ }
    }
  }
  if (!runs.length) return null
  return runs.sort((a, b) => b.mtime - a.mtime)[0].dir
}

// Derives a display name from the agent's own first user message — the Workflow
// `label` is not persisted per agent, and inventing one would misgroup phases.
function labelFromPrompt(text) {
  const first = String(text || '').split('\n').find((l) => l.trim()) || 'agent'
  return first.trim().replace(/\s+/g, ' ').slice(0, 48)
}

function readWorkflowAgents(dir) {
  const out = []
  if (!dir || !fs.existsSync(dir)) return out
  for (const f of fs.readdirSync(dir)) {
    if (!f.startsWith('agent-') || !f.endsWith('.jsonl')) continue
    let tokens = 0
    let name = 'workflow agent'
    let ts = null
    let named = false
    for (const line of fs.readFileSync(path.join(dir, f), 'utf-8').split('\n')) {
      if (!line.trim()) continue
      let d; try { d = JSON.parse(line) } catch { continue }
      if (d.type === 'assistant' && d.message && d.message.usage) {
        tokens += d.message.usage.output_tokens || 0
        ts = d.timestamp || ts
      }
      if (!named && d.type === 'user' && d.message) {
        const c = d.message.content
        const text = typeof c === 'string' ? c : Array.isArray(c) ? (c.find((p) => p && p.type === 'text') || {}).text : ''
        if (text) { name = labelFromPrompt(text); named = true }
      }
    }
    if (tokens > 0) out.push({ name, tokens, ts })
  }
  return out
}

// How stale is what we are about to measure? A transcript not written in the last few
// minutes is almost certainly not the run being summarised.
const sessionAgeMin = (Date.now() - fs.statSync(sessionFile).mtimeMs) / 60000

// ── parse the transcript ───────────────────────────────────────────────────────
const fmt = (n) => n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(0) + 'K' : String(n)
let orch = { output: 0, input: 0, cacheRead: 0, turns: 0, firstTs: null, lastTs: null }
const agents = []                 // {name, tokens, ts}
const seen = new Set()            // dedup notifications by ts+tokens (they appear as queue-operation AND user)
const NAME_RES = [/Agent \\"(.+?)\\" finished/, /Agent "(.+?)" finished/, /Agent &quot;(.+?)&quot; finished/]

// Some notification entries carry no timestamp of their own (they are serialized twice and
// one copy omits it). Carry the last timestamp seen forward so --since can still place them:
// the transcript is append-ordered, so the preceding entry's time is a sound lower bound.
let lastSeenTs = null
let skippedBefore = 0

for (const line of fs.readFileSync(sessionFile, 'utf-8').split('\n')) {
  if (!line.trim()) continue
  let d; try { d = JSON.parse(line) } catch { continue }
  const ts = d.timestamp || null
  if (ts) lastSeenTs = ts
  if (SINCE !== null) {
    const effective = ts || lastSeenTs
    if (effective && Date.parse(effective) < SINCE) { skippedBefore++; continue }
  }
  if (d.type === 'assistant' && d.message && d.message.usage) {
    const u = d.message.usage
    orch.output += u.output_tokens || 0
    orch.input += u.input_tokens || 0
    orch.cacheRead += u.cache_read_input_tokens || 0
    orch.turns++
    if (ts) { orch.firstTs ||= ts; orch.lastTs = ts }
  }
  const m = line.match(/<usage><subagent_tokens>(\d+)<\/subagent_tokens>/)
  if (m) {
    const tokens = Number(m[1])
    // Each notification is serialized twice (a `queue-operation` + a `user` entry) and one
    // may lack `d.timestamp` — dedup on the stable <task-id> + tokens (a resumed agent that
    // notifies again has a higher token count, so it is legitimately kept).
    const tid = (line.match(/<task-id>([^<]+)<\/task-id>/) || [])[1] || ''
    const key = `${tid}:${tokens}`
    if (seen.has(key)) continue
    seen.add(key)
    let name = 'agent'
    for (const re of NAME_RES) { const nm = line.match(re); if (nm) { name = nm[1]; break } }
    agents.push({ name, tokens, ts })
  }
}

// A ship run's agents live in the Workflow run dir, not the session transcript.
// Only fall back when the session read found none, so a build run (whose agents
// DO notify into the session) is never double-counted against a stale ship dir.
let agentSource = 'session transcript'
if (!agents.length) {
  const wfDir = arg('--workflow', null) || newestWorkflowDir(CWD)
  const wfAgents = readWorkflowAgents(wfDir)
  if (wfAgents.length) {
    agents.push(...wfAgents)
    agentSource = `workflow run ${path.basename(wfDir)}`
  }
}

// ── group agents by phase ──────────────────────────────────────────────────────
const byPhase = new Map()
for (const a of agents) {
  const p = phaseOf(a.name)
  if (!byPhase.has(p)) byPhase.set(p, [])
  byPhase.get(p).push(a)
}
const agentTotal = agents.reduce((s, a) => s + a.tokens, 0)
const grandTotal = agentTotal + orch.output

// ── git signals for the verdict + SKIPPED diff ─────────────────────────────────
const git = (cmd) => { try { return execSync(`git ${cmd}`, { cwd: CWD, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() } catch { return '' } }
// PREFER origin/<base>. A local branch ref of the same name is frequently BEHIND its
// remote — nobody checks out and fast-forwards `main` just to open a PR — and diffing a
// stale ref silently folds other people's merged commits into "this branch's changed
// files", inflating the count and skewing the agents-per-file verdict. Measured on
// signatura: 42 files reported for a real 12-file branch. scripts/forge-scope.sh already
// resolves the base this way.
function resolveBase(base) {
  if (/^origin\//.test(base)) return base
  const remote = `origin/${base}`
  return git(`rev-parse --verify --quiet ${remote}`) ? remote : base
}
const RESOLVED_BASE = resolveBase(BASE)
let changed = git(`diff --name-only ${RESOLVED_BASE}...HEAD`).split('\n').filter(Boolean)
if (!changed.length) changed = git('status --porcelain').split('\n').filter(Boolean).map((l) => l.slice(3))
const changedFiles = changed.length

// ── rule-based verdict ─────────────────────────────────────────────────────────
const ratio = changedFiles ? agents.length / changedFiles : agents.length
let verdict, why
const overBudget = BUDGET && orch.output + agentTotal > BUDGET // best-effort; ship passes real budget.spent via --budget compare upstream
if (changedFiles <= 2 && agents.length >= 15) { verdict = '🔴 RUNAWAY'; why = `${agents.length} agents on a ${changedFiles}-file diff — heavyweight arc on a trivial change (cf. the 5M-on-one-line incident)` }
else if (overBudget) { verdict = '🔴 OVER BUDGET'; why = `~${fmt(grandTotal)} exceeds the ${fmt(BUDGET)} target` }
else if (ratio <= 3) { verdict = '🟢 DEFENSIBLE'; why = `${agents.length} agents vs ${changedFiles} changed files (ratio ${ratio.toFixed(1)}); substantive diff` }
else { verdict = '🟡 HEAVY — justify'; why = `${agents.length} agents vs ${changedFiles} files (ratio ${ratio.toFixed(1)}) — over the 3× rule of thumb but review the diff scope` }

// ── SKIPPED.md open items (+ 🆕 detection via git diff) ─────────────────────────
function skippedOpenItems() {
  const p = path.join(CWD, 'SKIPPED.md')
  if (!fs.existsSync(p)) return { section: false, items: [] }
  // Split on a CRLF-tolerant pattern. On a Windows checkout every line keeps a
  // trailing carriage return, which JS treats as a regex line terminator, so the
  // dot in the checkbox pattern below cannot match it and EVERY item fails to
  // parse. Symptom: the section is found, zero items are collected, and the run
  // summary reports no open items regardless of what SKIPPED.md contains — a
  // silent false-negative on the one section meant to surface unfinished work.
  const lines = fs.readFileSync(p, 'utf-8').split(/\r?\n/)
  const start = lines.findIndex((l) => /^##\s+Open items/i.test(l))
  if (start < 0) return { section: false, items: [] }
  const items = []
  for (let i = start + 1; i < lines.length; i++) {
    if (/^##\s/.test(lines[i])) break
    const m = lines[i].match(/^\s*[-*]\s*\[( |x|X)\]\s+(.*)$/)
    if (m && m[1] === ' ') items.push(lines[i].trim().replace(/^[-*]\s*\[ \]\s*/, ''))
  }
  const added = git(`diff ${RESOLVED_BASE} -- SKIPPED.md`) || git('diff -- SKIPPED.md')
  const addedText = added.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n')
  return { section: true, items: items.map((t) => ({ text: t, isNew: addedText.includes(t.slice(0, 30)) })) }
}
const skipped = skippedOpenItems()

// ── cross-model lens (optional; usage is external, never metered here) ─────────
// Source order: --codex-lens (ship's workflow result; has the confirmed count) → the envelopes
// the runner persisted in <git-dir>/forge/ (raw counts only) → "not recorded". Never guesses.
function crossModelLine() {
  const describe = (status, backend, reason) =>
    `${status}${backend && backend !== 'none' ? ` via ${backend}` : ''}${reason ? ` (${String(reason).slice(0, 120)})` : ''}`
  const external = 'external — not metered (billed to the user\'s OpenAI/ChatGPT account)'
  const raw = arg('--codex-lens', null)
  if (raw) {
    try {
      const c = JSON.parse(raw)
      if (c.status === 'disabled') return `Cross-model: disabled${c.reason ? ` (${c.reason})` : ''}`
      return `Cross-model: ${describe(c.status, c.backend, c.reason)} · findings ${c.rawFindings ?? 'n/a'} raw → ` +
        `${c.confirmed ?? 'n/a'} confirmed · plan objections ${c.planObjections ?? 'n/a'} — ${external}`
    } catch { /* fall through to the persisted envelopes */ }
  }
  const gd = git('rev-parse --git-dir')
  if (gd) {
    const dir = path.join(path.resolve(CWD, gd), 'forge')
    const load = (m) => {
      try {
        const e = JSON.parse(fs.readFileSync(path.join(dir, `codex-${m}.json`), 'utf-8'))
        if (SINCE !== null && e.writtenAt && Date.parse(e.writtenAt) < SINCE) return null // an earlier run's
        return e
      } catch { return null }
    }
    const rev = load('review')
    const plan = load('plan')
    if (rev || plan) {
      const head = rev || plan
      if (head.status === 'disabled') return `Cross-model: disabled${head.reason ? ` (${head.reason})` : ''}`
      return `Cross-model: ${describe(head.status, head.backend, head.reason)} · findings ` +
        `${rev ? (rev.findings || []).length : 'n/a'} raw → n/a confirmed · plan objections ` +
        `${plan ? (plan.objections || []).length : 'n/a'} — ${external}`
    }
  }
  return 'Cross-model: not recorded'
}
const crossModel = crossModelLine()

// ── evidence (computed by forge-evidence.mjs, copied here verbatim) ────────────
function evidenceLine() {
  const p = path.resolve(CWD, arg('--evidence', path.join('.a5c', 'forge', 'evidence.result.json')))
  let r
  try { r = JSON.parse(fs.readFileSync(p, 'utf-8').replace(/^\uFEFF/, '')) } catch { return 'Evidence: not recorded' }
  if (r.error) return `Evidence: not graded (${String(r.error).slice(0, 100)})`
  const c = r.counts || {}
  const extra = [r.branchMismatch ? 'branch mismatch' : '', r.drift ? 'requirements drifted' : '', r.ci && !r.ci.ran ? 'no CI on PR head' : ''].filter(Boolean)
  return `Evidence: ${c.pass ?? 0}✅ ${c.fail ?? 0}❌ ${c.open ?? 0}⚠️ ${c.skipped ?? 0}⏭${extra.length ? ` (${extra.join(' · ')})` : ''}`
}
const evidence = evidenceLine()

// ── Preview QA (graded by forge-qa-evidence.mjs, loaded only when qa.enabled) ──
async function qaLine() {
  let forgeJson
  try { forgeJson = JSON.parse(fs.readFileSync(path.join(CWD, '.a5c', 'forge.json'), 'utf-8').replace(/^﻿/, '')) } catch { forgeJson = null }
  if (!forgeJson || !forgeJson.qa || forgeJson.qa.enabled !== true) return 'QA: not configured'
  let mod
  try { mod = await import('./forge-qa-evidence.mjs') } catch (e) {
    return `QA: ⚠️ skipped — forge-qa-evidence.mjs could not be loaded (${String(e && e.message ? e.message : e).split('\n')[0].slice(0, 100)})`
  }
  let resultText = null
  try { resultText = fs.readFileSync(path.resolve(CWD, arg('--qa-result', path.join('.a5c', 'forge', 'qa.result.json'))), 'utf-8') } catch { /* missing: loadQa says so */ }
  const gitRun = (args) => {
    const r = spawnSync('git', args, { cwd: CWD, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] })
    return { code: r.status ?? 1, stdout: r.stdout ?? '' }
  }
  try {
    return mod.qaSummaryLine(await mod.loadQa({ forgeJson, resultText, branch: git('rev-parse --abbrev-ref HEAD'), git: gitRun }))
  } catch (e) {
    return `QA: ⚠️ skipped — QA line failed (${String(e && e.message ? e.message : e).split('\n')[0].slice(0, 100)})`
  }
}
const qa = await qaLine()

// ── proven findings (computed by forge-prove.mjs from its ledger; loaded only when one exists) ──
async function findingsSummaryLine() {
  const dir = path.resolve(CWD, arg('--findings-dir', path.join('.a5c', 'forge')))
  if (!fs.existsSync(path.join(dir, 'findings.json')) && !fs.existsSync(path.join(dir, 'prove'))) return 'Findings: not recorded'
  try {
    const mod = await import('./forge-prove.mjs')
    return mod.findingsLine(mod.loadLedger(dir, { branch: git('rev-parse --abbrev-ref HEAD') || null, since: SINCE_RAW }))
  } catch (e) {
    return `Findings: not recorded (forge-prove.mjs could not be loaded: ${String(e && e.message ? e.message : e).split('\n')[0].slice(0, 100)})`
  }
}
const findingsSummary = await findingsSummaryLine()

// ── Value block (measured vs expected; scripts/forge-value.mjs) ────────────────
async function valueLines() {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const v = await import('./forge-value.mjs')
  let benchmark = null
  try { benchmark = JSON.parse(fs.readFileSync(path.resolve(arg('--benchmark', path.join(here, '..', 'docs', 'benchmark-summary.json'))), 'utf-8')) } catch { /* no published benchmark */ }
  const changedSourceFiles = v.countSourceFiles(changed)
  const probe = v.valueBlock({ benchmark, changedSourceFiles })
  if (probe.length === 1) return probe // no data: one line, nothing measured is computed
  const num = (k) => { const x = Number(arg(k, '')); return arg(k, null) !== null && Number.isFinite(x) ? x : undefined }
  const fm = findingsSummary.match(/(\d+) proven · (\d+) fixed/)
  let costUsd
  try {
    const { costFromTranscripts } = await import('../bench/lib/runner.mjs')
    const prices = JSON.parse(fs.readFileSync(path.join(here, '..', 'bench', 'prices.json'), 'utf-8'))
    const wf = arg('--workflow', null) || newestWorkflowDir(CWD)
    const files = [sessionFile, ...(wf && fs.existsSync(wf) ? fs.readdirSync(wf).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(wf, f)) : [])]
    const c = costFromTranscripts(files, prices)
    if (!c.unpriced.length && SINCE === null) costUsd = c.usd // whole-file cost is per run only without --since scoping
  } catch { /* cost not recorded */ }
  return v.valueBlock({ benchmark, changedSourceFiles, measured: {
    costUsd, minutes: dur ?? undefined, findings: fm ? { proven: Number(fm[1]), fixed: Number(fm[2]) } : undefined,
    gateFixes: num('--gate-fixes'), regressionsCaught: num('--regressions-caught'),
  } })
}

// ── render ─────────────────────────────────────────────────────────────────────
const dur = (orch.firstTs && orch.lastTs) ? Math.round((Date.parse(orch.lastTs) - Date.parse(orch.firstTs)) / 60000) : null
const pad = (s, n) => String(s).padEnd(n)
const padl = (s, n) => String(s).padStart(n)
const L = []
L.push('── Forge run summary ' + '─'.repeat(42))
L.push(pad('Phase / step', 40) + padl('Agents', 8) + padl('Tokens', 12))
L.push('─'.repeat(60))
for (const phase of PHASE_ORDER) {
  const list = byPhase.get(phase)
  if (!list || !list.length) continue
  const sub = list.reduce((s, a) => s + a.tokens, 0)
  L.push(pad(phase, 40) + padl(list.length, 8) + padl('~' + fmt(sub), 12))
  // collapse duplicate step names, sum their tokens
  const steps = new Map()
  for (const a of list) steps.set(a.name, (steps.get(a.name) || 0) + a.tokens)
  for (const [name, tok] of [...steps.entries()].sort((a, b) => b[1] - a[1]))
    L.push(pad('   • ' + name.slice(0, 34), 40) + padl('', 8) + padl('~' + fmt(tok), 12))
}
L.push('─'.repeat(60))
L.push(pad('Orchestration (main loop, ' + orch.turns + ' turns)', 40) + padl('—', 8) + padl(fmt(orch.output), 12))
L.push(pad('TOTAL (output tokens)', 40) + padl('~' + agents.length, 8) + padl(fmt(grandTotal), 12))
L.push('─'.repeat(60))
L.push(`  measured: agents ~${fmt(agentTotal)} + orchestration ${fmt(orch.output)} output${dur != null ? ` · ~${dur >= 60 ? (dur / 60).toFixed(1) + 'h' : dur + 'm'} elapsed (incl. idle waits)` : ''}`)
L.push(`  agent source: ${agentSource}`)
L.push('')
L.push(`Verdict: ${verdict} — ${why}.`)
L.push(crossModel)
L.push(evidence)
L.push(qa)
L.push(findingsSummary)
L.push(...(await valueLines()))
L.push('')
if (!skipped.section) {
  L.push('Open items (SKIPPED.md): none parseable — add a `## Open items` section with `- [ ]`')
  L.push('  checkboxes for this to list them.')
} else if (!skipped.items.length) {
  L.push('Open items (SKIPPED.md): none — all boxes checked. ✅')
} else {
  L.push('Open items (SKIPPED.md):')
  for (const it of skipped.items) L.push(`  ${it.isNew ? '🆕' : '  '} [ ] ${it.text}`)
}
L.push('─'.repeat(63))
// NAME THE SOURCE. The reading is only as good as the transcript it came from, and the
// failure mode is silent: pointing at the wrong file yields a confident, wrong table.
// `agentSource` already reports session-vs-workflow; this adds which FILE and how stale.
const ageStr = sessionAgeMin < 1 ? 'just now' : sessionAgeMin < 60
  ? `${Math.round(sessionAgeMin)}m ago`
  : `${(sessionAgeMin / 60).toFixed(1)}h ago`
L.push(
  `  source: ${path.basename(sessionFile)} (last written ${ageStr})` +
    (SINCE !== null
      ? ` · scoped to entries since ${SINCE_RAW} (${skippedBefore} earlier entries excluded)`
      : ' · WHOLE SESSION — pass --since <run start ISO> to scope to one run')
)
// Only warn on zero agents AFTER the Workflow fallback has had its turn — a ship run
// legitimately finds none in the session transcript.
if (sessionAgeMin > 10 || agents.length === 0) {
  L.push('')
  L.push('  ⚠️  THIS READING IS PROBABLY WRONG — it may be measuring a different session.')
  if (agents.length === 0) L.push('      No subagents found in the session transcript OR a workflow run dir;')
  if (agents.length === 0) L.push('      a forge run always spawns at least one.')
  if (sessionAgeMin > 10) L.push(`      The transcript was last written ${ageStr}, not during this run.`)
  L.push(`      Looked in: ${projectDir(CWD)}`)
  L.push('      If CLAUDE_CONFIG_DIR is set, transcripts live under it, not ~/.claude.')
  L.push('      Re-run with --session <path-to-this-session.jsonl>, and do NOT report the')
  L.push('      numbers above as measured until it agrees.')
}
L.push('~ Best-effort measurement from the session transcript — approximate, informational')
L.push('  only, not for billing. Your provider\'s usage records are authoritative. No warranty.')
console.log(L.join('\n'))
