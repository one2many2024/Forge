create table public.projects (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users (id) on delete cascade,
  name text not null,
  description text,
  created_at timestamptz not null default now()
);

create index projects_owner_created_idx on public.projects (owner_id, created_at desc);

alter table public.projects enable row level security;

create policy projects_owner_select on public.projects
  for select to authenticated using (owner_id = auth.uid());
create policy projects_owner_insert on public.projects
  for insert to authenticated with check (owner_id = auth.uid());
create policy projects_owner_update on public.projects
  for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy projects_owner_delete on public.projects
  for delete to authenticated using (owner_id = auth.uid());

grant select, insert, update, delete on public.projects to authenticated;

-- Sharing: an owner can add other users to a project as viewer or editor.
create table public.project_members (
  project_id uuid not null references public.projects (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('viewer', 'editor')),
  created_at timestamptz not null default now(),
  primary key (project_id, user_id)
);

create index project_members_user_idx on public.project_members (user_id);

alter table public.project_members enable row level security;

create policy project_members_owner_all on public.project_members
  for all to authenticated
  using (exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()))
  with check (exists (select 1 from public.projects p where p.id = project_id and p.owner_id = auth.uid()));

grant select, insert, update, delete on public.project_members to authenticated;
