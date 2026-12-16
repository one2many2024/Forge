# CSRF middleware should let OPTIONS requests through

Hono's `csrf()` middleware (`hono/csrf`) protects state-changing requests by checking the `Origin` / `Sec-Fetch-Site` of requests that are not "safe". Today it treats `OPTIONS` as unsafe, so an `OPTIONS` request without a matching origin is rejected with 403.

RFC 9110 lists `GET`, `HEAD`, `OPTIONS` and `TRACE` as safe methods, and browsers send `OPTIONS` for CORS preflight requests, which carry no form data and cannot cause the side effects CSRF protection is about. Rejecting them breaks preflights for apps that combine `csrf()` with CORS handling.

Expected behaviour:

- With `app.use('*', csrf())` and an `app.options('/form', ...)` route, an `OPTIONS /form` request is passed to the handler and gets its normal response (e.g. 200 with the handler's body), whatever its origin headers are.
- `GET` and `HEAD` keep passing as before.
- `POST`, `PUT`, `DELETE`, `PATCH` and other unsafe methods keep being checked exactly as before, including the 403 for cross-origin form submissions.
