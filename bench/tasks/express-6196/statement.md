# Drop the `methods` dependency in favour of Node's own list of HTTP methods

Express depends on the small `methods` package to know which HTTP verbs exist (it is what creates
`app.get`, `app.post`, `app.purge` and the other verb methods). That package is essentially a
polyfill for `require('node:http').METHODS` on very old Node.js versions, which Express no longer
supports. It is one more dependency for every user to install and audit.

Wanted outcome:

- The `methods` package is no longer a dependency of Express and is not required anywhere in the
  library.
- The list of HTTP methods Express knows about comes from Node's standard library, in lower case, and
  is exposed by Express's internal utilities module as `methods`, so that
  `require('express/lib/utils').methods` (from inside the repository: `require('./lib/utils').methods`)
  is an array of lower-case method names such as `'get'`, `'post'` and `'delete'`. Code inside the
  repository that needs the list of verbs should use it.
- No public behaviour changes: every verb method on the application (`app.get`, `app.put`, ...,
  `app.all`) and on routers keeps working exactly as before.

Note the change in the project's history file.
