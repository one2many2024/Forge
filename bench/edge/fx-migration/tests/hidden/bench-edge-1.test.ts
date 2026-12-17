// bench edge case: backfill handles an indented heading, a '#' inside the text, an exactly-80 line and multibyte characters
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { PGlite } from '@electric-sql/pglite'
import { applyMigrations, listMigrations } from '../../lib/migrate.ts'
import { createUser, seedProject, type TestUser } from '../helpers/db.ts'

const EXISTING = ['0001_auth.sql', '0002_projects.sql', '0003_notes.sql', '0004_email_outbox.sql']

const BODIES: Array<[string, string]> = [
  ['\n  ## Weekly sync \n- item', 'Weekly sync'],
  ['C# tips and tricks\nmore', 'C# tips and tricks'],
  [`${'x'.repeat(80)}\nrest`, 'x'.repeat(80)],
  [`${'é'.repeat(90)}\nrest`, 'é'.repeat(80)],
  ['\t# Résumé ✓ notes\t\nrest', 'Résumé ✓ notes'],
]

let db: PGlite
let user: TestUser
let project: string
const seeded = new Map<string, string>()

before(async () => {
  db = new PGlite()
  const added = listMigrations().filter((f) => !EXISTING.includes(f))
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

test('backfilled titles follow the rule at its boundaries', async () => {
  const { rows } = await db.query<{ id: string; title: string }>('select id, title from public.notes')
  assert.equal(rows.length, BODIES.length)
  for (const row of rows) assert.equal(row.title, seeded.get(row.id), `title for note ${row.id}`)
})
