// The protocol's identity: SHA-256 of bench/PROTOCOL.md with line endings normalised, so a CRLF
// checkout hashes the same as the committed LF file.
import crypto from 'node:crypto'
export const protocolHashOf = (text) => crypto.createHash('sha256').update(String(text).replace(/\r\n/g, '\n')).digest('hex')
