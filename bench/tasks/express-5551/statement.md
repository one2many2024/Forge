# Open redirect: res.location() rewrites the host of malformed URLs

Applications commonly redirect to a URL taken from the request, after checking it against an
allow list, for example by parsing it and comparing the host with `google.com`. Express then sets the
`Location` header through `res.location()` / `res.redirect()`, which percent-encodes the URL first.

For some malformed absolute URLs this encoding changes which host the URL points to. A URL such as
`http://google.com\@apple.com` is seen by the application's check as having host `google.com`, but
the encoded value Express writes into `Location` is interpreted by browsers as pointing to
`apple.com`. An attacker can therefore bypass a correctly written allow list and turn the
application into an open redirect.

Wanted behaviour:

- For absolute `http://` or `https://` URLs (the scheme check is case-insensitive, e.g. `HTTP://`
  too), if encoding would change the host the URL refers to, `res.location()` must not alter the
  URL: it sets the `Location` header to the value exactly as given. The same holds if the URL cannot
  be parsed.
- Ordinary URLs keep being encoded as today: unsafe characters are percent-encoded, existing
  percent-escapes are left alone, and `http://google.com` and `http://google.com/` stay as given.
- `res.redirect()` gets the same protection, since it relies on `res.location()`.

Prepare it as a release of the 4.x line: bump the package version to the next minor version and add a
history entry.
