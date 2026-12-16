-- Outgoing email is written here and delivered by a separate sender. Only jobs (service
-- privileges) touch it: RLS is on and there is no policy, so no user can read or write it.
create table public.email_outbox (
  id bigserial primary key,
  to_email text not null,
  template text not null,
  payload jsonb not null default '{}'::jsonb,
  dedupe_key text unique,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);

alter table public.email_outbox enable row level security;
