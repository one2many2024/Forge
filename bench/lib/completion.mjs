// Did a run finish? (PROTOCOL v2 §2.) Decided positively from the run's own records, never from an exit
// code. Pure except workflowStates (reads the run's config dir).
//
// Forge: /forge:ship runs its arc as a background Workflow. Claude Code writes that Workflow's state to
// <CLAUDE_CONFIG_DIR>/projects/<project>/<session>/workflows/<runId>.json with `status`, `result` and
// `error`. A Forge run is completed only when every forge-ship Workflow of the run has status
// "completed" and the last one returned Forge's own result object with `bench: true` (bench mode).
// The 2026-12-17 runs show the failure this guards against: the main loop reported subtype "success"
// while the Workflow had been killed ("Error: Workflow aborted") by the 10-minute background ceiling.
// Forge's own ceilings (MAX_AGENTS / MAX_BUDGET) end the arc by Forge's design: still completed, and
// recorded as `forgeCapped`.
//
// Both arms: a run cut by the total-budget ceiling, by the time limit, or without a session result is
// unfinished. Unfinished runs are recorded and never scored.
import fs from 'node:fs'
import path from 'node:path'

const FORGE_SCRIPT_RE = /[\\/]workflows[\\/]forge-auto\.js$/

export function workflowStates(configDir) {
  const out = []
  const projects = path.join(configDir, 'projects')
  if (!fs.existsSync(projects)) return out
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) walk(p)
      else if (path.basename(d) === 'workflows' && e.name.endsWith('.json')) {
        let j
        try { j = JSON.parse(fs.readFileSync(p, 'utf8')) } catch { out.push({ file: p, status: 'unreadable', result: null }); continue }
        const { script, ...rest } = j
        out.push({ file: p, ...rest })
      }
    }
  }
  walk(projects)
  return out.sort((a, b) => String(a.timestamp || '').localeCompare(String(b.timestamp || '')))
}

const isForgeShip = (s) => s && (s.workflowName === 'forge-ship' || FORGE_SCRIPT_RE.test(String(s.scriptPath || '')))

// forgeCompletion(states) -> { completed, reason, forgeCapped }
export function forgeCompletion(states) {
  const mine = (states || []).filter(isForgeShip)
  if (!mine.length) return { completed: false, reason: 'no forge-ship workflow state was written', forgeCapped: null }
  const notDone = mine.find((s) => s.status !== 'completed')
  if (notDone) return { completed: false, reason: `forge-ship workflow ${notDone.runId || '?'} ${notDone.status || 'without status'}${notDone.error ? ` (${String(notDone.error).slice(0, 120)})` : ''}`, forgeCapped: null }
  const last = mine[mine.length - 1]
  if (!last.result || typeof last.result !== 'object') return { completed: false, reason: `forge-ship workflow ${last.runId || '?'} completed with no result`, forgeCapped: null }
  if (last.result.bench !== true) return { completed: false, reason: `forge-ship workflow ${last.runId || '?'} did not run in bench mode`, forgeCapped: null }
  return { completed: true, reason: 'forge-ship workflow completed', forgeCapped: last.result.aborted ? String(last.result.cappedReason || 'Forge ceiling') : null }
}

// runStatus({ arm, session, states, ceilingHit, timedOut }) -> { status: 'completed' | 'unfinished', reason, forgeCapped }
export function runStatus({ arm, session, states = [], ceilingHit = false, timedOut = false }) {
  const un = (reason) => ({ status: 'unfinished', reason, forgeCapped: null })
  if (ceilingHit) return un('cut by the total-budget ceiling (runaway guard)')
  if (timedOut) return un('cut by the session time limit')
  if (!session || typeof session !== 'object') return un('no session result')
  if (session.is_error || session.subtype !== 'success') return un(`session ended with ${session.subtype || 'an error'}`)
  if (arm === 'baseline') return { status: 'completed', reason: 'session completed', forgeCapped: null }
  const c = forgeCompletion(states)
  return c.completed ? { status: 'completed', reason: c.reason, forgeCapped: c.forgeCapped } : un(c.reason)
}

export const isScored = (line) => !!line && line.status === 'completed' && !line.excluded
