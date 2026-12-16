# Serialise object values in query strings instead of `[object Object]`

When `withQuery` (or the query stringifying helpers behind it) is given a query value that is a
plain object, or an array whose items are objects, the value is converted with the default string
conversion. The URL ends up containing `[object Object]`, which loses all the data:

`withQuery("http://localhost:3000", { filters: [{ id: 1 }, { name: "ufo" }] })` currently yields
`...?filters=[object+Object]&filters=[object+Object]`.

There is no standard for nested query values, so the requested behaviour is the simplest useful
one: an object value is serialised as JSON, and that JSON text is then encoded with the same
query-value encoding the library already applies to ordinary strings. This applies to nested
objects and to arrays inside an object value too, so for example

- `withQuery("/", { param: { a: { nested: { object: 123 } } } })` produces a `param` value that
  decodes to `{"a":{"nested":{"object":123}}}`
- `withQuery("/", { param: { a: [{ obj: 1 }, { obj: 2 }] } })` produces a `param` value that
  decodes to `{"a":[{"obj":1},{"obj":2}]}`

Strings, numbers, booleans, `undefined` handling, empty values and arrays of plain values must
keep their current output exactly, including how repeated keys are written for arrays.
