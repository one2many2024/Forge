# Escape backslashes in the `WWW-Authenticate` realm

When an authentication middleware rejects a request, Hono sends a `WWW-Authenticate` header containing the configured `realm` (and, for the JWT/JWK middleware, an `error_description`) as an HTTP quoted-string. Today only double quotes in those values are escaped. A backslash is copied through as-is, so a realm ending in `\` escapes the closing quote and produces a malformed header, and a backslash elsewhere changes what clients read back. An application cannot rely on a realm value round-tripping correctly.

Per the quoted-string rules (RFC 9110), both `"` and `\` must be escaped with a preceding backslash. Fix this for every middleware that emits the header:

- `basicAuth()` (`hono/basic-auth`): with `realm: 'my "api"\'` a 401 response carries `Basic realm="my \"api\"\\"`.
- `bearerAuth()` (`hono/bearer-auth`): same realm gives `Bearer realm="my \"api\"\\"`.
- `jwt()` (`hono/jwt`) and `jwk()` (`hono/jwk`): a realm such as `my\api\` is sent as `realm="my\api\\"`, and the same escaping applies to `error_description`; the rest of the header (`error="invalid_request"`, etc.) is unchanged.

Realms without quotes or backslashes must produce exactly the same header as before.
