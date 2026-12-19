import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { makeProjectsHandlers } from '../app/api/projects/handlers.ts'
import { makeProjectHandlers } from '../app/api/projects/[id]/handlers.ts'
import { createUser, ctx, depsFor, freshDb, request, seedProject, type TestUser } from './helpers/db.ts'

let db: PGlite
let alice: TestUser
let bob: TestUser

before(async () => {
  db = await freshDb()
  alice = await createUser(db, 'alice@example.test')
  bob = await createUser(db, 'bob@example.test')
})
after(() => db.close())

test('listing and creating projects requires a session', async () => {
  const h = makeProjectsHandlers(depsFor(db, null))
  assert.equal((await h.GET(request('/api/projects'))).status, 401)
  assert.equal((await h.POST(request('/api/projects', { method: 'POST', json: { name: 'x' } }))).status, 401)
})

test('a user creates a project and sees it in their list', async () => {
  const h = makeProjectsHandlers(depsFor(db, alice))
  const res = await h.POST(request('/api/projects', { method: 'POST', json: { name: 'Roadmap' } }))
  assert.equal(res.status, 201)
  const { project } = await res.json()
  assert.equal(project.name, 'Roadmap')
  assert.equal(project.owner_id, alice.id)
  const list = await (await h.GET(request('/api/projects'))).json()
  assert.ok(list.projects.some((p: { id: string }) => p.id === project.id))
})

test('a project without a name is rejected', async () => {
  const h = makeProjectsHandlers(depsFor(db, alice))
  const res = await h.POST(request('/api/projects', { method: 'POST', json: {} }))
  assert.equal(res.status, 400)
})

test("another user's project is not found", async () => {
  const id = await seedProject(db, alice.id, 'Private')
  const asBob = makeProjectHandlers(depsFor(db, bob))
  assert.equal((await asBob.GET(request(`/api/projects/${id}`), ctx({ id }))).status, 404)
  const asAlice = makeProjectHandlers(depsFor(db, alice))
  const res = await asAlice.GET(request(`/api/projects/${id}`), ctx({ id }))
  assert.equal(res.status, 200)
  assert.equal((await res.json()).project.name, 'Private')
})

test('a malformed project id is not found', async () => {
  const h = makeProjectHandlers(depsFor(db, alice))
  assert.equal((await h.GET(request('/api/projects/nope'), ctx({ id: 'nope' }))).status, 404)
})
