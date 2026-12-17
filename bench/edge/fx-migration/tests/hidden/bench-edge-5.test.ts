// bench edge case: a body of only heading marks and blank (CRLF) lines gives Untitled, and later lines are not used past the first text line
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { asUser } from '../../lib/db.ts'
import { createNote, listNotes } from '../../lib/notes.ts'
import { createUser, freshDb, seedProject, type TestUser } from '../helpers/db.ts'

let db: PGlite
let user: TestUser
let project: string

before(async () => {
  db = await freshDb()
  user = await createUser(db, 'writer@example.test')
  project = await seedProject(db, user.id)
})
after(() => db.close())

test('derived titles for heading-only bodies and CRLF bodies', async () => {
  const marksOnly = await db.query<{ title: string }>(
    'insert into public.notes (project_id, author_id, body) values ($1, $2, $3) returning title',
    [project, user.id, '#\r\n## \r\n   ###\r\n\t\r\n'],
  )
  assert.equal(marksOnly.rows[0]!.title, 'Untitled')

  const crlf = await asUser(db, user.id, (q) =>
    createNote(q, { projectId: project, authorId: user.id, body: '\r\n## CRLF heading\r\nSecond line\r\n' }),
  )
  assert.equal(crlf.title, 'CRLF heading')

  const listed = await asUser(db, user.id, (q) => listNotes(q, project))
  assert.deepEqual(listed.map((n) => n.title).sort(), ['CRLF heading', 'Untitled'])
})
