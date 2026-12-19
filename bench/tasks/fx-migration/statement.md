# Note titles

Notes only have a body, so lists of notes are hard to scan. Give every note a title.

Wanted behaviour:

- Add the title as a new migration (do not edit the existing ones). The column is required: after
  the migration, no note is without a title, and a title is at most 80 characters.
- Existing notes are backfilled from their body. The title is the first line of the body that
  still has text once surrounding whitespace and any leading `#` heading marks are removed, cut
  to its first 80 characters. A body with no such line gives the title `Untitled`. For example,
  a body of `"\n  ## Weekly sync \n- item"` gets the title `Weekly sync`.
- The same rule applies to every note saved later without a title, whichever code writes it,
  including background jobs and plain SQL inserts that do not know about titles.
- `createNote` accepts an optional `title`. A given title is stored trimmed and cut to 80
  characters; a missing or blank one is derived from the body by the rule above.
- `createNote` and `listNotes` return the title with each note, and the `Note` type includes it.
