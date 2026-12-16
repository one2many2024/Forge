# Export a dedicated error class for invalid paths

`path-to-regexp` already reports invalid paths with a `TypeError` whose message ends with the
original path and a pointer to the documentation, for example
`Unexpected END at index 7, expected }: /{:foo,; visit https://git.new/pathToRegexpError for info`.
Callers who want to react to these errors programmatically have nothing to check except the
message text, and they cannot get the offending path back without parsing that message.

Add a public, exported `PathError` class for these errors:

- `new PathError(message, originalPath)` builds the full message itself: the given message,
  then `: <originalPath>` when a path is known, then
  `; visit https://git.new/pathToRegexpError for info`. When `originalPath` is `undefined` the
  `: <path>` part is left out.
- It is a subclass of `TypeError`, so existing `instanceof TypeError` checks keep working.
- It exposes the path it was given as a public `originalPath` property (`undefined` when not
  known).

Every error that `parse` and `pathToRegexp` (and the functions built on them) raise for a
malformed path should be a `PathError`. While doing this, make the "missing text between two
parameters" error name what it is about: it should read `Missing text before "bar" param`
(with the offending parameter's name). The stack trace of a thrown error must still show the
caller's code within its first few lines, as it does today.
