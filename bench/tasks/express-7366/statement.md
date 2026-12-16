# Conditional revalidation for QUERY requests

Express decides whether a cached response is still current through `req.fresh` (and its inverse
`req.stale`). Today only `GET` and `HEAD` requests are ever considered fresh. A request made with the
HTTP `QUERY` method (the safe, idempotent, cacheable method with a request body, standardised by the
IETF) is always treated as stale, so a client that revalidates a cached `QUERY` result with a
matching `If-None-Match` header still receives the full `200` response instead of `304 Not Modified`.

Wanted behaviour:

- A `QUERY` request whose conditional headers match the response's validators (for example an
  `If-None-Match` equal to the response `ETag`) is fresh: `req.fresh` is `true`, and a response sent
  with `res.send()` becomes a `304 Not Modified`, even though the request carries a body.
- A `QUERY` request whose validators do not match is not fresh: `req.fresh` is `false` and the full
  response is sent with status `200`.
- Behaviour for `GET` and `HEAD` is unchanged, and other methods such as `POST` are still never
  considered fresh.

On Node.js versions where the `QUERY` method is not available the existing behaviour does not need
to change. Record the change in the project's history file as the project usually does.
