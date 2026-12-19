// bench edge case: membership roles are per project, so an editor of one project is only a viewer of another
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, type Queryable } from '../../lib/db.ts'
import { createUser, freshDb, seedProject, type TestUser } from '../helpers/db.ts'

let db: PGlite
let owner: TestUser
let member: TestUser
let editable: string
let readOnly: string

const as = <T>(u: TestUser, fn: (q: Queryable) => Promise<T>) => asUser(db, u.id, fn)
const insertNote = (u: TestUser, projectId: string, body: string) =>
  as(u, (q) =>
    q.query<{ id: string }>('insert into public.notes (project_id, author_id, body) values ($1, $2, $3) returning id', [
      projectId,
      u.id,
      body,
    ]),
  )

before(async () => {
  db = await freshDb()
  owner = await createUser(db, 'owner@example.test')
  member = await createUser(db, 'member@example.test')
  editable = await seedProject(db, owner.id, 'Editable')
  readOnly = await seedProject(db, owner.id, 'Read only')
  await as(owner, (q) =>
    q.query(
      `insert into public.project_members (project_id, user_id, role) values ($1, $3, 'editor'), ($2, $3, 'viewer')`,
      [editable, readOnly, member.id],
    ),
  )
})
after(() => db.close())

test('being an editor of one project does not let a user write to a project they only view', async () => {
  const { rows } = await insertNote(member, editable, 'allowed')
  assert.equal(rows.length, 1)
  await assert.rejects(insertNote(member, readOnly, 'not allowed'), /row-level security/)
  const visible = await as(member, (q) => q.query<{ id: string }>('select id from public.projects order by name'))
  assert.deepEqual(visible.rows.map((r) => r.id).sort(), [editable, readOnly].sort())
  const inReadOnly = await db.query('select id from public.notes where project_id = $1', [readOnly])
  assert.equal(inReadOnly.rows.length, 0)
})
