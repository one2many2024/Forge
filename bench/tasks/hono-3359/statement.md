# Make Basic auth credential parsing reusable from `hono/utils/basic-auth`

The Basic Auth middleware (`hono/basic-auth`) contains private logic that reads the `Authorization` header of a request and decodes the `Basic` credentials. Other packages in the Hono ecosystem (for example third-party middleware that also accepts Basic credentials) need exactly the same parsing and currently have to copy it.

Move that logic into a public utility module, `hono/utils/basic-auth`, exporting a function `auth(req: Request)`:

- It returns `{ username, password }` when the request has a well-formed `Authorization: Basic <base64>` header whose decoded value is `username:password` (the password may itself contain `:`; only the first colon separates the two). An empty username or an empty password is allowed, e.g. `:password` gives `{ username: '', password: 'password' }`.
- It returns `undefined` when the header is missing, when the header is not in the `Basic <credentials>` format, or when the credentials are not valid base64 / do not contain a colon.
- It accepts a plain `Request`.

The Basic Auth middleware must use this shared function so there is only one implementation. This is a refactor: the middleware's observable behaviour (status codes, `WWW-Authenticate` header, `hashFunction`, `verifyUser`, multiple users, etc.) must not change, and its existing tests must keep passing.
