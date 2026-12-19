import { runtimeJobDeps } from '../../../../lib/runtime.ts'
import { makeCronHandlers } from './handlers.ts'

export const dynamic = 'force-dynamic'

export function GET(req: Request, ctx: { params: Promise<{ job: string }> }) {
  return makeCronHandlers({ ...runtimeJobDeps(), cronSecret: process.env.CRON_SECRET }).GET(req, ctx)
}
