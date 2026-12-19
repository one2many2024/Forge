create table public.notes (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  author_id uuid not null references auth.users (id) on delete cascade,
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create index notes_project_created_idx on public.notes (project_id, created_at desc);
create index notes_archived_idx on public.notes (archived_at) where archived_at is not null;

alter table public.notes enable row level security;

create policy notes_owner_select on public.notes
  for select to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()));
create policy notes_owner_insert on public.notes
  for insert to authenticated
  with check (
    author_id = auth.uid()
    and exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid())
  );
create policy notes_owner_update on public.notes
  for update to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()))
  with check (exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()));
create policy notes_owner_delete on public.notes
  for delete to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()));

grant select, insert, update, delete on public.notes to authenticated;
