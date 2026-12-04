// forge-guard-lex.mjs — the shell lexer and keyword prefilter of the destructive-command guard
// (scripts/forge-guard.mjs). Pure and dependency-free: no fs, env or spawn.

// Stands in for a $( … ) or backtick substitution inside a word; never shown to the user.
export const SUBST = '\u0000SUBST\u0000'
export const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh'])
const PIPE_IN_MAX = 64 * 1024
const KEYWORD_WORDS = new Set(['rm', 'git', 'psql', 'mysql', 'mariadb', 'sqlite3', 'prisma', 'supabase', 'vercel', 'eval',
  'drop', 'truncate', 'delete', 'recursive', 'force', 'prod', ...SHELLS])

// One linear token pass (no backtracking regex): a keyword word, a mention of production, or a
// flag such as -rf / -fr / --rf whose letters include both r and f.
function tokenHit(text) {
  const lower = text.toLowerCase()
  if (lower.includes('production')) return true
  for (const w of lower.split(/[^a-z0-9_]+/)) if (KEYWORD_WORDS.has(w)) return true
  for (const chunk of lower.split(/[^a-z0-9_-]+/)) {
    const parts = chunk.split('-')
    for (let j = 1; j < parts.length; j++) if (parts[j].includes('r') && parts[j].includes('f')) return true
  }
  return false
}

// Does the text mention a rule keyword? Also tested with quotes and backslashes removed, so a
// quote-split name such as r''m or g\it is not skipped.
export function hasKeyword(text) {
  const s = String(text ?? '')
  return tokenHit(s) || tokenHit(s.replace(/['"\\]/g, '')) || variableCommandHit(s)
}

// Words that may stand before the command word: reserved words and the prefix commands.
const LEAD_WORDS = new Set(['if', 'then', 'do', 'else', 'elif', 'while', 'until', '!', '{', '}',
  'sudo', 'command', 'time', 'nohup', 'exec', 'env'])
const LEAD_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/

// Does a command position hold a variable ($CMD, ${CMD}) or a substitution (`…`, $( … ))? Such a
// command has no visible name, so it must reach the variable-command rule. One linear pass: every
// `$(` and backtick becomes a separator followed by a `$` word, then the first word of each simple
// command is checked, past assignments, reserved words, prefix commands and their flags.
function variableCommandHit(s) {
  if (!s.includes('$') && !s.includes('`')) return false
  const marked = s.replace(/`|\$\(/g, ';$ ')
  for (const chunk of marked.split(/[;&|()\n]/)) {
    let prefixed = false
    for (const raw of chunk.split(/[ \t\r]+/)) {
      const w = raw.replace(/^['"]+/, '')
      if (!w) continue
      if (w.startsWith('$')) return true
      if (LEAD_ASSIGN_RE.test(w) || LEAD_WORDS.has(w)) { prefixed = prefixed || !LEAD_ASSIGN_RE.test(w); continue }
      if (prefixed && w.startsWith('-')) continue
      break
    }
  }
  return false
}

// ── lexer ────────────────────────────────────────────────────────────────────

// Index of the ')' closing the `$(` at src[i], or -1. Quote- and nesting-aware.
function scanDollarParen(src, i) {
  let depth = 1
  for (let j = i + 2; j < src.length; j++) {
    const ch = src[j]
    if (ch === '\\') { j++; continue }
    if (ch === "'") { const k = src.indexOf("'", j + 1); if (k < 0) return -1; j = k; continue }
    if (ch === '"') { const k = scanDoubleEnd(src, j); if (k < 0) return -1; j = k; continue }
    if (ch === '`') { const k = scanBacktickEnd(src, j); if (k < 0) return -1; j = k; continue }
    if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) return j
  }
  return -1
}
function scanDoubleEnd(src, i) {
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') { j++; continue }
    if (src[j] === '"') return j
  }
  return -1
}
function scanBacktickEnd(src, i) {
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === '\\') { j++; continue }
    if (src[j] === '`') return j
  }
  return -1
}

