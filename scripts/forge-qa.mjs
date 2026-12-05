#!/usr/bin/env node
// forge-qa.mjs — Preview QA's CLI: config, resolve, routes, run, refute, verify-head, open-items, table.
//
// Preview QA checks the PR's deployed preview in a real browser, after the branch is pushed.
// This file holds the deterministic parts the arc's agents only forward: it reads the `qa`
// block of .a5c/forge.json, and resolves WHICH preview to test, bound to the PR head SHA.
//
// Usage (every subcommand also takes --cwd <dir>):
//   node scripts/forge-qa.mjs config
//   node scripts/forge-qa.mjs resolve     [--sha <40hex>] [--branch <b>]
//   node scripts/forge-qa.mjs routes      --base <ref> [--out <file>]
//   node scripts/forge-qa.mjs run         --url <url> --routes-file <file> [--sha <sha>] [--source <s>] [--branch <b>]
//   node scripts/forge-qa.mjs refute      --phase verify --id <findingId> --reason <text>
//                                         --evidence <file:line | URL | screenshot path> --votes <k>/<n>
//   node scripts/forge-qa.mjs refute      --phase verify --input <file.json> [--id <id>] [--votes <k>/<n>]
//   node scripts/forge-qa.mjs verify-head --tested <sha> [--branch <b>]
//   node scripts/forge-qa.mjs open-items  [--skipped SKIPPED.md]
//   node scripts/forge-qa.mjs table       [--branch <b>]
//
// refute --input reads { id, reason, evidence, votes } from a JSON file, so text a skeptic wrote
// from page content never passes through a shell (the agent writes the file with its file-write
// tool). The file must be under the OS tmpdir or the repo's .a5c/ (the arc uses
// .a5c/forge/qa.refute.<id>.json) and is deleted once read, so it is never committed. --id /
// --votes on argv are optional and must then equal the file's. The flag form stays for back-compat.
//
// Each prints ONE JSON line on stdout, except table (Markdown for the build sign-off, always exit 0).
// config, resolve, routes, run and open-items always exit 0: they
// report, they never block. refute exits 0 recorded / 2 rejected; verify-head exits 0 ok /
// 1 not ok / 2 bad args; an unknown subcommand exits 2.
//   config  → { enabled, qa: <normalised config>, warnings: [str] }
//   resolve → { url, sha, source: "deployment" | "template+probe", origin, deploymentId? }
//             or { skipped: true, sha, reason, detail? }. Every skip of an ENABLED config, the
//             unexpected-error path included, writes .a5c/forge/qa.result.json (status
//             "skipped") so evidence never reads a stale "ran" result as a pass. If that write
//             fails the stale file is removed and the reason says "result file not written".
//
// SHA binding: a successful GitHub deployment for the head SHA wins, and QA runs on that
// deployment's own environment_url (https, or http only for localhost / 127.0.0.1), and only
// deployments and statuses created by qa.deploymentCreators (default ["vercel[bot]"]) count:
// any app with deployments:write could otherwise post a status pointing the bypass secret at
// its own host. GitHub showing no ready deployment for the head SHA before the deadline falls
// through to the template. The previewUrl template (a branch alias) is used only when
// GitHub cannot confirm a deployment AND qa.shaProbe reports the head SHA. Neither → skipped
// "cannot confirm preview is built from <sha7>". Never a pass.
//
// VERCEL_AUTOMATION_BYPASS_SECRET is read from the environment only, inside main. No flag reads
// it. The probe sends it only to the template's own origin, with redirects not followed, and
// every string this script prints or writes goes through the scrubber first.
//
// Modules: forge-qa-config.mjs (config, slugs, template, scrubber), forge-qa-resolve.mjs
// (deployments, probe, resolvePreview), forge-qa-routes.mjs (route derivation), forge-qa-run.mjs
// + forge-qa-collect.mjs (the Playwright run and the origin-scoped bypass), forge-qa-findings.mjs
// (result contract, signatures, refutations), forge-qa-head.mjs (refute, verify-head) and
// forge-qa-evidence.mjs (the `qa` evidence type, the PR/summary QA lines, open-items). This
// file re-exports their public surface, so callers and tests import everything from forge-qa.mjs.
//
// Dependency-free. Importing this file never runs main (isEntryPoint), so tests import the
// pure functions and pass fake gh/fetch/clock/sleep.


import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { makeScrubber, readQaConfig, scrubDeep } from './forge-qa-config.mjs'
import { RESOLVE_FILE, RESULT_FILE, skippedResult } from './forge-qa-findings.mjs'
import { cmdOpenItems, cmdTable } from './forge-qa-evidence.mjs'
import { cmdRefute, cmdVerifyHead } from './forge-qa-head.mjs'
import { resolvePreview, skip } from './forge-qa-resolve.mjs'
import { cmdRoutes } from './forge-qa-routes.mjs'
import { cmdRun, emitRunSkip } from './forge-qa-run.mjs'

