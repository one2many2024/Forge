# Validate the new-project form

The "New project" form accepts anything: blank names, names with stray spaces, very long
descriptions, and a second project with the same name. Add proper validation, shown in the form,
and apply the same rules to `POST /api/projects`.

Export `submitProjectForm(deps, formData)` from `app/projects/new/submit.ts`. It validates and
saves one submission and returns the form state; the server action uses it, redirects to the new
project on success and otherwise re-renders the form with the errors next to their fields and the
submitted values filled back in.

Rules:

- `name`: trimmed, required, at most 80 characters after trimming, and different from the names
  of the user's other projects, ignoring case. Other users' project names do not matter.
- `description`: optional, trimmed, at most 500 characters after trimming; blank is stored as no
  description (`null`).
- Signed-out submissions are refused and nothing is saved.

The returned state is one of:

- `{ status: 'ok', projectId }` after the project was saved with the trimmed values;
- `{ status: 'error', fieldErrors, values, formError? }`, where `fieldErrors` maps `name` and/or
  `description` to a list of messages (only fields with problems appear), `values` holds the raw
  submitted `name` and `description` strings (`''` when absent), and `formError` is a message for
  problems not tied to a field, such as being signed out.

`POST /api/projects` answers invalid input with 400 and a JSON body whose `fieldErrors` uses the
same shape, and stores names and descriptions the same way.
