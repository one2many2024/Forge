// Fixture tests for scripts/forge-scope.sh: TOUCHES_UI (a diff flag) and the two repo
// signals HAS_RTL / HAS_I18N. Each case builds a throwaway git repo (base commit on
// `main`, work on branch `feat`) and runs the script exactly as the arc does.
//
// Portable: bash is spawned explicitly. On win32 Git Bash is resolved from
// `git --exec-path` (<git>/mingw64/libexec/git-core -> <git>/bin/bash.exe), never the
// System32 WSL bash.exe that a bare `bash` would find first.
//
// Test names start with "R1: " so tests/../.a5c/forge/evidence.json can select them.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPT = join(ROOT, 'scripts', 'forge-scope.sh').replace(/\\/g, '/')

function findBash() {
  if (process.platform === 'win32') {
    let exec = ''
    try { exec = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim() } catch { return null }
    const candidates = [
      resolve(exec, '..', '..', '..', 'bin', 'bash.exe'),
      resolve(exec, '..', '..', '..', 'usr', 'bin', 'bash.exe'),
    ]
    return candidates.find((c) => existsSync(c)) ?? null
  }
  const probe = spawnSync('bash', ['-c', 'exit 0'])
  return probe.status === 0 ? 'bash' : null
}
const BASH = findBash()
const SKIP = BASH ? false : 'bash not found (Git Bash on Windows, bash elsewhere)'

const cleanEnv = () => {
  const env = { ...process.env }
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k]
  return env
}

function git(dir, ...args) {
  return execFileSync(
    'git',
    ['-c', 'user.name=forge-test', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args],
    { cwd: dir, stdio: 'pipe', encoding: 'utf8', env: cleanEnv() },
  )
}

function put(dir, rel, content = '') {
  const abs = join(dir, rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, content)
}

// A repo whose base commit is on `main`; the working branch is `feat`.
function makeRepo(base = { 'README.md': '# fixture\n' }) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-scope-'))
  git(dir, 'init', '-q', '-b', 'main')
  for (const [rel, content] of Object.entries(base)) put(dir, rel, content)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'base')
  git(dir, 'checkout', '-q', '-b', 'feat')
  return dir
}

function commitAll(dir, msg = 'work') {
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', msg)
}

function runScope(dir) {
  const r = spawnSync(BASH, [SCRIPT, 'main'], { cwd: dir, encoding: 'utf8', env: cleanEnv() })
  const lines = (r.stdout || '').split(/\r?\n/)
  const flags = {}
  for (const l of lines) {
    const m = l.match(/^([A-Z_0-9]+)=(.*)$/)
    if (m) flags[m[1]] = m[2]
  }
  return { status: r.status, flags, stdout: r.stdout || '', stderr: r.stderr || '', lines }
}

// Build a fixture, let `setup` mutate it, run the script, always clean up.
function withRepo(setup, base) {
  const dir = makeRepo(base)
  try {
    setup(dir)
    return runScope(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ── TOUCHES_UI: the diff flag ────────────────────────────────────────────────
const UI_CASES = [
  ['S1 a component', { 'components/Button.tsx': 'export const B = () => null\n' }, '1'],
  ['S1b a nested components dir', { 'src/components/ui/Card.ts': 'export const c = 1\n' }, '1'],
  ['S2 an app page', { 'app/dashboard/page.tsx': 'export default function P() { return null }\n' }, '1'],
  ['S2b an app layout', { 'app/layout.jsx': 'export default function L() { return null }\n' }, '1'],
  ['S2c an app loading file', { 'app/x/loading.tsx': 'export default function L() { return null }\n' }, '1'],
  ['S2d an app error file', { 'app/x/error.tsx': 'export default function E() { return null }\n' }, '1'],
  ['S2e an app not-found file', { 'app/not-found.tsx': 'export default function N() { return null }\n' }, '1'],
  ['S3 a css file', { 'styles/globals.css': 'body { margin: 0 }\n' }, '1'],
  ['S3b a scss file', { 'src/a.scss': '.a { color: red }\n' }, '1'],
  ['S4 a tailwind config', { 'tailwind.config.ts': 'export default {}\n' }, '1'],
  ['S4b a tailwind config (js)', { 'tailwind.config.js': 'module.exports = {}\n' }, '1'],
  ['S4c any other tsx outside /api/', { 'src/widgets/Thing.tsx': 'export const T = () => null\n' }, '1'],
  ['S4d any jsx outside /api/', { 'src/widgets/Thing.jsx': 'export const T = () => null\n' }, '1'],
  ['S5 only an api route handler', { 'app/api/users/route.ts': 'export async function GET() {}\n' }, '0'],
  ['S6 only docs', { 'README.md': '# changed\n', 'docs/x.md': 'text\n' }, '0'],
  ['S7 only a tsx under /api/', { 'app/api/x/thing.tsx': 'export const t = 1\n' }, '0'],
  ['S7b only plain ts logic', { 'src/lib/math.ts': 'export const a = 1\n' }, '0'],
]
for (const [name, files, want] of UI_CASES) {
  test(`R1: ${name} => TOUCHES_UI=${want}`, { skip: SKIP }, () => {
    const r = withRepo((dir) => {
      for (const [rel, c] of Object.entries(files)) put(dir, rel, c)
      commitAll(dir)
    })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.flags.TOUCHES_UI, want)
  })
}

test('R1: S8 an untracked component => TOUCHES_UI=1', { skip: SKIP }, () => {
  const r = withRepo((dir) => put(dir, 'components/New.tsx', 'export const N = () => null\n'))
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.flags.TOUCHES_UI, '1')
})

test('R1: S9 a staged-only css change => TOUCHES_UI=1', { skip: SKIP }, () => {
  const r = withRepo((dir) => {
    put(dir, 'a.css', '.a { color: red }\n')
    git(dir, 'add', 'a.css')
  })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.flags.TOUCHES_UI, '1')
})

