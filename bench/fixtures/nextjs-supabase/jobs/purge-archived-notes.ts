import type { JobDeps } from '../lib/deps.ts'

export const DEFAULT_RETENTION_DAYS = 30
const DAY_MS = 24 * 60 * 60

export interface PurgeResult {
  purged: number
  cutoff: string
}

/**
 * Archived notes are kept for `retentionDays` after they were archived, then deleted for good.
 * Safe to run any number of times: a second run finds nothing left to delete.
 */
export async function purgeArchivedNotes(
  deps: JobDeps,
  { retentionDays = DEFAULT_RETENTION_DAYS }: { retentionDays?: number } = {},
): Promise<PurgeResult> {
  const cutoff = new Date(deps.now().getTime() - retentionDays * DAY_MS)
  const { rows } = await deps.db.query<{ id: string }>(
    `delete from public.notes
      where archived_at is not null and archived_at < $1
      returning id`,
    [cutoff],
  )
  return { purged: rows.length, cutoff: cutoff.toISOString() }
}
