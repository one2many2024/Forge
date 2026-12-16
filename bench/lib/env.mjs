// Child-process environment for benchmark runs: an allowlist, so no secret reaches a task repo's
// own scripts or an arm's session by accident. A key is kept only if it is on KEEP and does not look
// like a secret; anything credential-shaped is dropped even when allowlisted.
const KEEP = new Set([
  'PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'ComSpec', 'COMSPEC',
  'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'APPDATA', 'LOCALAPPDATA',
  'ProgramData', 'ProgramFiles', 'ProgramFiles(x86)', 'CommonProgramFiles', 'NUMBER_OF_PROCESSORS',
  'PROCESSOR_ARCHITECTURE', 'OS', 'LANG', 'LC_ALL', 'TERM', 'SHELL', 'USER', 'USERNAME', 'LOGNAME',
  'CLAUDE_CONFIG_DIR', 'NODE_OPTIONS_BENCH_UNUSED',
])
const SECRET_RE = /(API_KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|PRIVATE_KEY|SESSION_ID|^GH_|^GITHUB_|^AWS_|^AZURE_|^GOOGLE_|^OPENAI|^ANTHROPIC)/i

export function isSecretName(name) { return SECRET_RE.test(name) }

// cleanEnv(source, extra) -> a NEW object; `extra` is applied last and is also secret-filtered,
// except for names listed in `allowSecret` (used for a scoped benchmark key the owner provides).
export function cleanEnv(source = process.env, extra = {}, allowSecret = []) {
  const out = {}
  for (const [k, v] of Object.entries(source)) {
    if (v == null || !KEEP.has(k) || isSecretName(k)) continue
    out[k] = v
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v == null) continue
    if (isSecretName(k) && !allowSecret.includes(k)) continue
    out[k] = String(v)
  }
  out.CI = '1'
  out.NO_UPDATE_NOTIFIER = '1'
  out.npm_config_ignore_scripts = 'true'
  out.npm_config_audit = 'false'
  out.npm_config_fund = 'false'
  return out
}
