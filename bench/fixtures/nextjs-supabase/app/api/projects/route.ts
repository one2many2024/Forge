import { runtimeDeps } from '../../../lib/runtime.ts'
import { makeProjectsHandlers } from './handlers.ts'

export const dynamic = 'force-dynamic'

export function GET(req: Request) {
  return makeProjectsHandlers(runtimeDeps()).GET(req)
}

export function POST(req: Request) {
  return makeProjectsHandlers(runtimeDeps()).POST(req)
}
