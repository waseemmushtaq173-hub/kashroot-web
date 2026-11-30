-- KashForge projects (20261203000000_kashforge_projects.sql): F saves and revises a project; a save made from an
-- older revision is refused and nothing is written; outsider O and anon cannot read, save into or delete it; nobody
-- writes the tables directly; only KashForge project files are kept; past 200 versions the oldest autosaves go.
-- Rolled back.
\set ON_ERROR_STOP on
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000f1', 'farmer@test.in'),
  ('00000000-0000-0000-0000-0000000000c3', 'other@test.in')
on conflict do nothing;

create temp table t (step text, ok boolean);
create temp table ids (name text primary key, id uuid);
grant all on t, ids to anon, authenticated;

-- F saves a new project, then the next revision from revision 1.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f1', true);
insert into ids select 'p', (public.kr_cad_save(null, null, 'Chamber A', '{"format":"kashforge","version":1,"name":"Chamber A","features":[]}', null, false) ->> 'id')::uuid;
insert into t select 'new project is revision 1', revision = 1 from public.cad_projects where id = (select id from ids where name = 'p');
insert into t select 'saved again: revision 2', (public.kr_cad_save((select id from ids where name = 'p'), 1, 'Chamber A', '{"format":"kashforge","version":1,"name":"Chamber A","features":[1]}', 'Doors added', false) ->> 'revision')::int = 2;
insert into t select 'both saves kept as versions', count(*) = 2 from public.cad_versions where project_id = (select id from ids where name = 'p');
insert into t select 'a save''s own label', label = 'Doors added' from public.cad_versions where project_id = (select id from ids where name = 'p') and revision = 2;

-- A save made from revision 1 again (another tab): refused, and nothing written.
do $$ begin
  perform public.kr_cad_save((select id from ids where name = 'p'), 1, 'Chamber A', '{"format":"kashforge","version":1,"name":"Chamber A","features":[9]}', null, true);
  insert into t values ('stale save refused', false);
exception when others then insert into t values ('stale save refused', sqlerrm = 'KF_STALE');
end $$;
insert into t select 'stale save wrote nothing', revision = 2 and document -> 'features' = '[1]'::jsonb from public.cad_projects where id = (select id from ids where name = 'p');

-- Only KashForge project files, with a name.
do $$ begin
  perform public.kr_cad_save(null, null, 'Not ours', '{"format":"something-else"}', null, false);
  insert into t values ('other files refused', false);
exception when others then insert into t values ('other files refused', sqlerrm = 'KF_INVALID');
end $$;
do $$ begin
  perform public.kr_cad_save(null, null, '   ', '{"format":"kashforge"}', null, false);
  insert into t values ('a name is needed', false);
exception when others then insert into t values ('a name is needed', sqlerrm = 'KF_INVALID');
end $$;

-- Nobody writes the tables directly, not even the owner.
do $$ begin
  update public.cad_projects set revision = 99 where id = (select id from ids where name = 'p');
  insert into t values ('owner cannot update directly', false);
exception when others then insert into t values ('owner cannot update directly', true);
end $$;
do $$ begin
  insert into public.cad_versions (project_id, owner_id, revision, label, document)
  values ((select id from ids where name = 'p'), '00000000-0000-0000-0000-0000000000f1', 50, 'x', '{"format":"kashforge"}');
  insert into t values ('owner cannot insert versions directly', false);
exception when others then insert into t values ('owner cannot insert versions directly', true);
end $$;
reset role;

-- O, signed in, sees nothing of F's, cannot save into it or delete it.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000c3', true);
insert into t select 'O sees no projects of F', count(*) = 0 from public.cad_projects;
insert into t select 'O sees no versions of F', count(*) = 0 from public.cad_versions;
do $$ begin
  perform public.kr_cad_save((select id from ids where name = 'p'), 2, 'Taken', '{"format":"kashforge"}', null, false);
  insert into t values ('O cannot save into F''s project', false);
exception when others then insert into t values ('O cannot save into F''s project', sqlerrm = 'KF_NOT_FOUND');
end $$;
insert into t select 'O cannot delete F''s project', public.kr_cad_delete((select id from ids where name = 'p')) = false;
reset role;
insert into t select 'F''s project untouched', revision = 2 and name = 'Chamber A' from public.cad_projects where id = (select id from ids where name = 'p');

-- Signed out: nothing at all.
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$ begin
  perform count(*) from public.cad_projects;
  insert into t values ('anon cannot read', false);
exception when others then insert into t values ('anon cannot read', true);
end $$;
do $$ begin
  perform public.kr_cad_save(null, null, 'Anon', '{"format":"kashforge"}', null, false);
  insert into t values ('anon cannot save', false);
exception when others then insert into t values ('anon cannot save', true);
end $$;
reset role;

-- Past 200 versions: the oldest autosaves go, the first hand save and the newest stay.
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000f1', true);
do $$
declare
  pid uuid := (select id from ids where name = 'p');
  rev int := 2;
begin
  for i in 1..205 loop
    rev := (public.kr_cad_save(pid, rev, 'Chamber A', '{"format":"kashforge","features":[]}', null, true) ->> 'revision')::int;
  end loop;
end $$;
insert into t select 'at most 200 versions', count(*) = 200 from public.cad_versions where project_id = (select id from ids where name = 'p');
insert into t select 'first hand save kept', exists (select 1 from public.cad_versions where project_id = (select id from ids where name = 'p') and revision = 1 and not auto);
insert into t select 'newest kept', exists (select 1 from public.cad_versions where project_id = (select id from ids where name = 'p') and revision = 207);
insert into t select 'oldest autosaves went first', not exists (select 1 from public.cad_versions where project_id = (select id from ids where name = 'p') and revision between 3 and 9);

-- Deleting a project deletes its versions.
insert into t select 'F deletes', public.kr_cad_delete((select id from ids where name = 'p'));
reset role;
insert into t select 'versions went with it', count(*) = 0 from public.cad_versions where project_id = (select id from ids where name = 'p');

select count(*) filter (where not ok) > 0 as bad, string_agg(step, ', ') filter (where not ok) as which from t \gset
\if :bad
\echo 'FAIL: KashForge projects —' :'which'
select 1 / 0 as fail;
\else
\echo 'PASS: KashForge projects: own rows only, server-side saves, stale saves refused, versions kept and pruned'
\endif
