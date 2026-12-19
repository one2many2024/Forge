import Link from 'next/link'
import { asUser } from '../lib/db.ts'
import { listProjects } from '../lib/projects.ts'
import { runtimeDeps } from '../lib/runtime.ts'

export const dynamic = 'force-dynamic'

export default async function Home() {
  const deps = runtimeDeps()
  const session = await deps.getSession()
  if (!session) return <p>Sign in to see your projects.</p>
  const projects = await asUser(deps.db, session.userId, (q) => listProjects(q))
  return (
    <>
      <h1>Projects</h1>
      <p>
        <Link href="/projects/new">New project</Link>
      </p>
      <ul>
        {projects.map((p) => (
          <li key={p.id}>
            <Link href={`/projects/${p.id}`}>{p.name}</Link>
          </li>
        ))}
      </ul>
    </>
  )
}
