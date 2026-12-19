import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { purgeArchivedNotes } from '../../jobs/purge-archived-notes.ts'
import { createUser, freshDb, seedNote, seedProject } from '../helpers/db.ts'

const NOW = new Date('2026-06-15T03:00:00Z')
const HOUR = 3_600_000
const DAY = 24 * HOUR
const ago = (ms: number) => new Date(NOW.getTime() - ms)

let db: PGlite
let owner: string
let project: string

const remaining = async () => (await db.query<{ body: string }>('select body from public.notes order by body')).rows.map((r) => r.body)
const reset = () => db.query('delete from public.notes')
const archived = (body: string, archivedAt: Date) =>
  seedNote(db, { projectId: project, authorId: owner, body, createdAt: ago(400 * DAY), archivedAt })

before(async () => {
  db = await freshDb()
  owner = (await createUser(db, 'owner@example.test')).id
  project = await seedProject(db, owner)
})
after(() => db.close())

test('notes archived recently survive the nightly purge', async () => {
  await reset()
  await archived('an hour ago', ago(HOUR))
  await archived('yesterday', ago(DAY))
  await archived('a week ago', ago(7 * DAY))
  await archived('29 days ago', ago(29 * DAY))
  const result = await purgeArchivedNotes({ db, now: () => NOW })
  assert.equal(result.purged, 0)
  assert.deepEqual(await remaining(), ['29 days ago', 'a week ago', 'an hour ago', 'yesterday'])
})

test('the default retention is 30 days from archiving', async () => {
  await reset()
  await archived('just inside', ago(30 * DAY - HOUR))
  await archived('just outside', ago(30 * DAY + HOUR))
  await archived('long ago', ago(200 * DAY))
  const result = await purgeArchivedNotes({ db, now: () => NOW })
  assert.equal(result.purged, 2)
  assert.deepEqual(await remaining(), ['just inside'])
  assert.equal(result.cutoff, ago(30 * DAY).toISOString())
})

test('a custom retention period is honoured', async () => {
  await reset()
  await archived('6 days', ago(6 * DAY))
  await archived('8 days', ago(8 * DAY))
  const result = await purgeArchivedNotes({ db, now: () => NOW }, { retentionDays: 7 })
  assert.equal(result.purged, 1)
  assert.deepEqual(await remaining(), ['6 days'])
})

test('notes that are not archived are never purged, however old', async () => {
  await reset()
  await seedNote(db, { projectId: project, authorId: owner, body: 'ancient', createdAt: ago(3000 * DAY) })
  assert.equal((await purgeArchivedNotes({ db, now: () => NOW })).purged, 0)
  assert.deepEqual(await remaining(), ['ancient'])
})
