# Path traversal in the downloads example

Express ships example applications that many people copy into real projects. The `downloads`
example serves files from its `files` directory under the URL prefix `/files/`, taking the file name
from the request path and passing it to `res.download()`.

The file name is joined onto the directory without any check, so a request such as
`GET /files/../index.js` escapes the `files` directory and downloads the example's own source code.
In a copied application the same pattern lets a visitor read arbitrary files the process can access
(reported in the issue tracker as a privilege elevation / path traversal problem).

Wanted behaviour:

- A request under `/files/` whose path resolves outside the example's `files` directory (for example
  `/files/../index.js`) is refused with status `403 Forbidden`, and no file content is sent.
- Legitimate downloads keep working exactly as before: files such as `/files/amazing.txt` and files in
  subdirectories such as `/files/notes/groceries.txt` download with a `Content-Disposition`
  attachment header, and a missing file still answers `404` with the example's usual message.
- Use a small, well-tested library for resolving the path safely rather than hand-written string
  checks; if you add one, add it as a development dependency with a pinned version, like the other
  example dependencies.
