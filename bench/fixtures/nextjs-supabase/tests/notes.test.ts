import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { asUser } from '../lib/db.ts'
import { archiveNote, createNote, listNotes } from '../lib/notes.ts'
import { createUser, freshDb, seedProject, type TestUser } from './helpers/db.ts'

let db: PGlite
let alice: TestUser
let project: string

before(async () => {
  db = await freshDb()
  alice = await createUser(db, 'alice@example.test')
  project = await seedProject(db, alice.id)
})
after(() => db.close())

test('notes are created by the signed-in author and listed newest first', async () => {
  // Separate transactions: created_at defaults to now(), the transaction's start time.
  await asUser(db, alice.id, (q) => createNote(q, { projectId: project, authorId: alice.id, body: 'one' }))
  await new Promise((resolve) => setTimeout(resolve, 20))
  await asUser(db, alice.id, (q) => createNote(q, { projectId: project, authorId: alice.id, body: 'two' }))
  const notes = await asUser(db, alice.id, (q) => listNotes(q, project))
  assert.deepEqual(
    notes.map((n) => n.body),
    ['two', 'one'],
  )
  assert.ok(notes.every((n) => n.author_id === alice.id))
})

test('archived notes are not listed', async () => {
  const remaining = await asUser(db, alice.id, async (q) => {
    const note = await createNote(q, { projectId: project, authorId: alice.id, body: 'gone' })
    assert.equal(await archiveNote(q, note.id, new Date()), true)
    assert.equal(await archiveNote(q, note.id, new Date()), false)
    return listNotes(q, project)
  })
  assert.ok(!remaining.some((n) => n.body === 'gone'))
})
