import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { makeCronHandlers } from '../app/api/cron/[job]/handlers.ts'
import { ctx, freshDb, request } from './helpers/db.ts'

let db: PGlite
const SECRET = 'test-cron-secret'

before(async () => {
  db = await freshDb()
})
after(() => db.close())

const handlers = (cronSecret: string | undefined) => makeCronHandlers({ db, now: () => new Date(), cronSecret })
const auth = (s: string) => ({ headers: { authorization: `Bearer ${s}` } })

test('cron jobs require the cron secret', async () => {
  const h = handlers(SECRET)
  assert.equal((await h.GET(request('/api/cron/purge-archived-notes'), ctx({ job: 'purge-archived-notes' }))).status, 401)
  assert.equal((await h.GET(request('/api/cron/purge-archived-notes', auth('wrong')), ctx({ job: 'purge-archived-notes' }))).status, 401)
})

test('no cron secret configured means nothing runs', async () => {
  const h = handlers(undefined)
  assert.equal((await h.GET(request('/api/cron/purge-archived-notes', auth('undefined')), ctx({ job: 'purge-archived-notes' }))).status, 401)
})

test('an unknown job is not found', async () => {
  const h = handlers(SECRET)
  assert.equal((await h.GET(request('/api/cron/toString', auth(SECRET)), ctx({ job: 'toString' }))).status, 404)
})

test('a known job runs and reports its result', async () => {
  const h = handlers(SECRET)
  const res = await h.GET(request('/api/cron/purge-archived-notes', auth(SECRET)), ctx({ job: 'purge-archived-notes' }))
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.equal(body.job, 'purge-archived-notes')
  assert.equal(body.result.purged, 0)
})
