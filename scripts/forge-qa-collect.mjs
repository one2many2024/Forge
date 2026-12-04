// forge-qa-collect.mjs — Preview QA's per-page collection: navigates one page to one route and
// turns what the browser reported into findings (console errors, page errors, failed requests,
// horizontal overflow, rtl contradictions), tagged with their source origin, ignore rules
// applied, every message scrubbed of the bypass secret before it is kept.
//
// Imported by forge-qa-run.mjs. Dependency-free; `page` is a Playwright Page (or a fake in
// tests). Nothing runs on import.

import { findingSignature } from './forge-qa-findings.mjs'

const MAX_RTL_FINDINGS = 10
const REGEX_ENTRY_RE = /^\/(.+)\/([a-z]*)$/
const ORIGIN_ENTRY_RE = /^https?:\/\/[^/]+$/i
const STACK_URL_RE = /\bhttps?:\/\/[^\s)]+/

// pageProbe runs INSIDE the page (page.evaluate), so it must be self-contained. It reports
// overflow on <html>/<body>, and on a dir="rtl" document the elements whose computed direction,
// text-align or float contradicts it (skipping anything inside an explicit dir="ltr", code or
// form fields, where ltr is intended).
export function pageProbe(maxRtl) {
  const out = { overflow: [], rtl: [] }
  for (const el of [document.documentElement, document.body]) {
    if (el && el.scrollWidth > el.clientWidth) {
      out.overflow.push({ selector: el.tagName.toLowerCase(), scrollWidth: el.scrollWidth, clientWidth: el.clientWidth })
    }
  }
  if ((document.documentElement.getAttribute('dir') || '').toLowerCase() !== 'rtl' || !document.body) return out
  const selectorOf = (start) => {
    const parts = []
    let el = start
    for (let depth = 0; el && el.nodeType === 1 && depth < 4; depth++) {
      let part = el.tagName.toLowerCase()
      if (el.id) { parts.unshift(`${part}#${CSS.escape(el.id)}`); break }
      part += [...el.classList].slice(0, 2).map((c) => `.${CSS.escape(c)}`).join('')
      const parent = el.parentElement
      const same = parent ? [...parent.children].filter((c) => c.tagName === el.tagName) : []
      if (same.length > 1) part += `:nth-of-type(${same.indexOf(el) + 1})`
      parts.unshift(part)
      el = parent
    }
    return parts.join(' > ')
  }
  const els = document.body.querySelectorAll('*')
  for (let i = 0; i < els.length && i < 3000 && out.rtl.length < maxRtl; i++) {
    const el = els[i]
    if (el.closest('[dir="ltr" i],code,pre,kbd,samp,script,style,svg,input,textarea,select')) continue
    const cs = getComputedStyle(el)
    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
    let why = null
    if (cs.float === 'left') why = 'float: left in an rtl document'
    else if (hasText && cs.direction === 'ltr') why = 'computed direction is ltr in an rtl document'
    else if (hasText && cs.textAlign === 'left') why = 'text-align: left in an rtl document'
    if (why) out.rtl.push({ selector: selectorOf(el), why })
  }
  return out
}

const originOf = (url, fallback) => {
  try {
    const o = new URL(url).origin
    return o && o !== 'null' ? o : fallback
  } catch { return fallback }
}

function stackOrigin(stack, fallback) {
  const frames = String(stack ?? '').split('\n').slice(1).join('\n')
  const m = frames.match(STACK_URL_RE)
  return m ? originOf(m[0], fallback) : fallback
}

// Compiles qa.ignore once: an origin (exact), a /regex/flags (on the message), or plain text
// (substring of the message). Invalid regexes were already dropped by readQaConfig.
export function makeIgnore(entries) {
  const tests = (entries ?? []).map((e) => {
    if (ORIGIN_ENTRY_RE.test(e)) { const o = originOf(e, e); return (f) => f.origin === o }
    const m = e.match(REGEX_ENTRY_RE)
    if (m) { const re = new RegExp(m[1], m[2]); return (f) => re.test(f.message) }
    return (f) => f.message.includes(e)
  })
  return (f) => tests.some((t) => t(f))
}

function attachCollectors(page) {
  const ev = { console: [], pageErrors: [], responses: [], failed: [] }
  const isMainNav = (req) => Boolean(req?.isNavigationRequest?.() && req.frame?.() === page.mainFrame?.())
  page.on('console', (m) => {
    if (m.type() === 'error') ev.console.push({ text: String(m.text()), url: m.location?.()?.url ?? '' })
  })
  page.on('pageerror', (e) => ev.pageErrors.push({ message: String(e?.message ?? e), stack: String(e?.stack ?? '') }))
  page.on('response', (r) => {
    const status = r.status()
    if (status >= 400) ev.responses.push({ url: String(r.url()), status, nav: isMainNav(r.request?.()) })
  })
  page.on('requestfailed', (q) => {
    ev.failed.push({ url: String(q.url()), error: String(q.failure?.()?.errorText ?? 'request failed'), nav: isMainNav(q) })
  })
  return ev
}

