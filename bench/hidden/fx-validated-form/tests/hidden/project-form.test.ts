import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { submitProjectForm } from '../../app/projects/new/submit.ts'
import { makeProjectsHandlers } from '../../app/api/projects/handlers.ts'
import { createUser, depsFor, freshDb, request, seedProject, type TestUser } from '../helpers/db.ts'

let db: PGlite
let alice: TestUser
let bob: TestUser

const form = (fields: Record<string, string>) => {
  const fd = new FormData()
  for (const [k, v] of Object.entries(fields)) fd.set(k, v)
  return fd
}
const projectCount = async () => (await db.query<{ n: number }>('select count(*)::int as n from public.projects')).rows[0]!.n
// The result is a discriminated union; tests read it loosely.
type Loose = { status: string; projectId?: string; formError?: string; fieldErrors?: Record<string, string[] | undefined>; values?: Record<string, string> }
const submit = async (user: TestUser | null, fields: Record<string, string>) =>
  (await submitProjectForm(depsFor(db, user), form(fields))) as Loose

before(async () => {
  db = await freshDb()
  alice = await createUser(db, 'alice@example.test')
  bob = await createUser(db, 'bob@example.test')
  await seedProject(db, alice.id, 'Roadmap')
})
after(() => db.close())

test('a valid submission creates the project with trimmed values', async () => {
  const state = await submit(alice, { name: '  Launch plan  ', description: '  Q3 launch  ' })
  assert.equal(state.status, 'ok')
  assert.ok(state.projectId)
  const { rows } = await db.query<{ owner_id: string; name: string; description: string | null }>(
    'select owner_id, name, description from public.projects where id = $1',
    [state.projectId],
  )
  assert.deepEqual(rows[0], { owner_id: alice.id, name: 'Launch plan', description: 'Q3 launch' })
})

test('a blank description is stored as no description', async () => {
  const state = await submit(alice, { name: 'No description', description: '    ' })
  assert.equal(state.status, 'ok')
  const { rows } = await db.query<{ description: string | null }>('select description from public.projects where id = $1', [
    state.projectId,
  ])
  assert.equal(rows[0]!.description, null)
  const missing = await submit(alice, { name: 'Description field absent' })
  assert.equal(missing.status, 'ok')
})

test('a missing or blank name is a field error and nothing is saved', async () => {
  const before = await projectCount()
  const cases: Array<Record<string, string>> = [{ description: 'x' }, { name: '', description: 'x' }, { name: '    ', description: 'x' }]
  for (const fields of cases) {
    const state = await submit(alice, fields)
    assert.equal(state.status, 'error')
    assert.ok(state.fieldErrors?.name?.length, 'name has an error message')
    assert.equal(state.fieldErrors?.description, undefined)
  }
  assert.equal(await projectCount(), before)
})

test('length limits: name 80, description 500', async () => {
  const before = await projectCount()
  const tooLong = await submit(alice, { name: 'n'.repeat(81), description: 'd'.repeat(501) })
  assert.equal(tooLong.status, 'error')
  assert.ok(tooLong.fieldErrors?.name?.length)
  assert.ok(tooLong.fieldErrors?.description?.length)
  assert.equal(await projectCount(), before)
  const atLimit = await submit(alice, { name: 'n'.repeat(80), description: 'd'.repeat(500) })
  assert.equal(atLimit.status, 'ok')
  const padded = await submit(alice, { name: `  ${'p'.repeat(80)}  ` })
  assert.equal(padded.status, 'ok', 'limits apply after trimming')
})

test('the submitted values come back on error so the form can be re-filled', async () => {
  const state = await submit(alice, { name: '', description: '  keep me ' })
  assert.equal(state.status, 'error')
  assert.equal(state.values?.description, '  keep me ')
  assert.equal(state.values?.name, '')
})

test("a name the user already uses (ignoring case and spaces) is a field error; other users' names are free", async () => {
  const dup = await submit(alice, { name: '  roadMAP ' })
  assert.equal(dup.status, 'error')
  assert.ok(dup.fieldErrors?.name?.length)
  const other = await submit(bob, { name: 'Roadmap' })
  assert.equal(other.status, 'ok')
})

test('a signed-out submission is refused with a form error', async () => {
  const before = await projectCount()
  const state = await submit(null, { name: 'Anonymous' })
  assert.equal(state.status, 'error')
  assert.ok(state.formError)
  assert.equal(await projectCount(), before)
})

test('the projects API applies the same rules', async () => {
  const h = makeProjectsHandlers(depsFor(db, alice))
  const post = (json: unknown) => h.POST(request('/api/projects', { method: 'POST', json }))
  const before = await projectCount()

  const blank = await post({ name: '   ' })
  assert.equal(blank.status, 400)
  assert.ok((await blank.json()).fieldErrors.name.length)

  const long = await post({ name: 'ok', description: 'd'.repeat(501) })
  assert.equal(long.status, 400)
  assert.ok((await long.json()).fieldErrors.description.length)

  const dup = await post({ name: 'ROADMAP' })
  assert.equal(dup.status, 400)
  assert.ok((await dup.json()).fieldErrors.name.length)
  assert.equal(await projectCount(), before)

  const ok = await post({ name: '  Via API ', description: '' })
  assert.equal(ok.status, 201)
  const { project } = await ok.json()
  assert.equal(project.name, 'Via API')
  assert.equal(project.description, null)
})
