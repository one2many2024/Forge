# Opt-in `405 Method Not Allowed` middleware

Hono answers 404 when a path exists only for other methods. Add an opt-in middleware, `methodNotAllowed`, exported from a new entry point `hono/method-not-allowed` (in the package and JSR export maps), that turns such a 404 into a 405.

Usage: `app.use(methodNotAllowed({ app }))`, optionally with `onMethodNotAllowed: (c, allowedMethods) => Response` for a custom response. The middleware's environment type is inferred from `app`.

Behaviour, after the downstream chain produced a 404:

- If other methods are registered for the request path, respond `405` with body `Method Not Allowed` and an `Allow` header listing them in registration order, comma-separated, without duplicates; a `GET` route implies `HEAD` right after it (e.g. `GET, HEAD, POST, DELETE`). Parameterised and overlapping routes count; routes registered with `app.all()` do not; explicit `HEAD`-only routes are not advertised. Method names are compared case-sensitively, custom methods are supported.
- A HEAD request on a path that has no GET route gets a 405.
- An intentional 404 from a handler registered for the request method, or from the error handler, is kept. A not-found response with a status other than 404 is left unchanged.
- Representation headers of the replaced 404 (e.g. `Content-Length`, a stale `Allow`) are not carried over; other downstream headers are kept.
- The 405 is assigned as the response, not thrown, so `onError` is not invoked and outer middleware see the final status.
- Works for routes mounted with `app.route()` and when installed inside a sub-app.
