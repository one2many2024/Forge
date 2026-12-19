// Protocol v2 (owner decision 2026-12-17) — where the benchmark's API keys come from.
//
// The arms' key comes only from FORGE_BENCH_ANTHROPIC_API_KEY and the grader's only from
// FORGE_BENCH_OPENAI_API_KEY, both set explicitly for the benchmark. Never from a `.env.local` (the
// 2026-12-17 run read AgenTeam's, against the standing rule), never from a helper that loads one, and
// never from a plain ANTHROPIC_API_KEY / OPENAI_API_KEY in the host environment. Inside a container the
// arms' key is exposed as ANTHROPIC_API_KEY (the name Claude Code expects), passed by name only.
//
// @mutation-verified (2026-12-17, Windows; each mutation applied alone, this file run, then restored and re-run: 0 fail)
// - keys.mjs keyEnvFor falling back to the plain in-container name (ANTHROPIC_API_KEY) on the host: 2 failed, "keyEnvFor maps ..." and "the docker client env takes the key from the benchmark variable only ...".
// - keys.mjs missingKeys accepting a host ANTHROPIC_API_KEY: 3 failed, "missingKeys names exactly what is absent ...", the no-plain-key scan and "the runner refuses to start ...".
// - run.mjs missing-key refusal disabled (`if (false) die(`): 1 failed, "the runner refuses to start, and names the variables ...".
// - env.mjs given a comment about loading keys from a local env file: 1 failed, "no bench code references .env.local ...".
// - container.mjs sessionExecArgs passing the grader key too: 1 failed, "keys go into containers by name only ...".
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ARM_KEY_VAR, GRADER_KEY_VAR, ARM_KEY_IN_CONTAINER, GRADER_KEY_IN_CONTAINER, missingKeys, keyEnvFor } from '../bench/lib/keys.mjs'
import { dockerClientEnv, sessionExecArgs, graderExecArgs, shExecArgs, authProbeArgs } from '../bench/lib/container.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const BENCH = path.join(ROOT, 'bench')
// Task material that is not bench code: the fixture app, frozen hidden and edge tests, results.
const NOT_BENCH_CODE = /[\\/](fixtures|hidden|edge|results|tasks)([\\/]|$)/

function benchCodeFiles(dir = BENCH, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (NOT_BENCH_CODE.test(p.slice(BENCH.length))) continue
    if (e.isDirectory()) benchCodeFiles(p, out)
    else if (/\.(mjs|cjs|js|ts|sh)$|Dockerfile$/.test(e.name)) out.push(p)
  }
  return out
}

test('v2 keys: the variable names are the benchmark-only ones', () => {
  assert.equal(ARM_KEY_VAR, 'FORGE_BENCH_ANTHROPIC_API_KEY')
  assert.equal(GRADER_KEY_VAR, 'FORGE_BENCH_OPENAI_API_KEY')
  assert.equal(ARM_KEY_IN_CONTAINER, 'ANTHROPIC_API_KEY', 'the name Claude Code expects, inside the container only')
  assert.notEqual(GRADER_KEY_IN_CONTAINER, 'OPENAI_API_KEY', 'the grader script reads its own benchmark name')
})

