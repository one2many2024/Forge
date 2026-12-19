import { asUser } from '../../../../lib/db.ts'
import type { Deps } from '../../../../lib/deps.ts'
import { isUuid, json, notFound, unauthorized } from '../../../../lib/http.ts'
import { getProject } from '../../../../lib/projects.ts'

export type ProjectCtx = { params: Promise<{ id: string }> }

export function makeProjectHandlers(deps: Deps) {
  return {
    async GET(req: Request, ctx: ProjectCtx): Promise<Response> {
      const session = await deps.getSession(req)
      if (!session) return unauthorized()
      const { id } = await ctx.params
      if (!isUuid(id)) return notFound()
      const project = await asUser(deps.db, session.userId, (q) => getProject(q, id))
      // A project the user cannot see is answered exactly like one that does not exist.
      if (!project) return notFound()
      return json({ project })
    },
  }
}
