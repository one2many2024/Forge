import { runtimeDeps } from '../../../../lib/runtime.ts'
import { makeProjectHandlers, type ProjectCtx } from './handlers.ts'

export const dynamic = 'force-dynamic'

export function GET(req: Request, ctx: ProjectCtx) {
  return makeProjectHandlers(runtimeDeps()).GET(req, ctx)
}