test('R1: S10 a committed rename of a tsx file => TOUCHES_UI=1', { skip: SKIP }, () => {
  const r = withRepo(
    (dir) => {
      mkdirSync(join(dir, 'src'), { recursive: true })
      git(dir, 'mv', 'old.tsx', 'src/new.tsx')
      git(dir, 'commit', '-q', '-m', 'rename')
    },
    { 'README.md': '# fixture\n', 'old.tsx': 'export const o = () => null\n' },
  )
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.flags.TOUCHES_UI, '1')
})

test('R1: an empty diff still prints the signals and TOUCHES_UI=0', { skip: SKIP }, () => {
  const r = withRepo(() => {})
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.flags.TOUCHES_UI, '0')
  assert.equal(r.flags.HAS_RTL, '0')
  assert.equal(r.flags.HAS_I18N, '0')
})

// ── HAS_RTL: a repo signal ───────────────────────────────────────────────────
const RTL_CASES = [
  ['S11 dir="rtl" in markup', { 'app/layout.tsx': 'export default () => <html lang="he" dir="rtl"><body /></html>\n' }],
  ['S11b dir={\'rtl\'} in JSX', { 'src/Shell.tsx': "export const S = () => <div dir={'rtl'} />\n" }],
  ['S12 dir: \'rtl\' in a config object', { 'src/x.ts': "export const cfg = { dir: 'rtl' }\n" }],
  ['S13 an he locale configured', { 'i18n/routing.ts': "export const routing = { locales: ['en', 'he'], defaultLocale: 'en' }\n" }],
  ['S13b a tracked locale file messages/ar.json', { 'messages/ar.json': '{}\n' }],
  ['S14 a Tailwind rtl: variant', { 'src/Card.tsx': 'export const C = () => <div className="rtl:ms-2 p-2" />\n' }],
]
for (const [name, files] of RTL_CASES) {
  test(`R1: ${name} => HAS_RTL=1`, { skip: SKIP }, () => {
    const r = withRepo((dir) => {
      for (const [rel, c] of Object.entries(files)) put(dir, rel, c)
      commitAll(dir)
    })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.flags.HAS_RTL, '1')
  })
}

test('R1: S15 a plain repo => HAS_RTL=0 and HAS_I18N=0', { skip: SKIP }, () => {
  const r = withRepo((dir) => {
    put(dir, 'src/index.ts', 'export const a = 1\n')
    put(dir, 'package.json', '{"name":"x","dependencies":{"react":"19.0.0"}}\n')
    commitAll(dir)
  })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.flags.HAS_RTL, '0')
  assert.equal(r.flags.HAS_I18N, '0')
})

test('R1: a locale mentioned without being an RTL one (en/fr/de) => HAS_RTL=0', { skip: SKIP }, () => {
  const r = withRepo((dir) => {
    put(dir, 'i18n/routing.ts', "export const routing = { locales: ['en', 'fr', 'de'] }\n")
    commitAll(dir)
  })
  assert.equal(r.flags.HAS_RTL, '0')
})

