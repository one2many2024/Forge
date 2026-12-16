# Remove catastrophic backtracking from generated route regexps (6.x line)

On the 6.x release line of `path-to-regexp`, a route with two parameters separated by
non-delimiter text, such as `/:a-:b` or `/:x{/foobar/:y}?-:z`, compiles to a regular expression
whose groups can overlap. A crafted request path makes the regexp backtrack exponentially and
blocks the event loop (a ReDoS reported against routers that still depend on 6.x). Fix it on
this line without moving users to the 8.x syntax.

Required behaviour:

- A parameter with no custom pattern must not be able to swallow the text that introduces it.
  Its default pattern stays `[^\/#\?]+?` (for the configured delimiter) when that text is empty
  or contains a delimiter character; otherwise the pattern returned by `parse()` becomes
  `(?:(?!<text>)[^\/#\?])+?`, where `<text>` is the parameter's prefix, or, when it has none, the
  literal text immediately before it, escaped for a regexp. So `/:test.:format` now matches
  `/route.html.json` as `route.html` + `json`.
- Two parameters with no text between them are rejected: `pathToRegexp("/:x:y")` throws
  `TypeError: Must have text between two parameters, missing text after "x"`.
- A parameter repeated with `*` or `+` that has neither a prefix nor a suffix is rejected:
  `pathToRegexp("/foo:x*")` throws `TypeError: Can not repeat "x" without a prefix and suffix`.

Custom parameter patterns are left untouched.
