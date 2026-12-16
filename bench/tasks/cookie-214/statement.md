# Add `stringify`, the counterpart of `parse`

`cookie.parse(str)` turns an HTTP `Cookie` request header into an object of name/value pairs,
but the package has no function for the opposite direction. `serialize` exists, but it builds a
single `Set-Cookie` response header with attributes, which is a different header. Someone who
wants to build a `Cookie` header (for example in an HTTP client or a test) has to join the pairs
by hand and loses the package's validation.

Add a public `stringify(cookies, options?)` function that mirrors `parse`:

- It takes an object mapping cookie names to string values and returns them as one `Cookie`
  header, each pair written as `name=value` and the pairs joined with `"; "`, in the object's
  key order. `stringify({ a: "foo", b: "bar" })` returns `"a=foo; b=bar"`.
- Entries whose value is `undefined` are skipped.
- Values are encoded with `options.encode` when given, and with `encodeURIComponent` otherwise.
- An invalid cookie name throws a `TypeError` whose message starts with
  `cookie name is invalid`; a value that is still not a valid cookie value after encoding throws
  a `TypeError` whose message starts with `cookie val is invalid`.

Export a type for the object of cookies that both `parse` returns and `stringify` accepts, and
an options type for `stringify`. Document the new function in the README.
`parse` and `serialize` must behave exactly as before.
