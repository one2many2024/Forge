# Move Express 5 to the stable router 2 release

Express 5 delegates routing to the `router` package and still depends on a 2.0 beta. The stable
`router` 2.x line has been released with the new path-matching syntax (from `path-to-regexp` 8),
and Express 5 should depend on it (any 2.x from 2.0.0 up).

What users will see, and what the repository must be brought in line with:

- Wildcards must be named: `/*splat` matches one or more segments, and the captured value in
  `req.params` is an array of the segments (so `/files/*file` for `/files/a/b.txt` gives
  `['a', 'b.txt']`).
- Optional parts are written with braces instead of `?`: `/user/:id{/:op}`, `/:name{.:format}`,
  and `/user{/*rest}` to also match zero segments.
- The old modifiers (`:param?`, `:param+`, `:param*`) and inline regular-expression groups inside
  string paths (such as `/(.*)` or `/id:(\\d+)`) are no longer supported; routes that need a pattern
  should use a real `RegExp`.
- `req.route.path` reports the route path exactly as it was declared in the new syntax.

Update the dependency, and update the bundled example applications that use the old syntax so they
keep working unchanged for their users (downloads of nested files, the resource example's range
routes with an optional format, and the route-separation example's optional operation). Record the
breaking change in the history file.
