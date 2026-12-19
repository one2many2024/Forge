# Parse `Set-Cookie` headers, with mirrored function names

Users keep passing a `Set-Cookie` header to `parse()` and are surprised that attributes such as
`HttpOnly` or `Secure` vanish (issue #200): `parse` reads a `Cookie` request header, and the
package has no reader for `Set-Cookie`. Add one, and name the four functions so they pair up.

- `parseCookie(str, options?)` and `stringifyCookie(obj, options?)` handle the `Cookie` header
  (`stringifyCookie` is the function currently exported as `stringify`).
- `stringifySetCookie` is today's `serialize`. Besides `(name, value, options?)` it accepts
  `({ name, value, ...attributes }, options?)`, where `options` carries only `encode`.
- New `parseSetCookie(str, options?)` returns `{ name, value }` plus whichever attributes were
  present and valid: `expires` (`Date`), `maxAge` (integer, may be negative), `domain`, `path`,
  `httpOnly`/`secure`/`partitioned` (`true`), and `sameSite`/`priority` as lower-case
  `"strict" | "lax" | "none"` / `"low" | "medium" | "high"`. Attribute names are
  case-insensitive; invalid dates, non-numeric or partly numeric max-ages, unknown SameSite or
  Priority values and unknown attributes are dropped. Names and values are trimmed, the value
  is decoded with `decode` (default URL-decoding), text without `=` is the value with name `""`,
  and empty `;` segments are skipped.
- `parse` and `serialize` remain as the very same functions as `parseCookie` and
  `stringifySetCookie`.