// Split shell text into simple-command segments. Never throws on malformed input.
// Returns { segments: [{ argv, raw, heredoc, pipeFrom }], nested: [string], unparsable, unterminatedHeredoc }.
// pipeFrom is the segment piping into this one (`a | b`), or null; pipeText() renders the chain.
// When the text is unparsable, the segments ended before the bad quote are still returned.
export function splitCommand(src) {
  const text = String(src ?? '')
  const segments = []
  const nested = []
  const st = { unparsable: false, unterminatedHeredoc: false }
  const newSeg = (start, pipeFrom) => ({ argv: [], raw: '', heredoc: '', pipeFrom, start })
  let seg = newSeg(0, null)
  let word = null
  let wordQuoted = false
  let pending = null // 'skip' (redirect target) | 'delim' (heredoc) | 'herestring'
  let pendingStrip = false
  const heredocs = []

  const endWord = () => {
    if (word === null) return
    const w = word
    const quoted = wordQuoted
    word = null
    wordQuoted = false
    if (pending === 'skip') { pending = null; return }
    if (pending === 'delim') { pending = null; heredocs.push({ seg, delim: w, strip: pendingStrip }); return }
    if (pending === 'herestring') { pending = null; seg.heredoc += (seg.heredoc ? '\n' : '') + w; return }
    if (!quoted && (w === '{' || w === '}') && seg.argv.length === 0) return
    seg.argv.push(w)
  }
  const endSeg = (op, at, next) => {
    endWord()
    pending = null
    seg.raw = text.slice(seg.start, at).trim()
    if (seg.argv.length || seg.heredoc) segments.push(seg)
    seg = newSeg(next, op === '|' || op === '|&' ? seg : null)
  }
  const add = (s) => { word = (word ?? '') + s }
  const readHeredocs = (from) => {
    let pos = from
    while (heredocs.length) {
      const h = heredocs.shift()
      const body = []
      let done = false
      while (pos < text.length) {
        let nl = text.indexOf('\n', pos)
        if (nl < 0) nl = text.length
        const line = text.slice(pos, nl).replace(/\r$/, '')
        pos = nl + 1
        if ((h.strip ? line.replace(/^\t+/, '') : line) === h.delim) { done = true; break }
        body.push(line)
      }
      h.seg.heredoc += (h.seg.heredoc ? '\n' : '') + body.join('\n')
      if (!done) st.unterminatedHeredoc = true
    }
    return Math.min(pos, text.length)
  }

  let i = 0
  while (i < text.length) {
    const c = text[i]
    const next = text[i + 1]
    if (c === "'") {
      const k = text.indexOf("'", i + 1)
      if (k < 0) { st.unparsable = true; break }
      add(text.slice(i + 1, k)); wordQuoted = true; i = k + 1; continue
    }
    if (c === '"') {
      const k = readDouble(i)
      if (k < 0) { st.unparsable = true; break }
      i = k + 1; continue
    }
    if (c === '\\') {
      if (next === '\n') { i += 2; continue }
      if (next === undefined) { add('\\'); i++; continue }
      add(next); i += 2; continue
    }
    if (c === '$' && next === '(') {
      const k = scanDollarParen(text, i)
      if (k < 0) { st.unparsable = true; break }
      nested.push(text.slice(i + 2, k)); add(SUBST); i = k + 1; continue
    }
    if (c === '$' && next === '{') {
      const k = text.indexOf('}', i + 2)
      if (k < 0) { st.unparsable = true; break }
      add(text.slice(i, k + 1)); i = k + 1; continue
    }
    if (c === '`') {
      const k = scanBacktickEnd(text, i)
      if (k < 0) { st.unparsable = true; break }
      nested.push(text.slice(i + 1, k).replace(/\\`/g, '`')); add(SUBST); i = k + 1; continue
    }
    if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; continue }
    if (c === '\n') { endSeg(';', i, i + 1); i = readHeredocs(i + 1); seg.start = i; continue }
    if (c === '#' && word === null) {
      while (i < text.length && text[i] !== '\n') i++
      continue
    }
    if (c === ';') { endSeg(';', i, i + 1); i++; continue }
    if (c === '&') {
      if (next === '&') { endSeg('&&', i, i + 2); i += 2; continue }
      if (next === '>') { endWord(); pending = 'skip'; i += text[i + 2] === '>' ? 3 : 2; continue }
      endSeg('&', i, i + 1); i++; continue
    }
    if (c === '|') {
      if (next === '|') { endSeg('||', i, i + 2); i += 2; continue }
      if (next === '&') { endSeg('|&', i, i + 2); i += 2; continue }
      endSeg('|', i, i + 1); i++; continue
    }
    if (c === '(' || c === ')') { endSeg(';', i, i + 1); i++; continue }
    if (c === '<' || c === '>') {
      if (word !== null && !wordQuoted && /^\d+$/.test(word)) { word = null } else endWord()
      if (text.startsWith('<<<', i)) { pending = 'herestring'; i += 3; continue }
      if (text.startsWith('<<', i)) {
        pendingStrip = text[i + 2] === '-'
        pending = 'delim'; i += pendingStrip ? 3 : 2; continue
      }
      const two = text.slice(i, i + 2)
      i += ['>>', '>&', '>|', '<&', '<>'].includes(two) ? 2 : 1
      pending = 'skip'; continue
    }
    add(c); i++
  }
  if (st.unparsable) {
    word = null // drop the half-read word; the words before it still form a segment
    endSeg(';', i, i)
  } else {
    endSeg(';', text.length, text.length)
    if (heredocs.length) st.unterminatedHeredoc = true
  }
  return { segments, nested, unparsable: st.unparsable, unterminatedHeredoc: st.unterminatedHeredoc }

  // Reads a "…" string starting at text[i]; appends its value to the word. Returns the closing index or -1.
  function readDouble(start) {
    wordQuoted = true
    if (word === null) word = ''
    for (let j = start + 1; j < text.length; j++) {
      const ch = text[j]
      if (ch === '"') return j
      if (ch === '\\') {
        const n = text[j + 1]
        if (n === '\n') { j++; continue }
        if (n === '$' || n === '`' || n === '"' || n === '\\') { add(n); j++; continue }
        add('\\'); continue
      }
      if (ch === '$' && text[j + 1] === '(') {
        const k = scanDollarParen(text, j)
        if (k < 0) return -1
        nested.push(text.slice(j + 2, k)); add(SUBST); j = k; continue
      }
      if (ch === '$' && text[j + 1] === '{') {
        const k = text.indexOf('}', j + 2)
        if (k < 0) return -1
        add(text.slice(j, k + 1)); j = k; continue
      }
      if (ch === '`') {
        const k = scanBacktickEnd(text, j)
        if (k < 0) return -1
        nested.push(text.slice(j + 1, k).replace(/\\`/g, '`')); add(SUBST); j = k; continue
      }
      add(ch)
    }
    return -1
  }
}

// ── echo / printf as a pipe source ───────────────────────────────────────────

const SIMPLE_ESCAPES = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1b', E: '\x1b',
  '\\': '\\', '"': '"', "'": "'", c: '' }
const HEX_LEN = { x: 2, u: 4, U: 8 }

// Backslash escapes as printf's format reads them (\NNN octal) or as echo -e and %b read them
// (\0NNN octal). \xHH, \uHHHH and \UHHHHHHHH are read in both. \c is dropped, not obeyed.
export function decodeEscapes(s, zeroOctal) {
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    const n = s[i + 1]
    if (c !== '\\' || n === undefined) { out += c; continue }
    if (Object.hasOwn(SIMPLE_ESCAPES, n)) { out += SIMPLE_ESCAPES[n]; i++; continue }
    if (Object.hasOwn(HEX_LEN, n)) {
      let j = i + 2
      while (j < s.length && j < i + 2 + HEX_LEN[n] && /[0-9A-Fa-f]/.test(s[j])) j++
      const cp = j > i + 2 ? parseInt(s.slice(i + 2, j), 16) : NaN
      if (cp <= 0x10ffff) { out += String.fromCodePoint(cp); i = j - 1; continue }
    }
    const m = (zeroOctal ? /^0[0-7]{0,3}/ : /^[0-7]{1,3}/).exec(s.slice(i + 1, i + 5))
    if (m) { out += String.fromCharCode(parseInt(zeroOctal ? m[0].slice(1) || '0' : m[0], 8) & 0xff); i += m[0].length; continue }
    out += c
  }
  return out
}

const DIRECTIVE_RE = /%(?:%|[-+ #0']*(?:\d+|\*)?(?:\.(?:\d+|\*)?)?([diouxXfFeEgGaAcsbq]))/g

// What `printf fmt args…` writes: the format is reused while arguments remain, %b decodes its
// argument, %c takes its first character, every other conversion prints the argument as is.
function renderPrintf(fmt, args) {
  let out = ''
  let ai = 0
  do {
    const start = ai
    let last = 0
    for (const m of fmt.matchAll(DIRECTIVE_RE)) {
      out += decodeEscapes(fmt.slice(last, m.index), false)
      last = m.index + m[0].length
      if (m[0] === '%%') { out += '%'; continue }
      const a = ai < args.length ? args[ai++] : ''
      out += m[1] === 'b' ? decodeEscapes(a, true) : m[1] === 'c' ? a.slice(0, 1) : a
    }
    out += decodeEscapes(fmt.slice(last), false)
    if (ai === start) break
  } while (ai < args.length)
  return out
}

// The texts a literal echo or printf may write into a pipe, to be classified as a script. A
// superset, so stricter is fine: the rendered output, plus every word on its own line both raw
// and escape-decoded (so neither a format nor an escape can hide a command).
export function pipeSourceTexts(name, words) {
  let w = words
  if (name === 'echo') {
    while (w.length && /^-[neE]+$/.test(w[0])) w = w.slice(1)
    const joined = w.join(' ')
    return [joined.replace(/\\n/g, '\n').replace(/\\t/g, '\t'), decodeEscapes(joined, true)]
  }
  if (w[0] === '-v') w = w.slice(2)
  if (w[0] === '--') w = w.slice(1)
  if (!w.length) return []
  return [
    renderPrintf(w[0], w.slice(1)),
    w.join('\n'),
    w.map((x) => decodeEscapes(x, false)).join('\n'),
    w.map((x) => decodeEscapes(x, true)).join('\n'),
  ]
}

// The raw text of the pipeline feeding `seg` (`a | b | seg` → "a | b"), capped at the last
// PIPE_IN_MAX characters. Built on demand so a long pipeline does not copy its prefix per stage.
export function pipeText(seg) {
  const parts = []
  let size = 0
  for (let s = seg.pipeFrom; s && size < PIPE_IN_MAX; s = s.pipeFrom) {
    parts.push(s.raw)
    size += s.raw.length + 3
  }
  const out = parts.reverse().join(' | ')
  return out.length > PIPE_IN_MAX ? out.slice(-PIPE_IN_MAX) : out
}
