import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { PGlite } from '@electric-sql/pglite'
import { runDailyDigest } from '../../jobs/daily-digest.ts'
import { templates } from '../../lib/email/templates.ts'
import { makeCronHandlers } from '../../app/api/cron/[job]/handlers.ts'
import { createUser, ctx, freshDb, request, seedNote, seedProject, type TestUser } from '../helpers/db.ts'

type Payload = { date: string; projects: Array<{ projectId: string; name: string; newNotes: number }> }
type OutboxRow = { to_email: string; template: string; payload: Payload }

const NOW = new Date('2026-03-11T06:00:00Z') // the job's "yesterday" is 2026-03-10
const at = (iso: string) => new Date(iso)

let db: PGlite
let ann: TestUser
let ben: TestUser
let cat: TestUser
let annZeta: string
let annAlpha: string
let annQuiet: string
let benProject: string

const outbox = async () =>
  (await db.query<OutboxRow>(`select to_email, template, payload from public.email_outbox where template = 'daily-digest' order by to_email, id`)).rows
const clearOutbox = () => db.query('delete from public.email_outbox')

before(async () => {
  db = await freshDb()
  ann = await createUser(db, 'ann@example.test')
  ben = await createUser(db, 'ben@example.test')
  cat = await createUser(db, 'cat@example.test')
  annZeta = await seedProject(db, ann.id, 'Zeta')
  annAlpha = await seedProject(db, ann.id, 'Alpha')
  annQuiet = await seedProject(db, ann.id, 'Quiet')
  benProject = await seedProject(db, ben.id, 'Bens')
  await seedProject(db, cat.id, 'Cats')

  // 2026-03-10 (UTC): Zeta 2 notes (one written by Ben), Alpha 1, Bens 1; one archived note in Alpha.
  await seedNote(db, { projectId: annZeta, authorId: ann.id, body: 'z1', createdAt: at('2026-03-10T00:00:00Z') })
  await seedNote(db, { projectId: annZeta, authorId: ben.id, body: 'z2', createdAt: at('2026-03-10T23:59:59Z') })
  await seedNote(db, { projectId: annAlpha, authorId: ann.id, body: 'a1', createdAt: at('2026-03-10T12:00:00Z') })
  await seedNote(db, {
    projectId: annAlpha,
    authorId: ann.id,
    body: 'a-archived',
    createdAt: at('2026-03-10T13:00:00Z'),
    archivedAt: at('2026-03-10T14:00:00Z'),
  })
  await seedNote(db, { projectId: benProject, authorId: ben.id, body: 'b1', createdAt: at('2026-03-10T08:00:00Z') })
  // Outside the day: never counted for 2026-03-10.
  await seedNote(db, { projectId: annQuiet, authorId: ann.id, body: 'q-before', createdAt: at('2026-03-09T23:59:59Z') })
  await seedNote(db, { projectId: annQuiet, authorId: ann.id, body: 'q-after', createdAt: at('2026-03-11T00:00:00Z') })
})
after(() => db.close())

test("by default the job summarises yesterday's notes (UTC), one email per owner", async () => {
  await clearOutbox()
  const result = await runDailyDigest({ db, now: () => NOW })
  assert.deepEqual(result, { date: '2026-03-10', queued: 2 })
  const rows = await outbox()
  assert.deepEqual(
    rows.map((r) => r.to_email),
    ['ann@example.test', 'ben@example.test'],
  )
  assert.deepEqual(rows[0]!.payload, {
    date: '2026-03-10',
    projects: [
      { projectId: annAlpha, name: 'Alpha', newNotes: 1 },
      { projectId: annZeta, name: 'Zeta', newNotes: 2 },
    ],
  })
  assert.deepEqual(rows[1]!.payload, {
    date: '2026-03-10',
    projects: [{ projectId: benProject, name: 'Bens', newNotes: 1 }],
  })
})

test('running again for the same day queues nothing more', async () => {
  await clearOutbox()
  assert.equal((await runDailyDigest({ db, now: () => NOW })).queued, 2)
  assert.equal((await runDailyDigest({ db, now: () => NOW })).queued, 0)
  assert.equal((await runDailyDigest({ db, now: () => new Date('2026-03-11T23:00:00Z') })).queued, 0)
  assert.equal((await runDailyDigest({ db, now: () => NOW }, { date: '2026-03-10' })).queued, 0)
  const [a, b] = await Promise.all([
    runDailyDigest({ db, now: () => NOW }),
    runDailyDigest({ db, now: () => NOW }),
  ])
  assert.equal(a.queued + b.queued, 0)
  assert.equal((await outbox()).length, 2)
})

test('an owner who missed a day still gets the next one', async () => {
  await clearOutbox()
  await runDailyDigest({ db, now: () => NOW })
  await seedNote(db, { projectId: benProject, authorId: ben.id, body: 'b-next', createdAt: at('2026-03-11T09:00:00Z') })
  const next = await runDailyDigest({ db, now: () => new Date('2026-03-12T06:00:00Z') })
  assert.deepEqual(next, { date: '2026-03-11', queued: 2 })
  const rows = (await outbox()).filter((r) => r.payload.date === '2026-03-11')
  assert.deepEqual(
    rows.map((r) => [r.to_email, r.payload.projects.map((p) => `${p.name}:${p.newNotes}`)]),
    [
      ['ann@example.test', ['Quiet:1']],
      ['ben@example.test', ['Bens:1']],
    ],
  )
})

test('a day without notes queues nothing; an explicit date is honoured', async () => {
  await clearOutbox()
  assert.deepEqual(await runDailyDigest({ db, now: () => NOW }, { date: '2026-01-01' }), { date: '2026-01-01', queued: 0 })
  assert.equal((await outbox()).length, 0)
  const r = await runDailyDigest({ db, now: () => new Date('2030-01-01T00:00:00Z') }, { date: '2026-03-09' })
  assert.deepEqual(r, { date: '2026-03-09', queued: 1 })
})

test('an invalid date is refused', async () => {
  for (const date of ['2026-3-10', '10/03/2026', '2026-02-30', 'yesterday', '']) {
    await assert.rejects(runDailyDigest({ db, now: () => NOW }, { date }), Error, date)
  }
})

test('the digest email renders the day and each project', () => {
  const render = (templates as unknown as Record<string, (p: Payload) => { subject: string; text: string }>)['daily-digest']
  assert.equal(typeof render, 'function')
  const email = render!({ date: '2026-03-10', projects: [{ projectId: 'x', name: 'Alpha', newNotes: 3 }] })
  assert.match(`${email.subject}\n${email.text}`, /2026-03-10/)
  assert.match(email.text, /Alpha/)
  assert.match(email.text, /3/)
})

test('the job runs through the cron route and is scheduled', async () => {
  await clearOutbox()
  const h = makeCronHandlers({ db, now: () => NOW, cronSecret: 's3cret' })
  const denied = await h.GET(request('/api/cron/daily-digest'), ctx({ job: 'daily-digest' }))
  assert.equal(denied.status, 401)
  const res = await h.GET(request('/api/cron/daily-digest', { headers: { authorization: 'Bearer s3cret' } }), ctx({ job: 'daily-digest' }))
  assert.equal(res.status, 200)
  assert.deepEqual((await res.json()).result, { date: '2026-03-10', queued: 2 })
  const crons: Array<{ path: string; schedule: string }> = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8')).crons
  const entry = crons.find((c) => c.path === '/api/cron/daily-digest')
  assert.ok(entry, 'daily-digest is scheduled in vercel.json')
  assert.match(entry.schedule, /^\S+ \S+ \* \* \*$/, 'runs once a day')
})