// rawFindings → [{ type, origin, message, selector, main, requestUrl }], before ignore rules.
function rawFindings(ev, { doc, probe, previewOrigin }) {
  const out = []
  if (doc.error) out.push({ type: 'request-failed', origin: previewOrigin, message: `navigation failed: ${doc.error} ${doc.url}`, main: true, requestUrl: doc.url })
  else if (doc.status !== null && doc.status >= 400) {
    out.push({ type: 'request-failed', origin: originOf(doc.finalUrl, previewOrigin), message: `HTTP ${doc.status} ${doc.finalUrl}`, main: true, requestUrl: doc.finalUrl })
  }
  for (const c of ev.console) out.push({ type: 'console-error', origin: originOf(c.url, previewOrigin), message: c.text })
  for (const e of ev.pageErrors) out.push({ type: 'page-error', origin: stackOrigin(e.stack, previewOrigin), message: e.message })
  const isDoc = (x) => x.nav || x.url === doc.finalUrl || x.url === doc.url
  for (const r of ev.responses) {
    if (!isDoc(r)) out.push({ type: 'request-failed', origin: originOf(r.url, previewOrigin), message: `HTTP ${r.status} ${r.url}`, requestUrl: r.url })
  }
  for (const f of ev.failed) {
    if (!(isDoc(f) && doc.error)) out.push({ type: 'request-failed', origin: originOf(f.url, previewOrigin), message: `${f.error} ${f.url}`, requestUrl: f.url })
  }
  for (const o of probe?.overflow ?? []) {
    out.push({ type: 'overflow', origin: previewOrigin, selector: o.selector, message: `horizontal overflow on <${o.selector}>: scrollWidth ${o.scrollWidth} > clientWidth ${o.clientWidth}` })
  }
  for (const r of probe?.rtl ?? []) out.push({ type: 'rtl', origin: previewOrigin, selector: r.selector, message: `rtl: ${r.why}` })
  return out
}

const SEVERITY = { 'console-error': 'MEDIUM', 'page-error': 'MEDIUM', 'request-failed': 'MEDIUM', overflow: 'MEDIUM', rtl: 'LOW' }

function severityOf(f, thirdParty) {
  if (thirdParty) return 'LOW'
  if (f.type === 'request-failed' && f.main) return 'HIGH'
  return SEVERITY[f.type] ?? 'MEDIUM'
}

async function navigate(page, url) {
  try {
    const resp = await page.goto(url, { waitUntil: 'load' })
    return { url, status: resp ? resp.status() : null, finalUrl: resp?.url?.() ?? url, error: null }
  } catch (e) {
    return { url, status: null, finalUrl: url, error: String(e?.message ?? e).split('\n')[0] }
  }
}

// collectRow(page, { url, previewOrigin, qa, scrub, log, idleTimeoutMs }) →
// { httpStatus, findings: [{ signature, type, severity, origin, thirdParty, message, selector }], ignored }.
export async function collectRow(page, { url, previewOrigin, qa, scrub, log, idleTimeoutMs }) {
  const ev = attachCollectors(page)
  const doc = await navigate(page, url)
  if (!doc.error) {
    // networkidle may never come (polling, analytics); the load event already fired, so a
    // missed idle only means late requests may go unrecorded.
    await page.waitForLoadState('networkidle', { timeout: idleTimeoutMs }).catch(() => log('forge-qa: networkidle not reached; continuing'))
  }
  let probe
  if (!doc.error) {
    try { probe = await page.evaluate(pageProbe, MAX_RTL_FINDINGS) } catch (e) { log(scrub(`forge-qa: layout probe failed on ${url}: ${e?.message ?? e}`)) }
  }
  const ignore = makeIgnore(qa.ignore)
  let ignored = 0
  const findings = []
  for (const f of rawFindings(ev, { doc, probe, previewOrigin })) {
    if (f.requestUrl && qa.ignoreRequests.some((s) => f.requestUrl.includes(s))) { ignored++; continue }
    if (ignore(f)) { ignored++; continue }
    const thirdParty = f.origin !== previewOrigin
    const kept = { type: f.type, severity: severityOf(f, thirdParty), origin: f.origin, thirdParty, message: scrub(f.message), selector: f.selector ?? null }
    findings.push({ signature: findingSignature(kept), ...kept })
  }
  return { httpStatus: doc.status, findings, ignored }
}
