import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { asUser } from '../lib/db.ts'
import { createUser, freshDb, seedNote, seedProject, type TestUser } from './helpers/db.ts'

let db: PGlite
let alice: TestUser
let bob: TestUser
let project: string

before(async () => {
  db = await freshDb()
  alice = await createUser(db, 'alice@example.test')
  bob = await createUser(db, 'bob@example.test')
  project = await seedProject(db, alice.id, 'Alpha')
  await seedNote(db, { projectId: project, authorId: alice.id, body: 'first' })
})
after(() => db.close())

test('an owner sees their projects and notes', async () => {
  const rows = await asUser(db, alice.id, async (q) => ({
    projects: (await q.query('select id from public.projects')).rows.length,
    notes: (await q.query('select id from public.notes')).rows.length,
  }))
  assert.deepEqual(rows, { projects: 1, notes: 1 })
})

test('another user sees nothing of them', async () => {
  const rows = await asUser(db, bob.id, async (q) => ({
    projects: (await q.query('select id from public.projects')).rows.length,
    notes: (await q.query('select id from public.notes')).rows.length,
  }))
  assert.deepEqual(rows, { projects: 0, notes: 0 })
})

test('another user cannot add a note to the project', async () => {
  await assert.rejects(
    asUser(db, bob.id, (q) =>
      q.query('insert into public.notes (project_id, author_id, body) values ($1, $2, $3)', [project, bob.id, 'x']),
    ),
    /row-level security/,
  )
})

test('a user cannot create a project for someone else', async () => {
  await assert.rejects(
    asUser(db, bob.id, (q) => q.query('insert into public.projects (owner_id, name) values ($1, $2)', [alice.id, 'x'])),
    /row-level security/,
  )
})

test('nobody can read the email outbox as a user', async () => {
  await db.query(`insert into public.email_outbox (to_email, template) values ('a@example.test', 'welcome')`)
  await assert.rejects(
    asUser(db, alice.id, (q) => q.query('select id from public.email_outbox')),
    /permission denied/,
  )
})
