# res.sendFile() should honour the application's etag setting

Express lets an application turn off automatic ETag generation with `app.disable('etag')` (or
`app.set('etag', false)`). That setting is respected by `res.send()` and friends, but files served
through `res.sendFile()` still always carry an `ETag` header. Users who disabled ETags (for example
because a cache layer or CDN handles validation, or to avoid leaking file metadata) have no way to
stop them on file responses, short of removing the header by hand. This has been requested in the
issue tracker for a long time.

Wanted behaviour:

- When the application's `etag` setting is disabled, responses produced by `res.sendFile()` have no
  `ETag` header.
- When the setting is enabled (the default), `res.sendFile()` keeps sending an `ETag` exactly as it
  does today.
- An explicit `etag` option passed by the caller in the `res.sendFile(path, options)` options should
  still be able to decide for that call.
- Everything else about `res.sendFile()` (status codes, 404 for missing files and directories,
  callbacks, headers options) is unchanged.

Mention the new behaviour in the project's history file.
