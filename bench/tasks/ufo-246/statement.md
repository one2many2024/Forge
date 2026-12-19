# `parseURL` strips the leading slash from paths whose second character is a colon

`parseURL` has special handling for Windows file URLs such as `file:///C:/path`, where the slash
before the drive letter is removed so the pathname reads `C:/path`. That handling is applied to
every URL, not only to `file:` URLs, so an ordinary web URL whose path happens to contain a colon
as its second character is corrupted:

`parseURL("https://test.com/t:est")` currently returns the pathname `t:est` instead of `/t:est`.

Wanted behaviour: the drive-letter normalisation applies only to URLs that use the `file:`
protocol. For any other protocol the pathname is kept exactly as written, so the example above
parses with protocol `https:`, host `test.com`, pathname `/t:est`, and empty auth, search and
hash.

Windows file URLs must keep being parsed as they are today, and all other `parseURL` results
(protocol-relative URLs, auth, ports, query strings, fragments, `data:`/`blob:` URLs) must not
change.
