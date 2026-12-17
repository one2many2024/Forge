// Frozen edge-case tests (PROTOCOL v2 §4.3). bench/edge/<task>/<repo-relative path> holds 3-5 tests per
// drawn task, authored before any run; bench/edge/MANIFEST.json lists each with its SHA-256, whether it
// passes on the reference (it must) and whether it fails on the pre-task base. The protocol states
// edgeHash(manifest); a change to any file, or to the list, is detected.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
// Line endings normalised, as for the protocol, so a CRLF checkout hashes as the committed LF file.
export const fileSha = (buf) => sha(Buffer.from(String(buf).replace(/\r\n/g, '\n')))

export function loadEdgeManifest(benchDir) {
  return JSON.parse(fs.readFileSync(path.join(benchDir, 'edge', 'MANIFEST.json'), 'utf8'))
}

export function edgeHash(man) {
  const rows = []
  for (const id of Object.keys(man.tasks).sort()) for (const e of man.tasks[id]) rows.push([id, e.path, e.sha256])
  rows.sort((a, b) => (a.join('\u0000') < b.join('\u0000') ? -1 : 1))
  return sha(JSON.stringify(rows))
}

function walk(dir, base = dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, base, out)
    else out.push(path.relative(base, p).replace(/\\/g, '/'))
  }
  return out
}

// verifyEdgeFiles(benchDir, man) -> problems (empty = every file matches the manifest, nothing extra).
export function verifyEdgeFiles(benchDir, man) {
  const p = []
  if (man.hash !== edgeHash(man)) p.push(`manifest hash ${String(man.hash).slice(0, 12)}… is not the hash of its list`)
  for (const [id, list] of Object.entries(man.tasks)) {
    const dir = path.join(benchDir, 'edge', id)
    const listed = new Set(list.map((e) => e.path))
    for (const e of list) {
      const f = path.join(dir, e.path)
      if (!fs.existsSync(f)) { p.push(`${id}/${e.path} is missing`); continue }
      if (fileSha(fs.readFileSync(f)) !== e.sha256) p.push(`${id}/${e.path} hash differs from the manifest`)
    }
    for (const rel of walk(dir)) if (!listed.has(rel)) p.push(`${id}/${rel} is not in the manifest`)
  }
  return p
}

// edgeContents(benchDir, taskId) -> [{ path, buf }] (LF), verified against the manifest.
export function edgeContents(benchDir, taskId, man = loadEdgeManifest(benchDir)) {
  return (man.tasks[taskId] || []).map((e) => {
    const buf = Buffer.from(fs.readFileSync(path.join(benchDir, 'edge', taskId, e.path), 'utf8').replace(/\r\n/g, '\n'))
    if (sha(buf) !== e.sha256) throw new Error(`edge test ${taskId}/${e.path} changed after the freeze`)
    return { path: e.path, buf }
  })
}
