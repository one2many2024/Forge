import { timingSafeEqual } from 'node:crypto'
import type { JobDeps } from '../../../../lib/deps.ts'
import { json, notFound, unauthorized } from '../../../../lib/http.ts'
import { jobs as defaultJobs, type Job } from '../../../../jobs/registry.ts'

export interface CronDeps extends JobDeps {
  /** Vercel Cron sends `Authorization: Bearer <CRON_SECRET>`. */
  cronSecret: string | undefined
  jobs?: Record<string, Job>
}

function authorized(req: Request, secret: string | undefined): boolean {
  if (!secret) return false
  const got = Buffer.from(req.headers.get('authorization') ?? '')
  const want = Buffer.from(`Bearer ${secret}`)
  return got.length === want.length && timingSafeEqual(got, want)
}

export function makeCronHandlers(deps: CronDeps) {
  const registry = deps.jobs ?? defaultJobs
  return {
    async GET(req: Request, ctx: { params: Promise<{ job: string }> }): Promise<Response> {
      if (!authorized(req, deps.cronSecret)) return unauthorized()
      const { job } = await ctx.params
      const run = Object.hasOwn(registry, job) ? registry[job] : undefined
      if (!run) return notFound()
      const result = await run({ db: deps.db, now: deps.now })
      return json({ job, result })
    },
  }
}
