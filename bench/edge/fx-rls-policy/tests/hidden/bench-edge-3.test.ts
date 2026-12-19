// bench edge case: a member cannot remove their own membership or delete the shared project
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, type Queryable } from '../../lib/db.ts'
import { createUser, freshDb, seedProject, type TestUser } from '../helpers/db.ts'

let db: PGlite
let owner: TestUser
let viewer: TestUser
let editor: TestUser
let project: string

const as = <T>(u: TestUser, fn: (q: Queryable) => Promise<T>) => asUser(db, u.id, fn)

before(async () => {
  db = await freshDb()
  owner = await createUser(db, 'owner@example.test')
  viewer = await createUser(db, 'viewer@example.test')
  editor = await createUser(db, 'editor@example.test')
  project = await seedProject(db, owner.id, 'Shared')
  await as(owner, (q) =>
    q.query(
      `insert into public.project_members (project_id, user_id, role) values ($1, $2, 'viewer'), ($1, $3, 'editor')`,
      [project, viewer.id, editor.id],
    ),
  )
})
after(() => db.close())

test('members cannot delete their membership or the project', async () => {
  for (const m of [viewer, editor]) {
    const left = await as(m, (q) =>
      q.query('delete from public.project_members where project_id = $1 and user_id = $2 returning user_id', [
        project,
        m.id,
      ]),
    )
    assert.equal(left.rows.length, 0)
    const dropped = await as(m, (q) => q.query('delete from public.projects where id = $1 returning id', [project]))
    assert.equal(dropped.rows.length, 0)
  }
  const memberships = await db.query('select user_id from public.project_members where project_id = $1', [project])
  assert.equal(memberships.rows.length, 2)
  const projects = await db.query('select id from public.projects where id = $1', [project])
  assert.equal(projects.rows.length, 1)
  for (const m of [viewer, editor]) {
    const seen = await as(m, (q) => q.query<{ id: string }>('select id from public.projects'))
    assert.deepEqual(
      seen.rows.map((r) => r.id),
      [project],
    )
  }
})
