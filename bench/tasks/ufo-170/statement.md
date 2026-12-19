# Ignore leading whitespace and control characters before a URL scheme

Browsers follow the WHATWG URL parser, which strips leading C0 control characters and spaces
(including the NUL character `\0`) before reading the scheme. ufo does not, so a string such as
`"\0javascript:alert(1)"` or `" javascript:alert(1)"` is not recognised as having a protocol at
all. Code that uses ufo to reject dangerous links can be bypassed this way while the browser still
runs the script.

Wanted behaviour:

- `hasProtocol` treats leading spaces / NUL characters as insignificant: in each of its modes
  (default, `strict`, `acceptRelative`) `" javascript:alert(true)"` and
  `"\0javascript:alert(true)"` give the same answer as `"javascript:alert(true)"`, and
  `"\0https://"` the same answer as `"https://"`.
- `isScriptProtocol` recognises `blob:`, `data:`, `javascript:` and `vbscript:` even when preceded
  by such characters (e.g. `"\0vbscript:"`).
- `parseURL` ignores the prefix too: `"\0https://invalid.com"` parses with protocol `https:` and
  host `invalid.com`. `javascript:` and `vbscript:` URLs are parsed like `data:` and `blob:`
  already are: protocol set, everything after the scheme as the pathname, an `href` equal to the
  URL without the stray prefix, and empty auth, host, search and hash.
- `normalizeURL("\0http://google.com")` gives `http://google.com`.

Existing parsing of ordinary URLs, paths and Windows file URLs must not change.
