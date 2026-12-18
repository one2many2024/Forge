#!/usr/bin/env bash
# forge-scope.sh — compute the changed-file set for a forge run and classify it.
#
# This is the real, deterministic form of forge's token lever #1 (diff-scoping) and
# lever #3 (conditional specialist fan-out): instead of trusting the model to "review
# only the diff", the review battery is fed this exact set, and domain specialists are
# gated on the TOUCHES_* flags. Portable across repos, no external deps beyond git.
#
# Usage:
#   bash scripts/forge-scope.sh [base-ref]      # base-ref defaults to "main"
#
# Output (stdout) — a small report the run parses:
#   BASE=<resolved ref>
#   FILES=<count>
#   TOUCHES_DB=<0|1>     migrations / *.sql / supabase
#   TOUCHES_API=<0|1>    api route handlers
#   TOUCHES_AUTH=<0|1>   auth / rls / middleware / proxy
#   TOUCHES_PERF=<0|1>   rendering / db / api / worker-queue-cron heuristics
#   TOUCHES_UI=<0|1>     components/, app pages/layouts, *.css/*.scss, tailwind config,
#                        any *.tsx/*.jsx not under an /api/ path
#   HAS_RTL=<0|1>        REPO signal: dir="rtl" / dir: 'rtl', an he/ar/fa/ur locale, Tailwind rtl:
#   HAS_I18N=<0|1>       REPO signal: an i18n dependency in package.json, or messages/ / locales/
#   --- changed files ---
#   <one repo-relative path per line>
#
# TOUCHES_* describe the diff. HAS_* describe the repo, not the diff: they are computed even
# when FILES=0, from TRACKED files only (git grep / git ls-files), never node_modules, docs,
# tests, fixtures or stories, which talk about RTL and i18n without shipping them.
# `.a5c/forge.json` -> "ui": { "rtl": true|false, "i18n": true|false } overrides detection
# (parsed with node; without node the override is ignored with a stderr warning).
#
# Exit: 0 on success (an empty set is a valid answer). Diagnostics go to stderr.
#
# Helper check (run in the fast gate of both arcs):
#   bash forge-scope.sh --check-helpers [base-ref]
# Forge's helpers run from the plugin's own directory and never belong in the target repo. This
# lists the Forge helpers the branch ADDS (committed since the merge-base, staged, or untracked):
# scripts/forge-* and scripts/gate-summary.sh. Copies committed before the branch are left alone,
# and Forge's own repo (.claude-plugin/plugin.json "name": "forge") is exempt. Prints
# FORGE_HELPERS_ADDED=<n> and one path per line; exit 1 when n > 0, else 0.

set -uo pipefail

if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "forge-scope: not inside a git work tree" >&2
  exit 1
fi

CHECK_HELPERS=0
if [ "${1:-}" = "--check-helpers" ]; then
  CHECK_HELPERS=1
  shift
fi

BASE="${1:-main}"

# Resolve the base ref: prefer a local ref, fall back to origin/<base>.
if ! git rev-parse --verify --quiet "$BASE" >/dev/null 2>&1; then
  if git rev-parse --verify --quiet "origin/$BASE" >/dev/null 2>&1; then
    BASE="origin/$BASE"
  else
    echo "forge-scope: base ref '$BASE' not found (local or origin); using working-tree changes only" >&2
    BASE=""
  fi
fi

if [ "$CHECK_HELPERS" = "1" ]; then
  TOP="$(git rev-parse --show-toplevel 2>/dev/null || true)"
  ADDED=""
  if [ -n "$TOP" ] && [ -f "$TOP/.claude-plugin/plugin.json" ] \
     && grep -qE '"name"[[:space:]]*:[[:space:]]*"forge"' "$TOP/.claude-plugin/plugin.json"; then
    echo "forge-scope: this is Forge's own repo; its scripts/ are its source, not copies" >&2
  else
    ADDED="$(
      {
        if [ -n "$BASE" ]; then git diff --name-only --diff-filter=A "$BASE"...HEAD 2>/dev/null; fi
        git diff --name-only --diff-filter=A HEAD 2>/dev/null
        git ls-files --others --exclude-standard 2>/dev/null
      } | grep -E '^scripts/(forge-[^/]+|gate-summary\.sh)$' | sort -u
    )"
  fi
  N="$(printf '%s\n' "$ADDED" | sed '/^$/d' | wc -l | tr -d ' ')"
  printf 'FORGE_HELPERS_ADDED=%s\n' "$N"
  printf '%s\n' "$ADDED" | sed '/^$/d'
  if [ "$N" != "0" ]; then
    echo "forge-scope: this branch adds Forge's own helper scripts to the repo. Forge runs them from the plugin's directory; delete these copies (git rm the committed ones) and never commit them." >&2
    exit 1
  fi
  exit 0