test('v2 keys: missingKeys names exactly what is absent; plain host keys do not count', () => {
  assert.deepEqual(missingKeys({}), [ARM_KEY_VAR, GRADER_KEY_VAR])
  assert.deepEqual(missingKeys({ ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o' }), [ARM_KEY_VAR, GRADER_KEY_VAR], 'plain names are never a source')
  assert.deepEqual(missingKeys({ [ARM_KEY_VAR]: 'a', [GRADER_KEY_VAR]: ' ' }), [GRADER_KEY_VAR], 'blank is missing')
  assert.deepEqual(missingKeys({ [ARM_KEY_VAR]: 'a' }, { grader: false }), [])
})

test('v2 keys: keyEnvFor maps the benchmark variable to the in-container name, and refuses without it', () => {
  assert.deepEqual(keyEnvFor('arm', { [ARM_KEY_VAR]: 'a1', ANTHROPIC_API_KEY: 'host' }), { [ARM_KEY_IN_CONTAINER]: 'a1' })
  assert.deepEqual(keyEnvFor('grader', { [GRADER_KEY_VAR]: 'g1', OPENAI_API_KEY: 'host' }), { [GRADER_KEY_IN_CONTAINER]: 'g1' })
  assert.throws(() => keyEnvFor('arm', { ANTHROPIC_API_KEY: 'host' }), new RegExp(ARM_KEY_VAR))
  assert.throws(() => keyEnvFor('grader', { OPENAI_API_KEY: 'host' }), new RegExp(GRADER_KEY_VAR))
  assert.throws(() => keyEnvFor('other', {}), /role/)
})

test('v2 keys: the docker client env takes the key from the benchmark variable only, one role at a time', () => {
  const src = { PATH: 'p', ANTHROPIC_API_KEY: 'host-a', OPENAI_API_KEY: 'host-o', [ARM_KEY_VAR]: 'bench-a', [GRADER_KEY_VAR]: 'bench-o' }
  const plain = dockerClientEnv(src)
  for (const k of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', ARM_KEY_VAR, GRADER_KEY_VAR]) assert.equal(plain[k], undefined, k)
  const arm = dockerClientEnv(src, { withKey: 'arm' })
  assert.equal(arm.ANTHROPIC_API_KEY, 'bench-a', 'the value is the benchmark key, never the host ANTHROPIC_API_KEY')
  assert.equal(arm[GRADER_KEY_IN_CONTAINER], undefined, 'no grader key in an arm session')
  const grader = dockerClientEnv(src, { withKey: 'grader' })
  assert.equal(grader[GRADER_KEY_IN_CONTAINER], 'bench-o')
  assert.equal(grader.ANTHROPIC_API_KEY, undefined, 'no arm key in the grader')
  assert.throws(() => dockerClientEnv({ PATH: 'p', ANTHROPIC_API_KEY: 'host-a' }, { withKey: 'arm' }), new RegExp(ARM_KEY_VAR))
  assert.throws(() => dockerClientEnv({ PATH: 'p' }, { withKey: true }), /role/, 'a bare `true` is not a role')
})

test('v2 keys: keys go into containers by name only; only the session or the grader call gets one', () => {
  const s = sessionExecArgs({ name: 'fb-1', arm: 'forge', claudeArgv: ['-p', 'x'], timeoutSec: 60 })
  assert.equal(s[s.indexOf(ARM_KEY_IN_CONTAINER) - 1], '-e')
  assert.ok(!s.some((x) => /=/.test(x) && x.startsWith(ARM_KEY_IN_CONTAINER)))
  const g = graderExecArgs({ name: 'fb-g', argv: ['node', 'x.mjs'] })
  assert.equal(g[g.indexOf(GRADER_KEY_IN_CONTAINER) - 1], '-e')
  assert.ok(!g.includes(ARM_KEY_IN_CONTAINER), 'the grader never gets the arms key')
  assert.ok(!s.includes(GRADER_KEY_IN_CONTAINER), 'an arm never gets the grader key')
  const sh = shExecArgs({ name: 'fb-1', cmd: 'npm test', timeoutSec: 9 })
  assert.ok(!sh.includes(ARM_KEY_IN_CONTAINER) && !sh.includes(GRADER_KEY_IN_CONTAINER))
  assert.ok(authProbeArgs('fb-a').includes(ARM_KEY_IN_CONTAINER))
})

test('v2 keys: no bench code references .env.local, a with-env-local helper, or reads a plain API key from the host env', () => {
  const files = benchCodeFiles()
  assert.ok(files.length > 10, `found ${files.length} bench code files`)
  const bad = []
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8')
    const rel = path.relative(ROOT, f)
    if (/\.env\.local|env[-_.]?local|withEnvLocal|dotenv/i.test(text)) bad.push(`${rel}: .env.local / with-env-local / dotenv`)
    // process.env.X, process.env['X'], env.X, source.X, src['X'] … for the plain names.
    if (/\b(process\.env|env|source|src|e)\s*(\.\s*|\[\s*['"`])(ANTHROPIC_API_KEY|OPENAI_API_KEY)\b/.test(text)) bad.push(`${rel}: reads a plain ANTHROPIC_API_KEY / OPENAI_API_KEY`)
    // ...or through a computed lookup of a constant holding a plain name.
    if (/\[\s*(KEY_NAME|ARM_KEY_IN_CONTAINER|GRADER_KEY_IN_CONTAINER)\s*\]/.test(text) && /(process\.env|source|env)\s*\[\s*(KEY_NAME|ARM_KEY_IN_CONTAINER)\s*\]/.test(text)) bad.push(`${rel}: reads the in-container key name from the host env`)
  }
  assert.deepEqual(bad, [])
})

test('v2 keys: the runner refuses to start, and names the variables, when the benchmark keys are missing', () => {
  const env = { PATH: process.env.PATH, Path: process.env.Path, SystemRoot: process.env.SystemRoot, ANTHROPIC_API_KEY: 'host', OPENAI_API_KEY: 'host' }
  const r = spawnSync(process.execPath, [path.join(BENCH, 'run.mjs'), '--tasks', 'ufo-287', '--arms', 'baseline', '--ceiling-usd', '5', '--babysitter-plugin', '.'], { env, encoding: 'utf8', timeout: 60_000 })
  assert.equal(r.status, 2, r.stderr)
  assert.match(r.stderr, new RegExp(ARM_KEY_VAR))
  assert.match(r.stderr, new RegExp(GRADER_KEY_VAR))
  const g = spawnSync(process.execPath, [path.join(BENCH, 'grade.mjs'), '--results', '.'], { env, encoding: 'utf8', timeout: 60_000 })
  assert.equal(g.status, 2, g.stderr)
  assert.match(g.stderr, new RegExp(GRADER_KEY_VAR))
})
