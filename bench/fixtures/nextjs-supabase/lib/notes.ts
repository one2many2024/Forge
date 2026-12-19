import type { Queryable } from './db.ts'
import type { Note } from './types.ts'

const COLUMNS = 'id, project_id, author_id, body, created_at, updated_at, archived_at'

/** Notes of one project that are not archived, newest first. RLS decides visibility. */
export async function listNotes(q: Queryable, projectId: string, { limit = 100 } = {}): Promise<Note[]> {
  const { rows } = await q.query<Note>(
    `select ${COLUMNS} from public.notes
      where project_id = $1 and archived_at is null
      order by created_at desc, id
      limit $2`,
    [projectId, limit],
  )
  return rows
}

export async function createNote(
  q: Queryable,
  input: { projectId: string; authorId: string; body: string },
): Promise<Note> {
  const { rows } = await q.query<Note>(
    `insert into public.notes (project_id, author_id, body) values ($1, $2, $3) returning ${COLUMNS}`,
    [input.projectId, input.authorId, input.body],
  )
  return rows[0]!
}

export async function archiveNote(q: Queryable, id: string, at: Date): Promise<boolean> {
  const { rows } = await q.query<{ id: string }>(
    `update public.notes set archived_at = $2, updated_at = $2
      where id = $1 and archived_at is null returning id`,
    [id, at],
  )
  return rows.length === 1
}
