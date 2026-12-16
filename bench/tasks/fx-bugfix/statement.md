# Bug: archived notes disappear the next night

**Reported by a user:** "I archived a few notes yesterday afternoon so they would be out of the
way, expecting to be able to bring them back for a month like the help page says. This morning
they are gone for good. A colleague says the same happened to notes she archived just an hour
before the nightly cleanup."

**Expected:** an archived note is kept for 30 days after it was archived (or for the retention
period the cleanup is run with) and is only deleted once that period has passed. Notes that are
not archived are never deleted by the cleanup, however old they are.

**Actual:** the nightly cleanup (the `purge-archived-notes` job) deletes archived notes that were
archived only hours or days earlier. Notes archived well over a month ago are deleted as
expected, which is probably why nobody noticed sooner.

The cleanup's reported result (how many notes it deleted and the cutoff it used) should match what
it actually did.
