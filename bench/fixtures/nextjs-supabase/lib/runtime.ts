import { PGlite } from '@electric-sql/pglite'
import { createClient } from '@supabase/supabase-js'
import { cookies } from 'next/headers'
import { applyMigrations } from './migrate.ts'
import type { Db } from './db.ts'
import type { Deps, JobDeps, Session } from './deps.ts'

let db: Db | undefined
let ready: Promise<unknown> | undefined

function database(): Db {
  if (!db) {
    const pg = new PGlite(process.env.PGLITE_DATA_DIR ?? '.data')
    ready = applyMigrations(pg)
    db = {
      query: async (sql, params) => (await ready, pg.query(sql, params as unknown[])),
      exec: async (sql) => (await ready, pg.exec(sql)),
      transaction: async (fn) => (await ready, pg.transaction(fn)),
    }
  }
  return db
}

async function accessToken(req?: Request): Promise<string | null> {
  const header = req?.headers.get('authorization')
  if (header?.startsWith('Bearer ')) return header.slice('Bearer '.length)
  const jar = await cookies()
  return jar.get('sb-access-token')?.value ?? null
}

async function getSession(req?: Request): Promise<Session | null> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  if (!url || !key) return null
  const token = await accessToken(req)
  if (!token) return null
  const supabase = createClient(url, key, { auth: { persistSession: false } })
  const { data, error } = await supabase.auth.getUser(token)
  if (error || !data.user) return null
  return { userId: data.user.id, email: data.user.email ?? '' }
}

export function runtimeDeps(): Deps {
  return { db: database(), getSession, now: () => new Date() }
}

export function runtimeJobDeps(): JobDeps {
  return { db: database(), now: () => new Date() }
}