fi

# Collect three sources of change and union them:
#   1. committed since the merge-base with BASE (three-dot)
#   2. working tree vs HEAD (staged + unstaged)
#   3. untracked, honoring .gitignore
{
  if [ -n "$BASE" ]; then
    git diff --name-only "$BASE"...HEAD 2>/dev/null
  fi
  git diff --name-only HEAD 2>/dev/null
  git ls-files --others --exclude-standard 2>/dev/null
} | sed '/^$/d' | sort -u > /tmp/forge-scope.$$ || true

FILES_LIST="$(cat /tmp/forge-scope.$$ 2>/dev/null || true)"
rm -f /tmp/forge-scope.$$
COUNT="$(printf '%s\n' "$FILES_LIST" | sed '/^$/d' | wc -l | tr -d ' ')"

# Classify. `match <regex>` returns 0/1 over the changed-file set (case-insensitive).
match() {
  if [ -z "$FILES_LIST" ]; then echo 0; return; fi
  if printf '%s\n' "$FILES_LIST" | grep -qiE "$1"; then echo 1; else echo 0; fi
}

TOUCHES_DB="$(match 'migrations/|\.sql$|supabase/')"
TOUCHES_API="$(match '/api/|(^|/)routes?/|route\.(ts|js|tsx)$')"
TOUCHES_AUTH="$(match 'auth|(^|/)rls|middleware|proxy\.|rbac|permission')"

# Perf is relevant to rendering, data-access, and background work; skip it for pure
# docs/config/type-only diffs to save a lens that would find nothing.
if [ "$TOUCHES_DB" = "1" ] || [ "$TOUCHES_API" = "1" ] \
   || [ "$(match '\.(tsx|jsx)$|query|repository|worker|queue|batch|cron|cache|loop|index\.ts$')" = "1" ]; then
  TOUCHES_PERF=1
else
  TOUCHES_PERF=0
fi

# UI: components, app route files, stylesheets, tailwind config, or any tsx/jsx outside /api/.
TOUCHES_UI="$(match '(^|/)components/|(^|/)app/(.*/)?(page|layout|loading|error|not-found)\.(tsx|jsx)$|\.(css|scss)$|(^|/)tailwind\.config\.[a-z]+$')"
if [ "$TOUCHES_UI" = "0" ] && [ -n "$FILES_LIST" ] \
   && grep -viE '(^|/)api/' <<<"$FILES_LIST" | grep -qiE '\.(tsx|jsx)$'; then
  TOUCHES_UI=1
fi

# --- repo signals ------------------------------------------------------------
# One pathspec set for every signal search: tracked, shipped source only.
SIG_EXCLUDES=(
  ':(glob,exclude)**/node_modules/**' ':(glob,exclude)**/*.md' ':(glob,exclude)**/*.mdx'
  ':(glob,exclude)**/tests/**' ':(glob,exclude)**/test/**' ':(glob,exclude)**/__tests__/**'
  ':(glob,exclude)**/e2e/**' ':(glob,exclude)**/fixtures/**' ':(glob,exclude)**/__fixtures__/**'
  ':(glob,exclude)**/*.test.*' ':(glob,exclude)**/*.spec.*' ':(glob,exclude)**/*.stories.*'
  ':(glob,exclude)**/dist/**' ':(glob,exclude)**/build/**' ':(glob,exclude)**/.next/**'
  ':(glob,exclude)**/vendor/**' ':(glob,exclude).a5c/**' ':(glob,exclude)scripts/forge-*'
)
SIG_PATHSPEC=(
  ':(glob)**/*.ts' ':(glob)**/*.tsx' ':(glob)**/*.js' ':(glob)**/*.jsx' ':(glob)**/*.mjs'
  ':(glob)**/*.cjs' ':(glob)**/*.html' ':(glob)**/*.css' ':(glob)**/*.scss' ':(glob)**/*.vue'
  ':(glob)**/*.svelte' ':(glob)**/*.astro'
  "${SIG_EXCLUDES[@]}"
)

# POSIX ERE only (no \s / \b: Git for Windows' regex lacks them). Q is a single quote.
Q="'"
RTL_RE="dir[[:space:]]*=[[:space:]]*[{]?[[:space:]]*[\"${Q}\`]rtl[\"${Q}\`]"
RTL_RE="$RTL_RE|dir[[:space:]]*:[[:space:]]*[\"${Q}]rtl[\"${Q}]"
RTL_RE="$RTL_RE|(^|[^A-Za-z0-9_-])rtl:[a-z[]"
RTL_RE="$RTL_RE|(lang|locale|locales|defaultLocale|lng|fallbackLng)[[:space:]]*[:=][^;]*[\"${Q}](he|ar|fa|ur)([-_][A-Za-z]{2,4})?[\"${Q}]"
RTL_FILE_RE='(^|/)(messages|locales?|i18n|lang|translations)/(he|ar|fa|ur)([-_][A-Za-z]{2,4})?(\.[a-z]+$|/)'
I18N_RE='"(next-intl|i18next|react-i18next|react-intl|@lingui/[a-z0-9._-]+)"[[:space:]]*:'

