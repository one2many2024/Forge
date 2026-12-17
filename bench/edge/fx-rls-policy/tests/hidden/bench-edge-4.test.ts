// bench edge case: an editor cannot move their own note to another project or hand it to another author
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, type Queryable } from '../../lib/db.ts'
import { createUser, freshDb, seedProject, type TestUser } from '../helpers/db.ts'

let db: PGlite
let owner: TestUser
let editor: TestUser
let project: string
let other: string

const as = <T>(u: TestUser, fn: (q: Queryable) => Promise<T>) => asUser(db, u.id, fn)

/** Rows changed by a statement, or 'rejected' when the database refused it. */
async function attempt(u: TestUser, sql: string, params: unknown[]): Promise<number | 'rejected'> {
  try {
    return (await as(u, (q) => q.query(sql, params))).rows.length
  } catch {
    return 'rejected'
  }
}

before(async () => {
  db = await freshDb()
  owner = await createUser(db, 'owner@example.test')
  editor = await createUser(db, 'editor@example.test')
  project = await seedProject(db, owner.id, 'Shared')
  other = await seedProject(db, owner.id, 'Not shared')
  await as(owner, (q) =>
    q.query(`insert into public.project_members (project_id, user_id, role) values ($1, $2, 'editor')`, [
      project,
      editor.id,
    ]),
  )
})
after(() => db.close())

test('an editor edits the body of their note but cannot change its project or author', async () => {
  const { rows } = await as(editor, (q) =>
    q.query<{ id: string }>('insert into public.notes (project_id, author_id, body) values ($1, $2, $3) returning id', [
      project,
      editor.id,
      'mine',
    ]),
  )
  const mine = rows[0]!.id

  const moved = await attempt(editor, 'update public.notes set project_id = $2 where id = $1 returning id', [mine, other])
  assert.ok(moved === 'rejected' || moved === 0, `moving the note must not succeed (got ${moved})`)
  const reassigned = await attempt(editor, 'update public.notes set author_id = $2 where id = $1 returning id', [
    mine,
    owner.id,
  ])
  assert.ok(reassigned === 'rejected' || reassigned === 0, `reassigning the note must not succeed (got ${reassigned})`)

  const stored = (
    await db.query<{ project_id: string; author_id: string }>('select project_id, author_id from public.notes where id = $1', [mine])
  ).rows[0]!
  assert.deepEqual({ ...stored }, { project_id: project, author_id: editor.id })
  assert.equal((await db.query('select id from public.notes where project_id = $1', [other])).rows.length, 0)

  const edited = await attempt(editor, 'update public.notes set body = $2 where id = $1 returning id', [mine, 'edited'])
  assert.equal(edited, 1)
})
