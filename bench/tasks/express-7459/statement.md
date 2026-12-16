# res.send() stops producing an ETag when Transfer-Encoding is set

A recent fix made `res.send()` leave out the `Content-Length` header when the application has already
set a `Transfer-Encoding` header on the response, because the two headers must not be sent together.
That part is correct and must stay.

However, since that fix, responses that carry a `Transfer-Encoding` header no longer get the
automatic `ETag` either. For example, an application that does
`res.set('Transfer-Encoding', 'chunked').send('hello')` now receives no `ETag` header, while the same
response without `Transfer-Encoding` gets the usual weak ETag. Caching and conditional requests
(`If-None-Match`, `304 Not Modified`) silently stop working for such routes.

Wanted behaviour:

- When `Transfer-Encoding` is present, `res.send()` still does not add `Content-Length`, and still
  keeps the `Transfer-Encoding` header.
- The automatic ETag is generated exactly as it would be without `Transfer-Encoding`: same value,
  governed by the application's `etag` setting as usual.
- The body is sent unchanged and everything else about `res.send()` (status, content type,
  freshness handling, HEAD requests) behaves as before.
