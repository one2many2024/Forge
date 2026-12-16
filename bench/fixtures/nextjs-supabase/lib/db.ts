export interface QueryResult<T> {
  rows: T[]
}

export interface Queryable {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<QueryResult<T>>
}

/** The database handle. PGlite satisfies it; so would a thin wrapper over a pg pool. */
export interface Db extends Queryable {
  exec(sql: string): Promise<unknown>
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>
}

/**
 * Runs `fn` as `userId`: role `authenticated` with auth.uid() = userId, inside one transaction,
 * so every query in `fn` is subject to row level security. All user-facing data access goes
 * through here.
 */
export function asUser<T>(db: Db, userId: string, fn: (q: Queryable) => Promise<T>): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId])
    await tx.query('set local role authenticated')
    return fn(tx)
  })
}