export {
  VIEWPORT_NAMES, DEFAULT_DEPLOYMENT_CREATORS, readQaConfig, vercelBranchSlug, prSlug, routeSlug, expandTemplate,
  makeScrubber, scrubDeep,
} from './forge-qa-config.mjs'
export { environmentMatches, usableWebUrl, pickDeployment, probeSha, resolvePreview } from './forge-qa-resolve.mjs'
export {
  RESULT_FILE, RESOLVE_FILE, normaliseMessage, findingSignature, isFindingFailing, rowStatus, countFindings, skippedResult,
  parseVotes, validateEvidenceRef, applyRefutation, carryRefutations,
} from './forge-qa-findings.mjs'
export { qaAllowlist, isAllowlisted, verifyHead } from './forge-qa-head.mjs'
export { loadQa, gradeQaProof, qaPrItems, refutedQaLines, qaSummaryLine, addOpenItem, qaTable } from './forge-qa-evidence.mjs'
export { pageFileToRoute, deriveRoutes, parseNameStatus } from './forge-qa-routes.mjs'
export { VIEWPORTS, sameOrigin, makeBypassHandler, contextOptions, runQa } from './forge-qa-run.mjs'

function parseFlags(args) {
  const flags = {}
  for (let i = 0; i < args.length; i++) {
    const m = args[i].match(/^--([a-z-]+)$/)
    if (m && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) flags[m[1]] = args[++i]
    else if (m) flags[m[1]] = true
  }
  return flags
}

function readForgeJson(cwd) {
  try { return JSON.parse(readFileSync(path.join(cwd, '.a5c', 'forge.json'), 'utf8')) } catch { return undefined }
}

function realGit(cwd) {
  return (args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8', shell: false })
    return { code: r.status ?? 1, stdout: r.stdout ?? '' }
  }
}

function realGh(cwd) {
  return (args) => new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    let child
    try { child = spawn('gh', args, { cwd, shell: false, stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) {
      resolve({ code: 127, stdout: '', stderr: String(e?.message ?? e) })
      return
    }
    child.stdout.on('data', (d) => { stdout += d })
    child.stderr.on('data', (d) => { stderr += d })
    child.on('error', (e) => resolve({ code: 127, stdout, stderr: String(e?.message ?? e) }))
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
  })
}

// A flag given without a value parses as `true`; treat anything but a non-empty string as absent.
const strFlag = (v) => (typeof v === 'string' && v ? v : null)
const gitLine = (git, args) => { const r = git(args); return r.code === 0 ? r.stdout.trim() || null : null }

// Emits a skip. When QA is enabled it ALWAYS writes the skipped qa.result.json first, with the
// detail folded into the reason; a failed write is named in the emitted reason.
function emitSkip(io, cfg, { branch, result }) {
  let reason = result.detail ? `${result.reason} (${result.detail})` : result.reason
  if (cfg.enabled) {
    const prior = io.readJson(RESULT_FILE)
    const failed = io.writeJson(RESULT_FILE, skippedResult({ branch, sha: result.sha, reason, qa: cfg.qa, refutations: prior?.refutations }))
    if (failed) reason += `; result file not written: ${failed}`
  }
  return io.emit({ ...result, reason })
}

