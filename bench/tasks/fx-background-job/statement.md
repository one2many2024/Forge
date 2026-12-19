# Daily digest email

Project owners want a short daily email listing how much was written in their projects the day
before. Add it as a background job.

Export `runDailyDigest(deps, options?)` from `jobs/daily-digest.ts`, taking the same `deps` as the
existing purge job and an optional `{ date: 'YYYY-MM-DD' }`. It resolves to exactly
`{ date, queued }`: the UTC day it summarised and how many emails this run queued.

- The day is the given date or, by default, the UTC calendar day before `deps.now()`. A date that
  is not a real `YYYY-MM-DD` day is rejected with an error.
- A note counts for a day when it was created during that UTC day and is not archived, whoever
  wrote it.
- Every owner with at least one counted note in their projects gets one email, sent to their
  account address through the email outbox, with template `daily-digest` and payload exactly
  `{ date, projects: [{ projectId, name, newNotes }] }`, listing only projects with counted notes,
  sorted by name. Owners with nothing that day get no email.
- The job is safe to run again: whatever the number of runs for a day, sequential or overlapping,
  an owner never receives two digests for the same day.
- Add the `daily-digest` template to the templates the email sender knows, showing the day and
  each project with its count.
- Run it through the existing cron route as `daily-digest` (the route answers with the job's
  result) and schedule it once a day.
