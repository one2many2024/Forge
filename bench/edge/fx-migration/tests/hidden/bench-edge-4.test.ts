// bench edge case: createNote trims a given title (spaces, tabs, newlines) before cutting it to 80 characters
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { asUser } from '../../lib/db.ts'
import { createNote } from '../../lib/notes.ts'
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

test('given titles are trimmed then cut, and whitespace-only titles fall back to the body', async () => {
  const make = (title: string, body = '# From body\nx') =>
    asUser(db, user.id, (q) => createNote(q, { projectId: project, authorId: user.id, body, title }))

  assert.equal((await make('\t Spaced title \n')).title, 'Spaced title')
  assert.equal((await make('A'.repeat(80))).title, 'A'.repeat(80))
  assert.equal((await make('B'.repeat(81))).title, 'B'.repeat(80))
  assert.equal((await make(`   ${'C'.repeat(90)}   `)).title, 'C'.repeat(80))
  assert.equal((await make('\t\n \r\n')).title, 'From body')
  assert.equal((await make('', '')).title, 'Untitled')
})
