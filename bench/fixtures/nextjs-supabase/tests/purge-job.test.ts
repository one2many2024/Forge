import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { purgeArchivedNotes } from '../jobs/purge-archived-notes.ts'
import { createUser, freshDb, seedNote, seedProject } from './helpers/db.ts'

const NOW = new Date('2026-06-15T03:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000)

let db: PGlite

before(async () => {
  db = await freshDb()
})
after(() => db.close())

test('notes archived long ago are purged; active notes are kept', async () => {
  const user = await createUser(db, 'owner@example.test')
  const project = await seedProject(db, user.id)
  const old = await seedNote(db, { projectId: project, authorId: user.id, body: 'old', archivedAt: daysAgo(40) })
  const active = await seedNote(db, { projectId: project, authorId: user.id, body: 'active', createdAt: daysAgo(90) })

  const first = await purgeArchivedNotes({ db, now: () => NOW })
  assert.equal(first.purged, 1)
  const ids = (await db.query<{ id: string }>('select id from public.notes')).rows.map((r) => r.id)
  assert.ok(!ids.includes(old))
  assert.ok(ids.includes(active))

  const second = await purgeArchivedNotes({ db, now: () => NOW })
  assert.equal(second.purged, 0)
})
