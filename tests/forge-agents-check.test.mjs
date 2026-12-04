// scripts/forge-agents-check.mjs (decision D6c): at the start of every build/ship run it warns
// about each user or project agent that has the same name as a bundled Forge agent, because
// Forge calls its agents as forge:<name> and a same-named user agent is therefore not used.
//
// Contract under test (black box, real script, fixture HOME / CLAUDE_CONFIG_DIR / project):
//   - bundled names come from the plugin's agents/ directory;
//   - user agent dirs: $CLAUDE_CONFIG_DIR/agents (when set) and ~/.claude/agents;
//     project agent dir: <cwd>/.claude/agents;
//   - one line per clash:
//       ⚠️ forge: user agent <name> (<path>) has the same name as a bundled agent — Forge calls forge:<name>, so yours is not used by Forge
//   - otherwise the single line `forge: no agent name clashes`;
//   - dependency-free and ALWAYS exits 0.
//
// Test names start with "R14: " so evidence.json can select them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(ROOT, 'scripts', 'forge-agents-check.mjs')
// A bundled agent that has existed since 0.1, so the fixtures do not depend on this branch's additions.
const BUNDLED = 'code-reviewer'
const AGENT_MD = (n) => `---\nname: ${n}\ndescription: fixture\ntools: Read\n---\nbody\n`

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'forge-agents-check-'))
  const home = join(dir, 'home')
  const project = join(dir, 'project')
  const config = join(dir, 'config')
  for (const d of [home, project, config]) mkdirSync(d, { recursive: true })
  return { dir, home, project, config, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function putAgent(base, name, rel = ['agents']) {
  const d = join(base, ...rel)
  mkdirSync(d, { recursive: true })
  const file = join(d, `${name}.md`)
  writeFileSync(file, AGENT_MD(name))
  return file
}

function run({ home, project, config }, extraEnv = {}) {
  const env = { ...process.env, HOME: home, USERPROFILE: home, ...extraEnv }
  delete env.HOMEDRIVE
  delete env.HOMEPATH
  if (config) env.CLAUDE_CONFIG_DIR = config
  else delete env.CLAUDE_CONFIG_DIR
  const r = spawnSync(process.execPath, [SCRIPT], { cwd: project, env, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '', out: `${r.stdout || ''}${r.stderr || ''}` }
}

const norm = (s) => s.replace(/\\/g, '/').toLowerCase()
const clashLine = (out, name) => out.split(/\r?\n/).find((l) => l.startsWith('⚠️ forge:') && l.includes(` ${name} (`))

function assertClash(r, name, fileUnderFixture, fx) {
  assert.equal(r.status, 0, 'exit 0 even when there is a clash')
  const line = clashLine(r.out, name)
  assert.ok(line, `a ⚠️ line for ${name} in:\n${r.out}`)
  assert.match(line, new RegExp(`has the same name as a bundled agent — Forge calls forge:${name}, so yours is not used by Forge$`))
  const path = norm(line)
  assert.ok(path.includes(norm(basename(fx.dir))), 'the line carries the clashing file path (fixture root)')
  assert.ok(path.includes(norm(fileUnderFixture)), `the line names ${fileUnderFixture}`)
}

test('R14: forge-agents-check.mjs exists and is dependency-free (node: builtins only)', () => {
  assert.ok(existsSync(SCRIPT), 'scripts/forge-agents-check.mjs exists')
  const src = readFileSync(SCRIPT, 'utf8')
  const specs = [...src.matchAll(/(?:from\s+|import\s*\(\s*|require\(\s*)['"]([^'"]+)['"]/g)].map((m) => m[1])
  for (const s of specs) assert.ok(s.startsWith('node:') || /^(fs|path|os|url)$/.test(s), `non-builtin import: ${s}`)
})

test('R14: a clash in ~/.claude/agents is reported with its path', () => {
  const fx = fixture()
  try {
    putAgent(fx.home, BUNDLED, ['.claude', 'agents'])
    const r = run(fx)
    assertClash(r, BUNDLED, `.claude/agents/${BUNDLED}.md`, fx)
    assert.ok(!/no agent name clashes/.test(r.out))
  } finally { fx.cleanup() }
})

test('R14: a clash in the project .claude/agents is reported with its path', () => {
  const fx = fixture()
  try {
    putAgent(fx.project, BUNDLED, ['.claude', 'agents'])
    const r = run({ home: fx.home, project: fx.project })
    assertClash(r, BUNDLED, `.claude/agents/${BUNDLED}.md`, fx)
  } finally { fx.cleanup() }
})

test('R14: CLAUDE_CONFIG_DIR/agents is checked when set (and only then)', () => {
  const fx = fixture()
  try {
    putAgent(fx.config, BUNDLED, ['agents'])
    const set = run({ home: fx.home, project: fx.project, config: fx.config })
    assertClash(set, BUNDLED, `agents/${BUNDLED}.md`, fx)
    assert.ok(norm(clashLine(set.out, BUNDLED)).includes(norm(basename(fx.config))), 'path points into the config dir')
    const unset = run({ home: fx.home, project: fx.project })
    assert.equal(unset.status, 0)
    assert.ok(!clashLine(unset.out, BUNDLED), 'not reported when CLAUDE_CONFIG_DIR is unset and the file is elsewhere')
  } finally { fx.cleanup() }
})

test('R14: ~/.claude/agents is still checked when CLAUDE_CONFIG_DIR is also set', () => {
  const fx = fixture()
  try {
    putAgent(fx.home, BUNDLED, ['.claude', 'agents'])
    const r = run({ home: fx.home, project: fx.project, config: fx.config })
    assertClash(r, BUNDLED, `.claude/agents/${BUNDLED}.md`, fx)
  } finally { fx.cleanup() }
})

test('R14: no clash prints the single no-clash line and exits 0', () => {
  const fx = fixture()
  try {
    putAgent(fx.home, 'my-own-helper', ['.claude', 'agents'])
    putAgent(fx.project, 'another-helper', ['.claude', 'agents'])
    const r = run({ home: fx.home, project: fx.project, config: fx.config })
    assert.equal(r.status, 0)
    assert.match(r.out, /^forge: no agent name clashes$/m)
    assert.ok(!r.out.includes('⚠️'), 'no warning when no name clashes')
  } finally { fx.cleanup() }
})

test('R14: missing agent directories are not an error (exit 0, no-clash line)', () => {
  const fx = fixture()
  try {
    const r = run({ home: fx.home, project: fx.project })
    assert.equal(r.status, 0)
    assert.match(r.out, /forge: no agent name clashes/)
  } finally { fx.cleanup() }
})

test('R14: an unreadable agents path (a file where a directory is expected) still exits 0', () => {
  const fx = fixture()
  try {
    mkdirSync(join(fx.home, '.claude'), { recursive: true })
    writeFileSync(join(fx.home, '.claude', 'agents'), 'not a directory')
    const r = run({ home: fx.home, project: fx.project })
    assert.equal(r.status, 0, r.stderr)
  } finally { fx.cleanup() }
})

test('R14: every clash gets its own line (two names in two places => two warnings)', () => {
  const fx = fixture()
  try {
    putAgent(fx.home, BUNDLED, ['.claude', 'agents'])
    putAgent(fx.project, 'security-reviewer', ['.claude', 'agents'])
    const r = run({ home: fx.home, project: fx.project })
    assert.equal(r.status, 0)
    assert.ok(clashLine(r.out, BUNDLED), 'code-reviewer clash')
    assert.ok(clashLine(r.out, 'security-reviewer'), 'security-reviewer clash')
    assert.equal(r.out.split(/\r?\n/).filter((l) => l.startsWith('⚠️ forge:')).length, 2)
    assert.ok(!/no agent name clashes/.test(r.out))
  } finally { fx.cleanup() }
})

test('R14: only a name match counts (a longer or different file name is not a clash)', () => {
  const fx = fixture()
  try {
    putAgent(fx.home, `${BUNDLED}-extra`, ['.claude', 'agents'])
    const r = run({ home: fx.home, project: fx.project })
    assert.equal(r.status, 0)
    assert.match(r.out, /forge: no agent name clashes/)
  } finally { fx.cleanup() }
})

test('R14: the check runs with a bare environment and still exits 0', () => {
  const fx = fixture()
  try {
    const r = spawnSync(process.execPath, [SCRIPT], { cwd: fx.project, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot }, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  } finally { fx.cleanup() }
})
