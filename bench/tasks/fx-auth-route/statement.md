# Notes API for a project

The app has an API for projects (`/api/projects`, `/api/projects/[id]`) but none for a project's
notes. Add `GET` and `POST` on `/api/projects/[id]/notes`.

Follow the existing route pattern: export `makeProjectNotesHandlers(deps)` from
`app/api/projects/[id]/notes/handlers.ts`, returning `{ GET, POST }`, each called as
`(request, { params })` like the other project handlers, and wire it up in a `route.ts` next to it.

Wanted behaviour:

- Both methods require a signed-in user; without one, answer 401 and write nothing.
- A project the user cannot see must be indistinguishable from one that does not exist: answer
  404 for it, for a project id that does not exist and for a malformed id, on both methods, and
  never reveal or write any of its notes.
- `GET` answers 200 with `{ notes: [...] }`: the project's notes that are not archived, newest
  first.
- `POST` takes a JSON body `{ "body": "..." }` and answers 201 with `{ note }`. The note text is
  stored trimmed and must be 1 to 10,000 characters after trimming. A missing or non-string body,
  a blank or over-long one, or a request body that is not valid JSON is answered with 400 and
  nothing is written.
- The note's author is always the signed-in user and its project is always the one in the URL,
  whatever else the request body contains.
