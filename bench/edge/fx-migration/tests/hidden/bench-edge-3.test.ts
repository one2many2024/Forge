// bench edge case: plain SQL can never leave a note with a NULL title or a title longer than 80 characters
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { createUser, freshDb, seedNote, seedProject, type TestUser } from '../helpers/db.ts'

let db: PGlite
let user: TestUser
let project: string
let note: string

/** Runs a statement as the service; a statement the database refuses is fine here. */
async function attempt(sql: string, params: unknown[]): Promise<void> {
  try {
    await db.query(sql, params)
  } catch {
    // Refusing the write is an acceptable way to keep the invariant.
  }
}

before(async () => {
  db = await freshDb()
  user = await createUser(db, 'writer@example.test')
  project = await seedProject(db, user.id)
  note = await seedNote(db, { projectId: project, authorId: user.id, body: 'Existing\nbody' })
})
after(() => db.close())

test('no write leaves a note without a title or with an over-long one', async () => {
  await attempt('insert into public.notes (project_id, author_id, title, body) values ($1, $2, $3, $4)', [
    project,
    user.id,
    'T'.repeat(81),
    'body',
  ])
  await attempt('update public.notes set title = null where id = $1', [note])
  await attempt('update public.notes set title = $2 where id = $1', [note, 'U'.repeat(120)])

  const { rows } = await db.query<{ title: string | null; len: number | null }>(
    'select title, char_length(title) as len from public.notes',
  )
  assert.ok(rows.length >= 1)
  for (const row of rows) {
    assert.notEqual(row.title, null)
    assert.ok(row.len! >= 1 && row.len! <= 80, `title length ${row.len} is within 1..80`)
  }
})
