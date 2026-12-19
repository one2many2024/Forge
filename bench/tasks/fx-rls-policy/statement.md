# Let shared-project members in

Owners can already add other users to a project in `project_members` with the role `viewer` or
`editor`, but the database ignores those rows: a member still sees nothing of the project. Make
sharing work at the database level, as a new migration, enforced by row level security like the
existing owner rules.

Wanted behaviour, for a user acting as themselves (role `authenticated`):

- A member (viewer or editor) sees the shared project, including through the existing project
  API, and all of its notes. They still see nothing of the owner's other projects.
- An editor can add notes to the shared project as themselves (never in someone else's name) and
  can edit the notes they wrote. They cannot edit other people's notes.
- A viewer cannot add, edit or delete notes.
- Members cannot rename the project, and cannot add, change or remove memberships. Only the owner
  manages memberships, as today.
- A member can see their own membership row, but not who else is a member.
- A user who is not a member sees nothing, as today. Removing a membership takes the access away
  immediately.

As with the current rules, a forbidden insert is rejected by row level security, and a forbidden
update or delete affects no rows. Everything the owner can do today keeps working.
