#!/usr/bin/env node
// egress-proxy.mjs — the benchmark containers' only way out (PROTOCOL-AMENDMENT-2026-12-17 §4).
//
// Run containers sit on an internal Docker network with no route out; this proxy sits on that
// network AND on the bridge. It tunnels HTTPS (CONNECT) to an exact host:port allowlist and refuses
// everything else with 403, without dialling the refused target. Plain-HTTP proxying is refused.
// Every decision is logged as one JSON line on stdout.
//
//   node egress-proxy.mjs [--port 3128] [--allow host:port,host:port]
//
// Two instances run (PROTOCOL v2 §4): the arms' proxy with DEFAULT_ALLOW (registry + Anthropic API) and
// the grader's with GRADER_ALLOW (OpenAI API only). The OpenAI host is never on an arm's allowlist.
import http from 'node:http'
import net from 'node:net'
import { fileURLToPath } from 'node:url'

export const DEFAULT_ALLOW = Object.freeze(['registry.npmjs.org:443', 'api.anthropic.com:443'])
export const GRADER_ALLOW = Object.freeze(['api.openai.com:443'])

// isAllowed('host:port', allow) -> exact, case-insensitive match on host and port.
export function isAllowed(target, allow = DEFAULT_ALLOW) {
  const m = /^([a-z0-9.-]+):(\d{1,5})$/i.exec(String(target || ''))
  if (!m) return false
  const want = `${m[1].toLowerCase()}:${Number(m[2])}`
  return allow.some((a) => String(a).toLowerCase() === want)
}

export function createProxy({ allow = DEFAULT_ALLOW, log = (e) => console.log(JSON.stringify(e)) } = {}) {
  const server = http.createServer((req, res) => {
    log({ t: new Date().toISOString(), action: 'deny', target: String(req.url).slice(0, 200), why: 'plain HTTP is not proxied' })
    res.writeHead(403, { 'content-type': 'text/plain' }).end('forbidden by the benchmark egress allowlist\n')
  })
  server.on('connect', (req, client, head) => {
    const target = String(req.url || '')
    client.on('error', () => {})
    if (!isAllowed(target, allow)) {
      log({ t: new Date().toISOString(), action: 'deny', target: target.slice(0, 200) })
      client.end('HTTP/1.1 403 Forbidden\r\ncontent-type: text/plain\r\n\r\nforbidden by the benchmark egress allowlist\n')
      return
    }
    const i = target.lastIndexOf(':')
    const upstream = net.connect(Number(target.slice(i + 1)), target.slice(0, i), () => {
      log({ t: new Date().toISOString(), action: 'allow', target })
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head && head.length) upstream.write(head)
      upstream.pipe(client)
      client.pipe(upstream)
    })
    upstream.on('error', (e) => {
      log({ t: new Date().toISOString(), action: 'error', target, error: e.code || e.message })
      if (client.writable) client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n')
    })
    client.on('close', () => upstream.destroy())
  })
  return server
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const i = process.argv.indexOf('--port')
  const port = i > 0 ? Number(process.argv[i + 1]) : 3128
  const a = process.argv.indexOf('--allow')
  const allow = a > 0 ? String(process.argv[a + 1]).split(',').filter(Boolean) : DEFAULT_ALLOW
  createProxy({ allow }).listen(port, '0.0.0.0', () => console.log(JSON.stringify({ t: new Date().toISOString(), action: 'listening', port, allow })))
}