async function cmdResolve(flags, cfg, io) {
  const head = strFlag(flags.sha) ?? gitLine(io.git, ['rev-parse', 'HEAD'])
  if (!cfg.enabled) return emitSkip(io, cfg, { branch: null, result: skip(head, 'not configured') })
  const branch = strFlag(flags.branch) ?? gitLine(io.git, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const result = await resolvePreview({ cfg: cfg.qa, sha: head, branch, secret: io.secret }, io)
  if (result.skipped) return emitSkip(io, cfg, { branch, result })
  // The binding `run` checks: the origin and sha resolve confirmed. A failed write removes any
  // stale record (writeJson) and is a skip: a confirmed url without its record would reach run
  // unbound, where only the usableWebUrl rule applies.
  const record = { schema: 1, url: result.url, origin: result.origin, sha: result.sha, source: result.source, generatedAt: new Date(io.now()).toISOString() }
  const failed = io.writeJson(RESOLVE_FILE, record)
  if (failed) return emitSkip(io, cfg, { branch, result: skip(result.sha, `could not record the resolved preview in ${RESOLVE_FILE} (${failed})`) })
  return io.emit(result)
}

const USAGE = 'usage: node scripts/forge-qa.mjs <config|resolve|routes|run|refute|verify-head|open-items|table> [--cwd <dir>] [flags]'

// refute's arguments: the flags, or { id, reason, evidence, votes } from --input <file.json>.
// → { args } | { problem }. The file must resolve (symlinks followed) under the OS tmpdir or
// <cwd>/.a5c/, be at most 64 KiB, and is removed once read. argv --id / --votes must match it.
const MAX_INPUT_BYTES = 64 * 1024
function refuteArgs(flags, cwd, tmpdir) {
  const pick = (k) => strFlag(flags[k])
  const file = pick('input')
  if (!file) return { args: { phase: pick('phase'), id: pick('id'), reason: pick('reason'), evidence: pick('evidence'), votes: pick('votes') } }
  let real
  try { real = realpathSync(path.resolve(cwd, file)) } catch { return { problem: `--input ${file} does not exist` } }
  const roots = [tmpdir, path.join(cwd, '.a5c')].map((r) => { try { return realpathSync(r) } catch { return null } }).filter(Boolean)
  if (!roots.some((r) => insideDir(r, path.relative(r, real)))) return { problem: "--input must be under the OS tmpdir or the repo's .a5c/" }
  let data
  try {
    if (statSync(real).size > MAX_INPUT_BYTES) return { problem: '--input is larger than 64 KiB' }
    data = JSON.parse(readFileSync(real, 'utf8').replace(/^﻿/, ''))
  } catch { data = null } finally { try { rmSync(real, { force: true }) } catch { /* best effort: it is a one-shot input */ } }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { problem: '--input is not a JSON object' }
  const fields = ['id', 'reason', 'evidence', 'votes']
  if (fields.some((k) => data[k] !== undefined && typeof data[k] !== 'string')) return { problem: '--input id, reason, evidence and votes must be strings' }
  for (const k of ['id', 'votes']) {
    if (pick(k) && data[k] && pick(k) !== data[k]) return { problem: `--${k} on the command line does not match --input` }
  }
  const val = (k) => (typeof data[k] === 'string' && data[k] ? data[k] : null)
  return { args: { phase: pick('phase'), id: pick('id') ?? val('id'), reason: val('reason'), evidence: val('evidence'), votes: pick('votes') ?? val('votes') } }
}

// writeJson → null on success, else the error code. On failure the stale file is removed, so a
// previous "ran" result can never stand in for this run.
function makeJsonWriter(cwd, scrub, fs, err) {
  return (rel, obj) => {
    const file = path.resolve(cwd, rel)
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, `${JSON.stringify(scrubDeep(obj, scrub), null, 2)}
`)
      return null
    } catch (e) {
      err(scrub(`forge-qa: could not write ${rel}: ${e?.message ?? e}
`))
      try { fs.rmSync(file, { force: true }) } catch (re) { err(scrub(`forge-qa: could not remove stale ${rel}: ${re?.message ?? re}
`)) }
      return typeof e?.code === 'string' && e.code ? e.code : 'EUNKNOWN'
    }
  }
}

