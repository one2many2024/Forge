import type { JobDeps } from '../lib/deps.ts'
import { purgeArchivedNotes } from './purge-archived-notes.ts'

export type Job = (deps: JobDeps) => Promise<unknown>

/** Jobs runnable through /api/cron/<name>. Each one is scheduled in vercel.json. */
export const jobs: Record<string, Job> = {
  'purge-archived-notes': (deps) => purgeArchivedNotes(deps),
}