// ── HAS_I18N: a repo signal ──────────────────────────────────────────────────
const I18N_PKGS = [
  ['S16 next-intl in dependencies', '{"dependencies":{"next-intl":"^3.0.0"}}'],
  ['S16b @lingui/core in devDependencies', '{"devDependencies":{"@lingui/core":"^4.0.0"}}'],
  ['S16c react-intl in dependencies', '{"dependencies":{"react-intl":"^6.0.0"}}'],
  ['S16d i18next in dependencies', '{"dependencies":{"i18next":"^23.0.0"}}'],
  ['S16e react-i18next in dependencies', '{"dependencies":{"react-i18next":"^14.0.0"}}'],
]
for (const [name, pkg] of I18N_PKGS) {
  test(`R1: ${name} => HAS_I18N=1`, { skip: SKIP }, () => {
    const r = withRepo((dir) => {
      put(dir, 'package.json', pkg + '\n')
      commitAll(dir)
    })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.flags.HAS_I18N, '1')
  })
}

for (const [name, rel] of [
  ['S17 a tracked locales/ directory', 'locales/en.json'],
  ['S17b a tracked messages/ directory', 'messages/en.json'],
]) {
  test(`R1: ${name} => HAS_I18N=1`, { skip: SKIP }, () => {
    const r = withRepo((dir) => {
      put(dir, rel, '{}\n')
      commitAll(dir)
    })
    assert.equal(r.flags.HAS_I18N, '1')
    assert.equal(r.flags.HAS_RTL, '0', 'an English locale file is not an RTL signal')
  })
}

// ── tracked files only, never node_modules, never prose/tests/fixtures ───────
test('R1: S18 strings inside node_modules never flip a signal, even when force-tracked', { skip: SKIP }, () => {
  const r = withRepo((dir) => {
    put(dir, '.gitignore', 'node_modules\n')
    put(dir, 'node_modules/x/index.js', 'module.exports = "<div dir=\\"rtl\\" />"\nconst a = { dir: \'rtl\' }\n')
    put(dir, 'node_modules/x/package.json', '{"dependencies":{"next-intl":"1.0.0"}}\n')
    put(dir, 'node_modules/y/locales/he.json', '{}\n')
    git(dir, 'add', '-f', 'node_modules')
    commitAll(dir)
  })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.flags.HAS_RTL, '0')
  assert.equal(r.flags.HAS_I18N, '0')
})

test('R1: an ignored, untracked node_modules never flips a signal either', { skip: SKIP }, () => {
  const r = withRepo((dir) => {
    put(dir, '.gitignore', 'node_modules\n')
    put(dir, 'node_modules/x/index.js', "const a = { dir: 'rtl' }\n")
    commitAll(dir)
  })
  assert.equal(r.flags.HAS_RTL, '0')
  assert.equal(r.flags.HAS_I18N, '0')
})

test('R1: an untracked file with dir="rtl" does not flip HAS_RTL (tracked files only)', { skip: SKIP }, () => {
  const r = withRepo((dir) => put(dir, 'src/Untracked.tsx', 'export const U = () => <div dir="rtl" />\n'))
  assert.equal(r.flags.HAS_RTL, '0')
})

test('R1: S19 dir="rtl" only in docs, tests, fixtures and stories => HAS_RTL=0', { skip: SKIP }, () => {
  const r = withRepo((dir) => {
    const marker = 'export const X = () => <div dir="rtl" className="rtl:ms-2" />\n'
    put(dir, 'NOTES.md', 'We use dir="rtl" and rtl:ms-2 here.\n')
    put(dir, 'tests/a.test.tsx', marker)
    put(dir, 'fixtures/b.tsx', marker)
    put(dir, 'src/Button.stories.tsx', marker)
    commitAll(dir)
  })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.flags.HAS_RTL, '0')
})

// ── .a5c/forge.json override ─────────────────────────────────────────────────
const RTL_MARKUP = { 'app/layout.tsx': 'export default () => <html dir="rtl"><body /></html>\n' }

function withForgeJson(json, files = {}) {
  return withRepo((dir) => {
    for (const [rel, c] of Object.entries(files)) put(dir, rel, c)
    commitAll(dir)
    put(dir, '.a5c/forge.json', json)
  })
}