// main(argv, deps) → exit code. deps defaults to the real git/gh/fetch/fs/clock; tests pass fakes.
export async function main(argv, deps = {}) {
  const [cmd, ...rest] = argv
  const flags = parseFlags(rest)
  const cwd = path.resolve(strFlag(flags.cwd) ?? process.cwd())
  const env = deps.env ?? process.env
  const secret = String(env.VERCEL_AUTOMATION_BYPASS_SECRET ?? '').trim() // trimmed once: sent and scrubbed as-is
  // Read once, then gone from process.env, so no spawned git / gh / browser inherits it.
  if (env === process.env) delete process.env.VERCEL_AUTOMATION_BYPASS_SECRET
  const scrub = makeScrubber(secret)
  const out = deps.stdout ?? ((s) => process.stdout.write(s))
  const err = deps.stderr ?? ((s) => process.stderr.write(s))
  const io = {
    secret,
    gh: deps.gh ?? realGh(cwd),
    git: deps.git ?? realGit(cwd),
    fetch: deps.fetch ?? globalThis.fetch,
    now: deps.now ?? Date.now,
    sleep: deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))),
    emit: (obj) => { out(`${JSON.stringify(scrubDeep(obj, scrub))}
`); return 0 },
    print: (text) => { out(`${scrub(text)}
`); return 0 },
    writeJson: makeJsonWriter(cwd, scrub, { mkdirSync, writeFileSync, rmSync, ...deps.fs }, err),
    readJson: (rel) => { try { return JSON.parse(readFileSync(path.resolve(cwd, rel), 'utf8')) } catch { return null } },
    readText: (rel) => { try { return readFileSync(path.resolve(cwd, rel), 'utf8') } catch { return null } },
    writeText: (rel, text) => {
      try { writeFileSync(path.resolve(cwd, rel), scrub(text)); return null } catch (e) {
        err(scrub(`forge-qa: could not write ${rel}: ${e?.message ?? e}\n`))
        return typeof e?.code === 'string' && e.code ? e.code : 'EUNKNOWN'
      }
    },
    exists: (rel) => insideDir(cwd, rel) && existsSync(path.resolve(cwd, rel)),
    inside: (rel) => insideDir(cwd, rel),
    err: (s) => err(scrub(s)),
    cwd,
  }
  const cfg = readQaConfig(readForgeJson(cwd))
  const branchOf = () => strFlag(flags.branch) ?? gitLine(io.git, ['rev-parse', '--abbrev-ref', 'HEAD'])
  try {
    if (cmd === 'config') return io.emit(cfg)
    if (cmd === 'resolve') return await cmdResolve(flags, cfg, io)
    if (cmd === 'routes') return await cmdRoutes({ base: strFlag(flags.base), out: strFlag(flags.out) }, cfg, io)
    if (cmd === 'run') return await runCommand(flags, cfg, io, deps, branchOf)
    if (cmd === 'refute') {
      const r = refuteArgs(flags, cwd, deps.tmpdir ?? os.tmpdir())
      if (r.problem) { io.emit({ ok: false, reason: r.problem }); return 2 }
      return cmdRefute(r.args, io)
    }
    if (cmd === 'verify-head') return await cmdVerifyHead({ tested: strFlag(flags.tested), branch: branchOf() }, io)
    if (cmd === 'open-items') return cmdOpenItems({ skipped: strFlag(flags.skipped), branch: branchOf() }, io)
    if (cmd === 'table') return cmdTable({ branch: branchOf() }, cfg, io)
  } catch (e) {
    err(scrub(`forge-qa: ${cmd} failed: ${e?.stack ?? e}
`))
    return failed(cmd, e, { io, cfg, flags })
  }
  err(`${USAGE}
`)
  return 2
}

// An unexpected error: config/resolve/run/routes report and never block, so it is a skip with
// its reason (resolve and run overwrite any stale qa.result.json like every other skip); refute
// is rejected (2) and verify-head is not ok (1).
function failed(cmd, e, { io, cfg, flags }) {
  const reason = `forge-qa ${cmd} failed: ${e?.message ?? e}`
  if (cmd === 'refute') { io.emit({ ok: false, reason }); return 2 }
  if (cmd === 'verify-head') { io.emit({ ok: false, reason, offending: [] }); return 1 }
  if (cmd === 'routes') return io.emit({ routes: cfg.qa.routes, open: [], notCovered: [], warnings: [reason] })
  if (cmd === 'open-items') return io.emit({ added: [], warnings: [reason] })
  if (cmd === 'table') return io.print(`Preview QA: ⚠️ skipped — ${reason}`)
  if (cmd === 'run') return emitRunSkip(io, cfg, { branch: strFlag(flags.branch), sha: strFlag(flags.sha), reason })
  return emitSkip(io, cfg, { branch: strFlag(flags.branch), result: skip(strFlag(flags.sha), reason) })
}

// The tested SHA comes from --sha only (resolve's sha): local HEAD may not be what the preview
// was built from, so it is never a fallback. deps.setTimeout / deps.launchArgs are test seams.
async function runCommand(flags, cfg, io, deps, branchOf) {
  const opts = {
    url: strFlag(flags.url), routesFile: strFlag(flags['routes-file']), source: strFlag(flags.source),
    sha: strFlag(flags.sha), branch: branchOf(),
  }
  const log = (s) => io.err(`${s}\n`)
  return cmdRun(opts, cfg, io, {
    resolveModule: deps.resolveModule, now: io.now, scrub: makeScrubber(io.secret), log, setTimeout: deps.setTimeout, launchArgs: deps.launchArgs,
  })
}

// insideDir(dir, rel) → true when rel resolves to a path strictly under dir.
function insideDir(dir, rel) {
  const r = path.relative(dir, path.resolve(dir, String(rel)))
  return r !== '' && r.split(path.sep)[0] !== '..' && !path.isAbsolute(r)
}

function isEntryPoint() {
  if (!process.argv[1]) return false
  const self = pathToFileURL(path.resolve(process.argv[1])).href
  return process.platform === 'win32' ? self.toLowerCase() === import.meta.url.toLowerCase() : self === import.meta.url
}

if (isEntryPoint()) {
  const entryScrub = makeScrubber(process.env.VERCEL_AUTOMATION_BYPASS_SECRET) // main deletes it from process.env
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code },
    (e) => {
      process.stderr.write(entryScrub(`forge-qa: error: ${e?.message ?? e}\n`))
      process.exitCode = 0
    },
  )
}
