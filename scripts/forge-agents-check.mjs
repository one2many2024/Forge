#!/usr/bin/env node
// forge-agents-check.mjs — warn about user or project agents that share a name with a bundled
// Forge agent.
//
// Forge calls its bundled reviewers by their plugin-namespaced name, forge:<name>, so a user
// agent called e.g. `code-reviewer` no longer replaces Forge's. That is the point, but it can
// surprise someone who expected theirs to run, so every build and ship run starts with this
// check and says so, with the path.
//
// Usage:
//   node scripts/forge-agents-check.mjs        # run from the project root
//
// Looks in: $CLAUDE_CONFIG_DIR/agents (when set), ~/.claude/agents, and <cwd>/.claude/agents.
// An agent's name is its frontmatter `name:`, else its file name without `.md`.
//
// Output (stdout): one line per clash
//   ⚠️ forge: user agent <name> (<path>) has the same name as a bundled agent — Forge calls forge:<name>, so yours is not used by Forge
// or the single line `forge: no agent name clashes`.
//
// Dependency-free and ALWAYS exits 0: it is a warning, never a gate. An unreadable directory
// or agent file is reported on stderr and skipped; only a missing path is silent.

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const PLUGIN_AGENTS = join(dirname(fileURLToPath(import.meta.url)), '..', 'agents')

function warn(msg) {
  process.stderr.write(`forge-agents-check: ${msg}\n`)
}

// A path that is simply not there: the only stat/read error that stays silent.
const isMissing = (e) => Boolean(e) && (e.code === 'ENOENT' || e.code === 'ENOTDIR')

// The .md files directly inside `dir`; [] when the directory is absent, [] plus a stderr line
// when it exists but cannot be stat'ed or listed.
function mdFiles(dir) {
  let st
  try { st = statSync(dir) } catch (e) {
    if (!isMissing(e)) warn(`cannot stat ${dir} (${e.message}); skipped`)
    return []
  }
  if (!st.isDirectory()) {
    warn(`${dir} is not a directory; skipped`)
    return []
  }
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && d.name.toLowerCase().endsWith('.md'))
      .map((d) => join(dir, d.name))
  } catch (e) {
    warn(`cannot read ${dir} (${e.message}); skipped`)
    return []
  }
}

function agentName(file) {
  const stem = file.replace(/^.*[\\/]/, '').replace(/\.md$/i, '')
  let text = ''
  try {
    text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  } catch (e) {
    if (!isMissing(e)) warn(`cannot read ${file} (${e.message}); using its file name`)
    return stem
  }
  const fm = text.match(/^---\n([\s\S]*?)\n---/)
  const name = fm && fm[1].match(/^name:\s*["']?([^"'\n]+?)["']?\s*$/m)
  return name ? name[1] : stem
}

function userAgentDirs() {
  const dirs = []
  if (process.env.CLAUDE_CONFIG_DIR) dirs.push(join(process.env.CLAUDE_CONFIG_DIR, 'agents'))
  try { dirs.push(join(homedir(), '.claude', 'agents')) } catch (e) { warn(`no home directory (${e.message})`) }
  dirs.push(join(process.cwd(), '.claude', 'agents'))
  // CLAUDE_CONFIG_DIR may be ~/.claude itself: check each directory once.
  const seen = new Set()
  return dirs.filter((d) => {
    const key = process.platform === 'win32' ? resolve(d).toLowerCase() : resolve(d)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

function main() {
  const bundled = new Set(mdFiles(PLUGIN_AGENTS).map(agentName))
  if (bundled.size === 0) warn(`no bundled agents found in ${PLUGIN_AGENTS}`)
  const lines = []
  for (const dir of userAgentDirs()) {
    for (const file of mdFiles(dir)) {
      const name = agentName(file)
      if (bundled.has(name)) {
        lines.push(`⚠️ forge: user agent ${name} (${file}) has the same name as a bundled agent — Forge calls forge:${name}, so yours is not used by Forge`)
      }
    }
  }
  process.stdout.write(lines.length ? `${lines.join('\n')}\n` : 'forge: no agent name clashes\n')
}

try {
  main()
} catch (e) {
  warn(`error, check skipped: ${e && e.message ? e.message : e}`)
}
process.exitCode = 0
