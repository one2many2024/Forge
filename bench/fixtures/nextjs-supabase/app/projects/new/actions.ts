'use server'

import { redirect } from 'next/navigation'
import { asUser } from '../../../lib/db.ts'
import { createProject } from '../../../lib/projects.ts'
import { runtimeDeps } from '../../../lib/runtime.ts'

export async function createProjectAction(formData: FormData): Promise<void> {
  const deps = runtimeDeps()
  const session = await deps.getSession()
  if (!session) redirect('/')
  const name = String(formData.get('name') ?? '')
  const description = String(formData.get('description') ?? '')
  const project = await asUser(deps.db, session.userId, (q) =>
    createProject(q, { ownerId: session.userId, name, description: description || null }),
  )
  redirect(`/projects/${project.id}`)
}
