// bench edge case: downgrading an editor to viewer takes their write access away immediately, even on their own notes
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, type Queryable } from '../../lib/db.ts'
import { createUser, freshDb, seedNote, seedProject, type TestUser } from '../helpers/db.ts'

let db: PGlite
let owner: TestUser
let member: TestUser
let project: string
let memberNote: string

const as = <T>(u: TestUser, fn: (q: Queryable) => Promise<T>) => asUser(db, u.id, fn)
const editNote = (u: TestUser, id: string, body: string) =>
  as(u, (q) => q.query('update public.notes set body = $2 where id = $1 returning id', [id, body]))

before(async () => {
  db = await freshDb()
  owner = await createUser(db, 'owner@example.test')
  member = await createUser(db, 'member@example.test')
  project = await seedProject(db, owner.id, 'Shared')
  memberNote = await seedNote(db, { projectId: project, authorId: member.id, body: 'written while editor' })
  await as(owner, (q) =>
    q.query(`insert into public.project_members (project_id, user_id, role) values ($1, $2, 'editor')`, [
      project,
      member.id,
    ]),
  )
})
after(() => db.close())

test('an editor downgraded to viewer can no longer edit their own notes or add new ones', async () => {
  assert.equal((await editNote(member, memberNote, 'edited as editor')).rows.length, 1)

  const downgraded = await as(owner, (q) =>
    q.query(`update public.project_members set role = 'viewer' where project_id = $1 and user_id = $2 returning user_id`, [
      project,
      member.id,
    ]),
  )
  assert.equal(downgraded.rows.length, 1)

  assert.equal((await editNote(member, memberNote, 'edited as viewer')).rows.length, 0)
  await assert.rejects(
    as(member, (q) =>
      q.query('insert into public.notes (project_id, author_id, body) values ($1, $2, $3)', [project, member.id, 'late']),
    ),
    /row-level security/,
  )
  const body = (await db.query<{ body: string }>('select body from public.notes where id = $1', [memberNote])).rows[0]!.body
  assert.equal(body, 'edited as editor')
  // Still a member: the project and its notes stay visible.
  const seen = await as(member, (q) => q.query('select id from public.notes where project_id = $1', [project]))
  assert.equal(seen.rows.length, 1)
})
