import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { asUser, type Queryable } from '../../lib/db.ts'
import { makeProjectHandlers } from '../../app/api/projects/[id]/handlers.ts'
import { createUser, ctx, depsFor, freshDb, request, seedNote, seedProject, type TestUser } from '../helpers/db.ts'

let db: PGlite
let owner: TestUser
let viewer: TestUser
let editor: TestUser
let stranger: TestUser
let project: string
let other: string
let ownerNote: string

const as = <T>(u: TestUser, fn: (q: Queryable) => Promise<T>) => asUser(db, u.id, fn)
const count = async (u: TestUser, sql: string, params: unknown[] = []) =>
  (await as(u, (q) => q.query(sql, params))).rows.length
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
  viewer = await createUser(db, 'viewer@example.test')
  editor = await createUser(db, 'editor@example.test')
  stranger = await createUser(db, 'stranger@example.test')
  project = await seedProject(db, owner.id, 'Shared')
  other = await seedProject(db, owner.id, 'Not shared')
  ownerNote = await seedNote(db, { projectId: project, authorId: owner.id, body: 'by owner' })
  await seedNote(db, { projectId: other, authorId: owner.id, body: 'private' })
  await as(owner, (q) =>
    q.query(
      `insert into public.project_members (project_id, user_id, role) values ($1, $2, 'viewer'), ($1, $3, 'editor')`,
      [project, viewer.id, editor.id],
    ),
  )
})
after(() => db.close())

test('members see the shared project and its notes, and nothing else of the owner', async () => {
  for (const m of [viewer, editor]) {
    const projects = await as(m, (q) => q.query<{ id: string }>('select id from public.projects'))
    assert.deepEqual(
      projects.rows.map((r) => r.id),
      [project],
    )
    const notes = await as(m, (q) => q.query<{ body: string }>('select body from public.notes'))
    assert.deepEqual(
      notes.rows.map((r) => r.body),
      ['by owner'],
    )
  }
})

test('the project page API serves the shared project to a member', async () => {
  const res = await makeProjectHandlers(depsFor(db, viewer)).GET(request(`/api/projects/${project}`), ctx({ id: project }))
  assert.equal(res.status, 200)
  assert.equal((await res.json()).project.name, 'Shared')
  const hidden = await makeProjectHandlers(depsFor(db, viewer)).GET(request(`/api/projects/${other}`), ctx({ id: other }))
  assert.equal(hidden.status, 404)
})

test('a user who is not a member sees nothing', async () => {
  assert.equal(await count(stranger, 'select id from public.projects'), 0)
  assert.equal(await count(stranger, 'select id from public.notes'), 0)
  assert.equal(await count(stranger, 'select project_id from public.project_members'), 0)
  await assert.rejects(insertNote(stranger, project, 'nope'), /row-level security/)
})

test('a viewer cannot add or change notes', async () => {
  await assert.rejects(insertNote(viewer, project, 'nope'), /row-level security/)
  const updated = await as(viewer, (q) =>
    q.query('update public.notes set body = $2 where id = $1 returning id', [ownerNote, 'changed']),
  )
  assert.equal(updated.rows.length, 0)
  const deleted = await as(viewer, (q) => q.query('delete from public.notes where id = $1 returning id', [ownerNote]))
  assert.equal(deleted.rows.length, 0)
})

test('an editor adds notes as themselves and edits only their own', async () => {
  const { rows } = await insertNote(editor, project, 'by editor')
  const mine = rows[0]!.id
  await assert.rejects(
    as(editor, (q) =>
      q.query('insert into public.notes (project_id, author_id, body) values ($1, $2, $3)', [project, owner.id, 'forged']),
    ),
    /row-level security/,
  )
  await assert.rejects(insertNote(editor, other, 'not shared'), /row-level security/)
  const own = await as(editor, (q) => q.query('update public.notes set body = $2 where id = $1 returning id', [mine, 'edited']))
  assert.equal(own.rows.length, 1)
  const theirs = await as(editor, (q) =>
    q.query('update public.notes set body = $2 where id = $1 returning id', [ownerNote, 'hijacked']),
  )
  assert.equal(theirs.rows.length, 0)
  const body = (await db.query<{ body: string }>('select body from public.notes where id = $1', [ownerNote])).rows[0]!.body
  assert.equal(body, 'by owner')
  // The owner sees the editor's note.
  assert.equal(await count(owner, 'select id from public.notes where id = $1', [mine]), 1)
})

test('members cannot rename the project or manage memberships', async () => {
  const renamed = await as(editor, (q) =>
    q.query('update public.projects set name = $2 where id = $1 returning id', [project, 'mine now']),
  )
  assert.equal(renamed.rows.length, 0)
  await assert.rejects(
    as(editor, (q) =>
      q.query(`insert into public.project_members (project_id, user_id, role) values ($1, $2, 'editor')`, [
        project,
        stranger.id,
      ]),
    ),
    /row-level security/,
  )
  const promoted = await as(viewer, (q) =>
    q.query(`update public.project_members set role = 'editor' where user_id = $1 returning user_id`, [viewer.id]),
  )
  assert.equal(promoted.rows.length, 0)
})

test('a member sees their own membership but not the other members', async () => {
  const { rows } = await as(viewer, (q) => q.query<{ user_id: string; role: string }>('select user_id, role from public.project_members'))
  assert.deepEqual(rows, [{ user_id: viewer.id, role: 'viewer' }])
  assert.equal(await count(owner, 'select user_id from public.project_members where project_id = $1', [project]), 2)
})

test('removing a member takes their access away', async () => {
  const gone = await createUser(db, 'former@example.test')
  await as(owner, (q) =>
    q.query(`insert into public.project_members (project_id, user_id, role) values ($1, $2, 'editor')`, [project, gone.id]),
  )
  assert.equal(await count(gone, 'select id from public.projects'), 1)
  await as(owner, (q) => q.query('delete from public.project_members where project_id = $1 and user_id = $2', [project, gone.id]))
  assert.equal(await count(gone, 'select id from public.projects'), 0)
  assert.equal(await count(gone, 'select id from public.notes'), 0)
  await assert.rejects(insertNote(gone, project, 'late'), /row-level security/)
})
