# res.send() must not add Content-Length when Transfer-Encoding is set

HTTP forbids a message from carrying both a `Content-Length` and a `Transfer-Encoding` header. When an
application sets a `Transfer-Encoding` header itself and then calls `res.send()`, Express currently
adds a `Content-Length` header anyway. The resulting response has both headers, which strict clients,
proxies and load balancers may reject or misinterpret (it is also a classic ingredient of request
smuggling problems).

Wanted behaviour:

- If the response already has a `Transfer-Encoding` header when `res.send()` is called, Express does
  not set `Content-Length`. This holds for any transfer coding, for example `chunked`, `compress`,
  `deflate` or `gzip`, and also for an empty body.
- The `Transfer-Encoding` header set by the application is kept as is.
- When no `Transfer-Encoding` header is present, `res.send()` keeps setting `Content-Length` exactly as
  it does today, and all other behaviour of `res.send()`, `res.json()` and friends is unchanged.

Add a short entry describing the fix to the project's history file.
