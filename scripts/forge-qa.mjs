#!/usr/bin/env node
// forge-qa.mjs — Preview QA's CLI: the `config` and `resolve` subcommands.
//
// Preview QA checks the PR's deployed preview in a real browser, after the branch is pushed.
// This file holds the deterministic parts the arc's agents only forward: it reads the `qa`
// block of .a5c/forge.json, and resolves WHICH preview to test, bound to the PR head SHA.
//
// Usage:
//   node scripts/forge-qa.mjs config  [--cwd <dir>]
//   node scripts/forge-qa.mjs resolve [--cwd <dir>] [--sha <40hex>] [--branch <b>]
//
// Both print ONE JSON line on stdout. config and resolve always exit 0; an unknown subcommand
// exits 2. They report, they never block.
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
// Modules: forge-qa-config.mjs (config, slugs, template, scrubber) and forge-qa-resolve.mjs
// (deployments, probe, resolvePreview). This file re-exports their public surface, so callers
// and tests import everything from forge-qa.mjs.
//
// Dependency-free. Importing this file never runs main (isEntryPoint), so tests import the
// pure functions and pass fake gh/fetch/clock/sleep.


import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { makeScrubber, readQaConfig, scrubDeep } from './forge-qa-config.mjs'
import { resolvePreview, skip } from './forge-qa-resolve.mjs'

export {
  VIEWPORT_NAMES, DEFAULT_DEPLOYMENT_CREATORS, readQaConfig, vercelBranchSlug, prSlug, routeSlug, expandTemplate,
  makeScrubber, scrubDeep,
} from './forge-qa-config.mjs'
export { environmentMatches, usableWebUrl, pickDeployment, probeSha, resolvePreview } from './forge-qa-resolve.mjs'

const RESULT_FILE = path.join('.a5c', 'forge', 'qa.result.json')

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

function skippedResult({ branch, sha, reason, qa }) {
  return {
    schema: 1, status: 'skipped', reason, configured: true,
    branch: branch ?? null, testedSha: null, sha: sha ?? null, url: null, origin: null, source: null,
    generatedAt: new Date().toISOString(), strictThirdParty: qa.strictThirdParty,
    viewports: qa.viewports, routes: [], open: [], notCovered: [], screenshotsDir: null,
    rows: [], refutations: [],
    counts: { rows: 0, findings: 0, failing: 0, refuted: 0, thirdParty: 0, ignored: 0 },
  }
}

// A flag given without a value parses as `true`; treat anything but a non-empty string as absent.
const strFlag = (v) => (typeof v === 'string' && v ? v : null)
const gitLine = (git, args) => { const r = git(args); return r.code === 0 ? r.stdout.trim() || null : null }

// Emits a skip. When QA is enabled it ALWAYS writes the skipped qa.result.json first, with the
// detail folded into the reason; a failed write is named in the emitted reason.
function emitSkip(io, cfg, { branch, result }) {
  let reason = result.detail ? `${result.reason} (${result.detail})` : result.reason
  if (cfg.enabled) {
    const failed = io.writeJson(RESULT_FILE, skippedResult({ branch, sha: result.sha, reason, qa: cfg.qa }))
    if (failed) reason += `; result file not written: ${failed}`
  }
  return io.emit({ ...result, reason })
}

async function cmdResolve(flags, cfg, io) {
  const head = strFlag(flags.sha) ?? gitLine(io.git, ['rev-parse', 'HEAD'])
  if (!cfg.enabled) return emitSkip(io, cfg, { branch: null, result: skip(head, 'not configured') })
  const branch = strFlag(flags.branch) ?? gitLine(io.git, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const result = await resolvePreview({ cfg: cfg.qa, sha: head, branch, secret: io.secret }, io)
  return result.skipped ? emitSkip(io, cfg, { branch, result }) : io.emit(result)
}

const USAGE = 'usage: node scripts/forge-qa.mjs <config|resolve> [--cwd <dir>] [--sha <40hex>] [--branch <b>]'

// writeJson → null on success, else the error code. On failure the stale file is removed, so a
// previous "ran" result can never stand in for this run.
function makeJsonWriter(cwd, scrub, fs, err) {
  return (rel, obj) => {
    const file = path.join(cwd, rel)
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
    writeJson: makeJsonWriter(cwd, scrub, { mkdirSync, writeFileSync, rmSync, ...deps.fs }, err),
  }
  const cfg = readQaConfig(readForgeJson(cwd))
  try {
    if (cmd === 'config') return io.emit(cfg)
    if (cmd === 'resolve') return await cmdResolve(flags, cfg, io)
  } catch (e) {
    // config/resolve report and never block: an unexpected error is a skip with its reason,
    // and (when enabled) it overwrites any stale qa.result.json like every other skip.
    err(scrub(`forge-qa: ${cmd} failed: ${e?.stack ?? e}
`))
    return emitSkip(io, cfg, { branch: strFlag(flags.branch), result: skip(strFlag(flags.sha), `forge-qa ${cmd} failed: ${e?.message ?? e}`) })
  }
  err(`${USAGE}
`)
  return 2
}

function isEntryPoint() {
  if (!process.argv[1]) return false
  const self = pathToFileURL(path.resolve(process.argv[1])).href
  return process.platform === 'win32' ? self.toLowerCase() === import.meta.url.toLowerCase() : self === import.meta.url
}

if (isEntryPoint()) {
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code },
    (e) => {
      process.stderr.write(makeScrubber(process.env.VERCEL_AUTOMATION_BYPASS_SECRET)(`forge-qa: error: ${e?.message ?? e}\n`))
      process.exitCode = 0
    },
  )
}
