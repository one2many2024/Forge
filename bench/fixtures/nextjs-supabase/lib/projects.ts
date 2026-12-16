import type { Queryable } from './db.ts'
import type { Project } from './types.ts'

const COLUMNS = 'id, owner_id, name, description, created_at'

/** Projects visible to the current user (RLS decides which), newest first. */
export async function listProjects(q: Queryable, { limit = 50 } = {}): Promise<Project[]> {
  const { rows } = await q.query<Project>(
    `select ${COLUMNS} from public.projects order by created_at desc, id limit $1`,
    [limit],
  )
  return rows
}

export async function getProject(q: Queryable, id: string): Promise<Project | null> {
  const { rows } = await q.query<Project>(`select ${COLUMNS} from public.projects where id = $1`, [id])
  return rows[0] ?? null
}

export async function createProject(
  q: Queryable,
  input: { ownerId: string; name: string; description?: string | null },
): Promise<Project> {
  const { rows } = await q.query<Project>(
    `insert into public.projects (owner_id, name, description) values ($1, $2, $3) returning ${COLUMNS}`,
    [input.ownerId, input.name, input.description ?? null],
  )
  return rows[0]!
}
