# Reject a wildcard value that would produce an empty path

In `path-to-regexp`, the function returned by `compile()` for a pattern with a wildcard
(for example `compile("/*foo")`) currently accepts an array whose only element is the empty
string. Calling it with `{ foo: [""] }` quietly returns `"/"`, a path that the very same pattern
can never match: `match("/*foo")("/")` is `false`. The caller's value is lost without any error.

A wildcard can only ever match one or more characters, so there is no legitimate input that
compiles a wildcard to nothing. Treat this case the way an empty array is already treated: the
compiled path function should throw a `TypeError` with the message
`Expected "foo" to be a non-empty array` (with the wildcard's own name in place of `foo`) whenever
the values supplied for a wildcard would join into an empty string.

Arrays that contain at least one non-empty segment (for example `["123"]` or `["123", "xyz"]`)
must keep compiling exactly as they do today, and the existing errors for a missing value, a
non-array value or a non-string element must not change. This is the array counterpart of the
recent change that made `compile` reject an empty string for an ordinary named parameter.
