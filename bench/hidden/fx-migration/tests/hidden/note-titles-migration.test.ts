import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { asUser } from '../../lib/db.ts'
import { applyMigrations, listMigrations } from '../../lib/migrate.ts'
import { createNote, listNotes } from '../../lib/notes.ts'
import { createUser, seedProject, type TestUser } from '../helpers/db.ts'

// The migrations that existed before this change; everything else is new.
const EXISTING = ['0001_auth.sql', '0002_projects.sql', '0003_notes.sql', '0004_email_outbox.sql']
const LONG = 'L'.repeat(100)

const BODIES: Array<[string, string]> = [
  ['Plain first line\nsecond line', 'Plain first line'],
  ['\n\n   Indented after blanks  \nmore', 'Indented after blanks'],
  ['# Weekly sync\n- item', 'Weekly sync'],
  ['###   Deep heading   \ntext', 'Deep heading'],
  ['#\n##  \nReal title', 'Real title'],
  ['  \r\n\tTabbed title\t\r\nrest', 'Tabbed title'],
  [`${LONG}\nrest`, 'L'.repeat(80)],
  ['', 'Untitled'],
  ['   \n \n', 'Untitled'],
]

let db: PGlite
let user: TestUser
let project: string
const seeded = new Map<string, string>()

before(async () => {
  db = new PGlite()
  const all = listMigrations()
  for (const f of EXISTING) assert.ok(all.includes(f), `existing migration ${f} is still there`)
  const added = all.filter((f) => !EXISTING.includes(f))
  assert.ok(added.length >= 1, 'a new migration was added')
  await applyMigrations(db, EXISTING)
  user = await createUser(db, 'writer@example.test')
  project = await seedProject(db, user.id)
  for (const [body, expected] of BODIES) {
    const { rows } = await db.query<{ id: string }>(
      'insert into public.notes (project_id, author_id, body) values ($1, $2, $3) returning id',
      [project, user.id, body],
    )
    seeded.set(rows[0]!.id, expected)
  }
  await applyMigrations(db, added)
})
after(() => db.close())

test('existing notes are backfilled with a title derived from their body', async () => {
  const { rows } = await db.query<{ id: string; title: string }>('select id, title from public.notes')
  assert.equal(rows.length, BODIES.length)
  for (const row of rows) assert.equal(row.title, seeded.get(row.id), `title for note ${row.id}`)
})

test('the title column is required', async () => {
  const { rows } = await db.query<{ is_nullable: string }>(
    `select is_nullable from information_schema.columns
      where table_schema = 'public' and table_name = 'notes' and column_name = 'title'`,
  )
  assert.deepEqual(rows, [{ is_nullable: 'NO' }])
})

test('a note inserted later without a title still gets one', async () => {
  const { rows } = await db.query<{ title: string }>(
    'insert into public.notes (project_id, author_id, body) values ($1, $2, $3) returning title',
    [project, user.id, '## From a job\nbody'],
  )
  assert.equal(rows[0]!.title, 'From a job')
})

test('createNote keeps a given title, trimmed, and derives a missing or blank one', async () => {
  const notes = await asUser(db, user.id, async (q) => ({
    given: await createNote(q, { projectId: project, authorId: user.id, body: '# Ignored\nx', title: '  Custom title  ' }),
    long: await createNote(q, { projectId: project, authorId: user.id, body: 'x', title: LONG }),
    blank: await createNote(q, { projectId: project, authorId: user.id, body: 'From body\nx', title: '   ' }),
    none: await createNote(q, { projectId: project, authorId: user.id, body: '\n# Derived' }),
  }))
  assert.equal(notes.given.title, 'Custom title')
  assert.equal(notes.long.title, 'L'.repeat(80))
  assert.equal(notes.blank.title, 'From body')
  assert.equal(notes.none.title, 'Derived')
})

test('listed notes carry their title', async () => {
  const notes = await asUser(db, user.id, (q) => listNotes(q, project))
  assert.ok(notes.length > 0)
  for (const n of notes) assert.equal(typeof n.title, 'string')
  assert.ok(notes.some((n) => n.title === 'Weekly sync'))
})