test('R1: S20 {"ui":{"rtl":false}} overrides RTL markers to HAS_RTL=0', { skip: SKIP }, () => {
  const r = withForgeJson('{"ui":{"rtl":false}}', RTL_MARKUP)
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.flags.HAS_RTL, '0')
})

test('R1: S20b a plain repo with {"ui":{"rtl":true,"i18n":true}} gives 1 and 1', { skip: SKIP }, () => {
  const r = withForgeJson('{"ui":{"rtl":true,"i18n":true}}', { 'src/a.ts': 'export const a = 1\n' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.flags.HAS_RTL, '1')
  assert.equal(r.flags.HAS_I18N, '1')
})

test('R1: S20c {"ui":{"i18n":false}} overrides a detected i18n dependency', { skip: SKIP }, () => {
  const r = withForgeJson('{"ui":{"i18n":false}}', { 'package.json': '{"dependencies":{"next-intl":"3.0.0"}}\n' })
  assert.equal(r.flags.HAS_I18N, '0')
})

test('R1: S20d a non-boolean value ("yes") is ignored: detection decides', { skip: SKIP }, () => {
  const withMarkers = withForgeJson('{"ui":{"rtl":"yes"}}', RTL_MARKUP)
  assert.equal(withMarkers.status, 0, withMarkers.stderr)
  assert.equal(withMarkers.flags.HAS_RTL, '1')
  const plain = withForgeJson('{"ui":{"rtl":"yes"}}', { 'src/a.ts': 'export const a = 1\n' })
  assert.equal(plain.flags.HAS_RTL, '0')
})

test('R1: S20e overriding one signal leaves the other to detection', { skip: SKIP }, () => {
  const r = withForgeJson('{"ui":{"i18n":true}}', RTL_MARKUP)
  assert.equal(r.flags.HAS_I18N, '1')
  assert.equal(r.flags.HAS_RTL, '1')
})

test('R1: S20f a forge.json without a ui key (acceptanceGlob only) changes nothing', { skip: SKIP }, () => {
  const r = withForgeJson('{"acceptanceGlob":"tests/**"}', RTL_MARKUP)
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.flags.HAS_RTL, '1')
})

test('R1: S21 an invalid forge.json falls back to detection with one stderr warning and exit 0', { skip: SKIP }, () => {
  const r = withForgeJson('{ not json', RTL_MARKUP)
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.flags.HAS_RTL, '1', 'detection still decides')
  assert.match(r.stderr, /forge-scope: \.a5c\/forge\.json unreadable/)
  assert.equal(r.stderr.split('\n').filter((l) => /forge\.json unreadable/.test(l)).length, 1)
})

// ── Forge itself, and the output contract ────────────────────────────────────
test('R1: S22 the script run at the Forge root reports HAS_RTL=0 and HAS_I18N=0', { skip: SKIP }, () => {
  const r = runScope(ROOT)
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.flags.HAS_RTL, '0', 'Forge ships regexes and prose about RTL; they must not count')
  assert.equal(r.flags.HAS_I18N, '0')
})

test('R1: S23 output order is the five TOUCHES flags, the two signals, then the file list', { skip: SKIP }, () => {
  const r = withRepo((dir) => {
    put(dir, 'components/A.tsx', 'export const A = () => null\n')
    commitAll(dir)
  })
  assert.equal(r.status, 0, r.stderr)
  const keys = r.lines.filter((l) => /^[A-Z_0-9]+=/.test(l)).map((l) => l.split('=')[0])
  assert.deepEqual(keys, [
    'BASE', 'FILES', 'TOUCHES_DB', 'TOUCHES_API', 'TOUCHES_AUTH', 'TOUCHES_PERF', 'TOUCHES_UI', 'HAS_RTL', 'HAS_I18N',
  ])
  const sep = r.lines.indexOf('--- changed files ---')
  assert.ok(sep > r.lines.findIndex((l) => l.startsWith('HAS_I18N=')), 'the separator comes after HAS_I18N')
  assert.ok(r.lines.slice(sep + 1).includes('components/A.tsx'))
})

test('R1: the existing flags are unchanged by the new ones (api route => TOUCHES_API=1, TOUCHES_UI=0)', { skip: SKIP }, () => {
  const r = withRepo((dir) => {
    put(dir, 'app/api/users/route.ts', 'export async function GET() {}\n')
    commitAll(dir)
  })
  assert.equal(r.flags.TOUCHES_API, '1')
  assert.equal(r.flags.TOUCHES_UI, '0')
})
