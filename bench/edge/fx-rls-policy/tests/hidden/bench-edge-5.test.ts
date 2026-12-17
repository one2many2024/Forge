// bench edge case: the project list API includes a shared project for its member and nothing else of the owner
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { asUser } from '../../lib/db.ts'
import { makeProjectsHandlers } from '../../app/api/projects/handlers.ts'
import { createUser, depsFor, freshDb, request, seedProject, type TestUser } from '../helpers/db.ts'

let db: PGlite
let owner: TestUser
let viewer: TestUser
let stranger: TestUser
let shared: string
let unshared: string
let viewerOwn: string

before(async () => {
  db = await freshDb()
  owner = await createUser(db, 'owner@example.test')
  viewer = await createUser(db, 'viewer@example.test')
  stranger = await createUser(db, 'stranger@example.test')
  shared = await seedProject(db, owner.id, 'Shared')
  unshared = await seedProject(db, owner.id, 'Not shared')
  viewerOwn = await seedProject(db, viewer.id, 'Viewer own')
  await asUser(db, owner.id, (q) =>
    q.query(`insert into public.project_members (project_id, user_id, role) values ($1, $2, 'viewer')`, [shared, viewer.id]),
  )
})
after(() => db.close())

const listIds = async (u: TestUser) => {
  const res = await makeProjectsHandlers(depsFor(db, u)).GET(request('/api/projects'))
  assert.equal(res.status, 200)
  const body = (await res.json()) as { projects: Array<{ id: string }> }
  return body.projects.map((p) => p.id).sort()
}

test('GET /api/projects lists shared projects for members only', async () => {
  assert.deepEqual(await listIds(viewer), [shared, viewerOwn].sort())
  assert.deepEqual(await listIds(owner), [shared, unshared].sort())
  assert.deepEqual(await listIds(stranger), [])
})