# `grep_signal <name> <git grep args…>` -> 1 on a match, 0 on none. A failed git grep gives 0
# plus a stderr line, never a crash.
grep_signal() {
  local name="$1" rc err
  shift
  err="$(git grep -I -q "$@" 2>&1 >/dev/null)"
  rc=$?
  case $rc in
    0) echo 1 ;;
    1) echo 0 ;;
    *) echo "forge-scope: git grep failed (exit $rc: ${err%%$'\n'*}); $name=0" >&2; echo 0 ;;
  esac
}

# Tracked paths (same excludes) for the locale-file / directory rules.
if ! TRACKED="$(git ls-files -- "${SIG_EXCLUDES[@]}" 2>/dev/null)"; then
  echo "forge-scope: git ls-files failed; locale-file signals are 0" >&2
  TRACKED=""
fi
tracked_match() {
  if [ -n "$TRACKED" ] && grep -qiE "$1" <<<"$TRACKED"; then echo 1; else echo 0; fi
}

# .a5c/forge.json override: "1" / "0" forces a signal, "-" leaves it to detection.
OV_RTL="-"
OV_I18N="-"
TOP="$(git rev-parse --show-toplevel 2>/dev/null || true)"
FORGE_JSON="${TOP:-.}/.a5c/forge.json"
if [ -f "$FORGE_JSON" ]; then
  if command -v node >/dev/null 2>&1; then
    OV="$(node -e '
      let j
      try { j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")) } catch (e) {
        process.stderr.write("forge-scope: .a5c/forge.json unreadable (" + String(e.message).split("\n")[0] + "); using detection\n")
        process.stdout.write("- -")
        process.exit(0)
      }
      const u = j && typeof j.ui === "object" && j.ui ? j.ui : {}
      const f = (k) => {
        const v = u[k]
        if (v === true) return "1"
        if (v === false) return "0"
        if (v !== undefined) process.stderr.write("forge-scope: .a5c/forge.json ui." + k + " is not a boolean (" + JSON.stringify(v) + "); using detection\n")
        return "-"
      }
      process.stdout.write(f("rtl") + " " + f("i18n"))
    ' "$FORGE_JSON")" || { echo "forge-scope: node failed reading .a5c/forge.json; using detection" >&2; OV="- -"; }
    read -r OV_RTL OV_I18N <<<"$OV"
    case "$OV_RTL" in 0|1) ;; *) OV_RTL="-" ;; esac
    case "$OV_I18N" in 0|1) ;; *) OV_I18N="-" ;; esac
  else
    echo "forge-scope: node not found; .a5c/forge.json ui override ignored" >&2
  fi
fi

if [ "$OV_RTL" != "-" ]; then
  HAS_RTL="$OV_RTL"
else
  HAS_RTL="$(grep_signal HAS_RTL -i -E "$RTL_RE" -- "${SIG_PATHSPEC[@]}")"
  [ "$HAS_RTL" = "0" ] && HAS_RTL="$(tracked_match "$RTL_FILE_RE")"
fi

if [ "$OV_I18N" != "-" ]; then
  HAS_I18N="$OV_I18N"
else
  HAS_I18N="$(grep_signal HAS_I18N -E "$I18N_RE" -- ':(glob)**/package.json' "${SIG_EXCLUDES[@]}")"
  [ "$HAS_I18N" = "0" ] && HAS_I18N="$(tracked_match '(^|/)(messages|locales)/')"
fi

printf 'BASE=%s\n' "${BASE:-<none>}"
printf 'FILES=%s\n' "$COUNT"
printf 'TOUCHES_DB=%s\n' "$TOUCHES_DB"
printf 'TOUCHES_API=%s\n' "$TOUCHES_API"
printf 'TOUCHES_AUTH=%s\n' "$TOUCHES_AUTH"
printf 'TOUCHES_PERF=%s\n' "$TOUCHES_PERF"
printf 'TOUCHES_UI=%s\n' "$TOUCHES_UI"
printf 'HAS_RTL=%s\n' "$HAS_RTL"
printf 'HAS_I18N=%s\n' "$HAS_I18N"
printf -- '--- changed files ---\n'
printf '%s\n' "$FILES_LIST" | sed '/^$/d'
