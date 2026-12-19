import type { Db } from './db.ts'

export interface Session {
  userId: string
  email: string
}

/** Resolves the signed-in user for a request (or for the current server action). */
export type GetSession = (req?: Request) => Promise<Session | null>

/** What route handlers and server-side form handlers need; injected so tests can fake it. */
export interface Deps {
  db: Db
  getSession: GetSession
  now: () => Date
}

/** What background jobs need. Jobs run with service privileges, not as a user. */
export interface JobDeps {
  db: Db
  now: () => Date
}
