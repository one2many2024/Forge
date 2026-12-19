# Add a `filterQuery` utility

Users regularly need to drop some query parameters from a URL while keeping the rest, for example
to remove tracking parameters or to keep only an allow-list of keys. Today this means calling
`getQuery`, deleting keys by hand and rebuilding the URL, which is easy to get wrong.

Add a new exported function `filterQuery(input, predicate)` to the package's public API.

- `input` is a URL or path string.
- `predicate` is a function called for each query parameter with the parameter's key (and its
  value as a second argument); returning `true` keeps the parameter, `false` removes it.
- It returns the URL with only the kept parameters in its query string. The rest of the URL is
  unchanged.
- If no parameter is kept, the `?` is removed as well, so no empty query string is left behind.
- An input without a query string is returned as it is.

Examples, with a predicate that keeps every key except `bar`:

- `/foo` gives `/foo`
- `/foo?bar=1` gives `/foo`
- `/foo?bar=1&baz=2` gives `/foo?baz=2`

Document the new function in the README next to the other query utilities. Existing query
helpers (`getQuery`, `withQuery`, `parseQuery`, `stringifyQuery`) must behave as before.
