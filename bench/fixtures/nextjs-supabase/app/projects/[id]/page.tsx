import { notFound } from 'next/navigation'
import { asUser } from '../../../lib/db.ts'
import { isUuid } from '../../../lib/http.ts'
import { listNotes } from '../../../lib/notes.ts'
import { getProject } from '../../../lib/projects.ts'
import { runtimeDeps } from '../../../lib/runtime.ts'

export const dynamic = 'force-dynamic'

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const deps = runtimeDeps()
  const session = await deps.getSession()
  if (!session || !isUuid(id)) notFound()
  const data = await asUser(deps.db, session.userId, async (q) => {
    const project = await getProject(q, id)
    return project ? { project, notes: await listNotes(q, id) } : null
  })
  if (!data) notFound()
  return (
    <>
      <h1>{data.project.name}</h1>
      {data.project.description ? <p>{data.project.description}</p> : null}
      <ul>
        {data.notes.map((n) => (
          <li key={n.id}>{n.body}</li>
        ))}
      </ul>
    </>
  )
}
