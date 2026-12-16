# A path that ends in the delimiter should not also accept a doubled delimiter

In `path-to-regexp`, a route that already ends with the delimiter, such as `/about/` or
`/test/`, produces a regular expression that ends with the literal slash *and then* the optional
trailing slash that every route gets. The result is that the route accepts a doubled delimiter:
`match("/test/")("/test//")` succeeds and reports the matched path as `/test//`.

For example, `pathToRegexp("/about/").regexp` today is `/^(?:\/about\/)(?:\/$)?$/i`. A route
should end with one trailing delimiter, either the one written in the path or the optional one,
never both.

Wanted behaviour:

- With the default options, a path ending in the delimiter matches the same path with exactly
  one trailing delimiter (`/test/` matches `/test/`), still rejects the path without it
  (`/test`), and no longer matches the doubled form (`/test//` returns `false`).
- With `end: false`, matching `/test//` against `/test/` still succeeds as a prefix match, but
  the reported `path` is `/test/` (the single delimiter), not `/test//`.
- Routes that do not end in the delimiter, routes built from arrays of paths, and routes with
  optional groups keep their current behaviour, including the optional trailing delimiter when
  `trailing` is enabled.
