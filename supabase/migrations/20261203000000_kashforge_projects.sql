-- KashRoot: KashForge (/studio/cad) saves its projects to the person's account.
--   cad_projects  one row per project: whose it is, its name, the project file as last saved (the KashForge document:
--                 format 'kashforge', millimetres, its features), the revision it is at, when it was made and last saved
--   cad_versions  every save of a project, kept: its revision, the project file at that save, whether it was an
--                 autosave, and a label ("Saved", "Autosave", "Restored revision 3")
-- Rules, in the database:
--   * a person reads only their own projects and versions; nobody else, signed in or not (these are private design files:
--     no team or admin read);
--   * nobody writes the tables directly: only kr_cad_save, which saves the project and adds its version in one step, and
--     kr_cad_delete. A save names the revision it was made from: if the project has been saved since (in another tab or
--     on another device), the save is refused, never written over, and KashForge says so;
--   * a project file is a JSON object of format 'kashforge', at most 2 MB; at most 200 projects a person and 200 versions
--     a project (past 200, the oldest autosave goes first, then the oldest save; never the newest);
--   * deleting a project deletes its versions.
-- Run after 20261202000000_cold_share_consent.sql. Safe to run again.

create table if not exists public.cad_projects (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references auth.users (id) on delete cascade,
  name       text not null check (char_length(btrim(name)) between 1 and 120),
  document   jsonb not null check (jsonb_typeof(document) = 'object' and document ->> 'format' = 'kashforge' and octet_length(document::text) <= 2097152),
  revision   integer not null default 1 check (revision >= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists cad_projects_owner on public.cad_projects (owner_id, updated_at desc);

create table if not exists public.cad_versions (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.cad_projects (id) on delete cascade,
  owner_id   uuid not null references auth.users (id) on delete cascade,
  revision   integer not null check (revision >= 1),
  label      text not null check (char_length(btrim(label)) between 1 and 80),
  auto       boolean not null default false,
  document   jsonb not null check (jsonb_typeof(document) = 'object' and document ->> 'format' = 'kashforge' and octet_length(document::text) <= 2097152),
  created_at timestamptz not null default now(),
  unique (project_id, revision)
);
create index if not exists cad_versions_project on public.cad_versions (project_id, revision desc);

alter table public.cad_projects enable row level security;
alter table public.cad_versions enable row level security;

drop policy if exists cad_projects_own on public.cad_projects;
create policy cad_projects_own on public.cad_projects for select to authenticated using (owner_id = auth.uid());
drop policy if exists cad_versions_own on public.cad_versions;
create policy cad_versions_own on public.cad_versions for select to authenticated using (owner_id = auth.uid());

-- Reading through the policies above; every write through the functions below.
revoke all on public.cad_projects, public.cad_versions from anon;
revoke insert, update, delete, truncate, references, trigger on public.cad_projects, public.cad_versions from authenticated;
grant select on public.cad_projects, public.cad_versions to authenticated;

-- Save a project: a new one (p_project null) or the next revision of one of the caller's own, made from p_base.
-- Returns {"id": …, "revision": …}. Refusals, which KashForge turns into words:
--   KF_SIGN_IN     not signed in
--   KF_STALE       the project was saved since p_base (another tab or device): nothing is written
--   KF_NOT_FOUND   no such project of the caller's (deleted, or someone else's)
--   KF_TOO_MANY    200 projects already
--   KF_INVALID     not a KashForge project file, over 2 MB, or a name of 1 to 120 characters missing (as KashForge allows)
create or replace function public.kr_cad_save(p_project uuid, p_base integer, p_name text, p_document jsonb, p_label text, p_auto boolean)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
  pid uuid;
  rev integer;
  kept integer;
begin
  if me is null then
    raise exception 'KF_SIGN_IN' using errcode = '42501';
  end if;
  if p_document is null or jsonb_typeof(p_document) <> 'object' or p_document ->> 'format' <> 'kashforge'
     or octet_length(p_document::text) > 2097152 or char_length(btrim(coalesce(p_name, ''))) not between 1 and 120 then
    raise exception 'KF_INVALID' using errcode = '22023';
  end if;

  if p_project is null then
    if (select count(*) from cad_projects where owner_id = me) >= 200 then
      raise exception 'KF_TOO_MANY' using errcode = '54000';
    end if;
    insert into cad_projects (owner_id, name, document) values (me, btrim(p_name), p_document)
    returning id, cad_projects.revision into pid, rev;
  else
    -- Only from the revision it was made from: a save made from an older one would write over someone's work.
    update cad_projects
       set name = btrim(p_name), document = p_document, revision = cad_projects.revision + 1, updated_at = now()
     where id = p_project and owner_id = me and cad_projects.revision = p_base
    returning id, cad_projects.revision into pid, rev;
    if pid is null then
      if exists (select 1 from cad_projects where id = p_project and owner_id = me) then
        raise exception 'KF_STALE' using errcode = '40001';
      end if;
      raise exception 'KF_NOT_FOUND' using errcode = 'P0002';
    end if;
  end if;

  insert into cad_versions (project_id, owner_id, revision, label, auto, document)
  values (pid, me, rev, coalesce(nullif(left(btrim(coalesce(p_label, '')), 80), ''), case when p_auto then 'Autosave' else 'Saved' end), coalesce(p_auto, false), p_document);

  -- At most 200 versions: the oldest autosaves go first, then the oldest saves; never the one just made.
  select count(*) into kept from cad_versions where project_id = pid;
  if kept > 200 then
    delete from cad_versions
     where id in (select v.id from cad_versions v where v.project_id = pid and v.revision <> rev order by v.auto desc, v.revision asc limit kept - 200);
  end if;

  return jsonb_build_object('id', pid, 'revision', rev);
end
$$;
revoke all on function public.kr_cad_save(uuid, integer, text, jsonb, text, boolean) from public, anon;
grant execute on function public.kr_cad_save(uuid, integer, text, jsonb, text, boolean) to authenticated;

-- Delete one of the caller's own projects, and its versions with it. False when there was none of theirs to delete.
create or replace function public.kr_cad_delete(p_project uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  me uuid := auth.uid();
begin
  if me is null then
    raise exception 'KF_SIGN_IN' using errcode = '42501';
  end if;
  delete from cad_projects where id = p_project and owner_id = me;
  return found;
end
$$;
revoke all on function public.kr_cad_delete(uuid) from public, anon;
grant execute on function public.kr_cad_delete(uuid) to authenticated;

notify pgrst, 'reload schema';
