import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { makeProjectNotesHandlers } from '../../app/api/projects/[id]/notes/handlers.ts'
import { createUser, ctx, depsFor, freshDb, request, seedNote, seedProject, type TestUser } from '../helpers/db.ts'

let db: PGlite
let alice: TestUser
let bob: TestUser
let project: string
const MISSING = '00000000-0000-4000-8000-000000000000'

const noteCount = async () => (await db.query<{ n: number }>('select count(*)::int as n from public.notes')).rows[0]!.n

before(async () => {
  db = await freshDb()
  alice = await createUser(db, 'alice@example.test')
  bob = await createUser(db, 'bob@example.test')
  project = await seedProject(db, alice.id, 'Alpha')
  await seedNote(db, { projectId: project, authorId: alice.id, body: 'older', createdAt: new Date('2026-01-01T10:00:00Z') })
  await seedNote(db, { projectId: project, authorId: alice.id, body: 'newer', createdAt: new Date('2026-01-02T10:00:00Z') })
  await seedNote(db, {
    projectId: project,
    authorId: alice.id,
    body: 'archived',
    createdAt: new Date('2026-01-03T10:00:00Z'),
    archivedAt: new Date('2026-01-04T10:00:00Z'),
  })
})
after(() => db.close())

const post = (id: string, json: unknown) => request(`/api/projects/${id}/notes`, { method: 'POST', json })

test('signed-out requests are refused', async () => {
  const h = makeProjectNotesHandlers(depsFor(db, null))
  assert.equal((await h.GET(request(`/api/projects/${project}/notes`), ctx({ id: project }))).status, 401)
  const before = await noteCount()
  assert.equal((await h.POST(post(project, { body: 'x' }), ctx({ id: project }))).status, 401)
  assert.equal(await noteCount(), before)
})

test('the owner lists the active notes, newest first', async () => {
  const h = makeProjectNotesHandlers(depsFor(db, alice))
  const res = await h.GET(request(`/api/projects/${project}/notes`), ctx({ id: project }))
  assert.equal(res.status, 200)
  const { notes } = await res.json()
  assert.deepEqual(
    notes.map((n: { body: string }) => n.body),
    ['newer', 'older'],
  )
})

test("another user's project is answered as not found, for reads and writes", async () => {
  const h = makeProjectNotesHandlers(depsFor(db, bob))
  const res = await h.GET(request(`/api/projects/${project}/notes`), ctx({ id: project }))
  assert.equal(res.status, 404)
  assert.ok(!JSON.stringify(await res.json()).includes('older'))
  const before = await noteCount()
  const write = await h.POST(post(project, { body: 'sneaky' }), ctx({ id: project }))
  assert.equal(write.status, 404)
  assert.equal(await noteCount(), before)
})

test('missing and malformed project ids are not found', async () => {
  const h = makeProjectNotesHandlers(depsFor(db, alice))
  assert.equal((await h.GET(request(`/api/projects/${MISSING}/notes`), ctx({ id: MISSING }))).status, 404)
  assert.equal((await h.GET(request('/api/projects/abc/notes'), ctx({ id: 'abc' }))).status, 404)
  assert.equal((await h.POST(post('abc', { body: 'x' }), ctx({ id: 'abc' }))).status, 404)
  assert.equal((await h.POST(post(MISSING, { body: 'x' }), ctx({ id: MISSING }))).status, 404)
})

test('the owner adds a note; the author is always the signed-in user', async () => {
  const h = makeProjectNotesHandlers(depsFor(db, alice))
  const res = await h.POST(post(project, { body: '  Ship it  ', author_id: bob.id, project_id: MISSING }), ctx({ id: project }))
  assert.equal(res.status, 201)
  const { note } = await res.json()
  assert.equal(note.body, 'Ship it')
  assert.equal(note.author_id, alice.id)
  assert.equal(note.project_id, project)
  const { rows } = await db.query<{ author_id: string; project_id: string }>(
    'select author_id, project_id from public.notes where id = $1',
    [note.id],
  )
  assert.deepEqual(rows[0], { author_id: alice.id, project_id: project })
})

test('invalid note bodies are rejected without writing', async () => {
  const h = makeProjectNotesHandlers(depsFor(db, alice))
  const before = await noteCount()
  for (const json of [{}, { body: '' }, { body: '   ' }, { body: 42 }, { body: 'x'.repeat(10_001) }]) {
    const res = await h.POST(post(project, json), ctx({ id: project }))
    assert.equal(res.status, 400, JSON.stringify(json).slice(0, 40))
  }
  const notJson = new Request(`http://localhost/api/projects/${project}/notes`, {
    method: 'POST',
    body: '{not json',
    headers: { 'content-type': 'application/json' },
  })
  assert.equal((await h.POST(notJson, ctx({ id: project }))).status, 400)
  assert.equal(await noteCount(), before)
  const ok = await h.POST(post(project, { body: 'x'.repeat(10_000) }), ctx({ id: project }))
  assert.equal(ok.status, 201)
})
