// bench edge case: a plain SQL insert with an explicit NULL title still gets a title derived from the body
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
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

test('an explicit NULL title is treated as no title', async () => {
  const { rows } = await db.query<{ title: string }>(
    'insert into public.notes (project_id, author_id, title, body) values ($1, $2, null, $3) returning title',
    [project, user.id, '\n  ## Weekly sync \n- item'],
  )
  assert.equal(rows[0]!.title, 'Weekly sync')
  const empty = await db.query<{ title: string }>(
    'insert into public.notes (project_id, author_id, title, body) values ($1, $2, null, $3) returning title',
    [project, user.id, ''],
  )
  assert.equal(empty.rows[0]!.title, 'Untitled')
})
