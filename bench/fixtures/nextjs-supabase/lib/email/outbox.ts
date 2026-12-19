import type { Queryable } from '../db.ts'
import type { TemplateName } from './templates.ts'

export interface OutboxEmail {
  to: string
  template: TemplateName
  payload: Record<string, unknown>
  /** Emails with the same key are queued at most once. */
  dedupeKey?: string
}

/** Queues an email. Returns false when an email with the same dedupe key was already queued. */
export async function enqueueEmail(q: Queryable, email: OutboxEmail): Promise<boolean> {
  const { rows } = await q.query<{ id: number }>(
    `insert into public.email_outbox (to_email, template, payload, dedupe_key)
     values ($1, $2, $3::jsonb, $4)
     on conflict (dedupe_key) do nothing
     returning id`,
    [email.to, email.template, JSON.stringify(email.payload), email.dedupeKey ?? null],
  )
  return rows.length === 1
}
