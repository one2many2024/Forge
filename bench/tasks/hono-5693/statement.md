# `hono/handler` entry point with `composeHandlers()`

With `defineHandler(mw, handler)`, if `handler` throws, the code after `await next()` in `mw` never runs; with `app.get(path, mw, handler)` it does, because the app turns the error into the `onError` response and then unwinds the middleware. File-based routing frameworks only have `defineHandler()`.

Add a new entry point `hono/handler` (in the package and JSR export maps) exporting `defineHandler()`, `defineMiddleware()` and a new `composeHandlers(...middleware, handler?)`. Keep the helper's source next to the other helpers, one module per function named after it in kebab-case, plus an index. `hono/factory` then exports only `Factory`, `createFactory` and `createMiddleware`; `createFactory()`'s own `defineHandler`/`defineMiddleware` methods are unchanged, and the `hono` entry point is unchanged.

`composeHandlers()`:

- Returns one value usable in `app.get(path, composed)` or `app.use(composed)`; no spread needed. With a single argument it returns that argument itself.
- When registered on an app, the parts are registered one by one, exactly as if passed separately (`app.routes` shows each part), and behave identically: order, `c.var` typing, and the code after `next()` running with the `onError` response when the handler throws.
- When called directly with `(c, next)` outside an app registration, it still works: middleware-only compositions call `next`; a thrown error is handled by the `onError` of the innermost (sub-)app currently around the call, the response is placed in `c.res` and `c.error` is set so middleware unwinds. If the Context carries no error handler, the error is rethrown.
- RPC client types (`hc`, `InferResponseType`) are preserved.
- `defineHandler()` with middleware gets the same behaviour.
