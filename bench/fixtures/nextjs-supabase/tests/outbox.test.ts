import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import type { PGlite } from '@electric-sql/pglite'
import { enqueueEmail } from '../lib/email/outbox.ts'
import { renderWelcome } from '../lib/email/templates.ts'
import { freshDb } from './helpers/db.ts'

let db: PGlite

before(async () => {
  db = await freshDb()
})
after(() => db.close())

test('an email with a dedupe key is queued once', async () => {
  const email = { to: 'a@example.test', template: 'welcome' as const, payload: { email: 'a@example.test' }, dedupeKey: 'welcome:a' }
  assert.equal(await enqueueEmail(db, email), true)
  assert.equal(await enqueueEmail(db, email), false)
  const { rows } = await db.query<{ payload: unknown }>('select payload from public.email_outbox')
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0]!.payload, { email: 'a@example.test' })
})

test('emails without a dedupe key are always queued', async () => {
  const email = { to: 'b@example.test', template: 'welcome' as const, payload: {} }
  assert.equal(await enqueueEmail(db, email), true)
  assert.equal(await enqueueEmail(db, email), true)
})

test('the welcome template names the recipient', () => {
  assert.match(renderWelcome({ email: 'c@example.test' }).text, /c@example\.test/)
})
