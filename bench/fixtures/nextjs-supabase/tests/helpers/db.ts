import { PGlite } from '@electric-sql/pglite'
import { applyMigrations } from '../../lib/migrate.ts'
import type { Deps, Session } from '../../lib/deps.ts'

export interface TestUser {
  id: string
  email: string
}

/** A new in-memory Postgres with the given migrations applied (all of them by default). */
export async function freshDb(files?: string[]): Promise<PGlite> {
  const db = new PGlite()
  await applyMigrations(db, files)
  return db
}

export async function createUser(db: PGlite, email: string): Promise<TestUser> {
  const { rows } = await db.query<{ id: string }>('insert into auth.users (email) values ($1) returning id', [email])
  return { id: rows[0]!.id, email }
}

/** Deps for handlers, signed in as `user` (or signed out when null). */
export function depsFor(db: PGlite, user: TestUser | null, now: () => Date = () => new Date()): Deps {
  const session: Session | null = user ? { userId: user.id, email: user.email } : null
  return { db, getSession: async () => session, now }
}

export function request(path: string, init?: RequestInit & { json?: unknown }): Request {
  const { json, ...rest } = init ?? {}
  if (json !== undefined) {
    return new Request(`http://localhost${path}`, {
      ...rest,
      body: JSON.stringify(json),
      headers: { 'content-type': 'application/json', ...(rest.headers as Record<string, string> | undefined) },
    })
  }
  return new Request(`http://localhost${path}`, rest)
}

export const ctx = <T>(params: T) => ({ params: Promise.resolve(params) })

/** Inserts a project directly (service privileges, no RLS). */
export async function seedProject(db: PGlite, ownerId: string, name = 'Project'): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    'insert into public.projects (owner_id, name) values ($1, $2) returning id',
    [ownerId, name],
  )
  return rows[0]!.id
}

/** Inserts a note directly (service privileges, no RLS). */
export async function seedNote(
  db: PGlite,
  n: { projectId: string; authorId: string; body: string; createdAt?: Date; archivedAt?: Date | null },
): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.notes (project_id, author_id, body, created_at, updated_at, archived_at)
     values ($1, $2, $3, coalesce($4, now()), coalesce($4, now()), $5) returning id`,
    [n.projectId, n.authorId, n.body, n.createdAt ?? null, n.archivedAt ?? null],
  )
  return rows[0]!.id
}
