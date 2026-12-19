import { z } from 'zod'
import { asUser } from '../../../lib/db.ts'
import type { Deps } from '../../../lib/deps.ts'
import { badRequest, json, readJson, unauthorized } from '../../../lib/http.ts'
import { createProject, listProjects } from '../../../lib/projects.ts'

const CreateProject = z.object({
  name: z.string().min(1),
  description: z.string().nullish(),
})

export function makeProjectsHandlers(deps: Deps) {
  return {
    async GET(req: Request): Promise<Response> {
      const session = await deps.getSession(req)
      if (!session) return unauthorized()
      const projects = await asUser(deps.db, session.userId, (q) => listProjects(q))
      return json({ projects })
    },

    async POST(req: Request): Promise<Response> {
      const session = await deps.getSession(req)
      if (!session) return unauthorized()
      const parsed = CreateProject.safeParse(await readJson(req))
      if (!parsed.success) return badRequest(parsed.error.issues)
      const project = await asUser(deps.db, session.userId, (q) =>
        createProject(q, { ownerId: session.userId, ...parsed.data }),
      )
      return json({ project }, 201)
    },
  }
}
