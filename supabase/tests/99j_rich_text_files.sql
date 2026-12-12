-- Rich Text Format files (20261212000000_rich_text_files.sql): a safe .rtf document is kept like a PDF or a photo; an
-- .rtf with an embedded object, a remote template or a DDE field is refused, as is a file that only claims to be RTF.
-- A dealer can send a safe .rtf licence. Rolled back.
\set ON_ERROR_STOP on
create temp table t (step text, ok boolean);
grant all on t to anon, authenticated;
create temp table f (name text primary key, data text);
grant all on f to anon, authenticated;
insert into f select n, 'data:application/rtf;base64,' || replace(encode(convert_to(body, 'UTF8'), 'base64'), E'\n', '') from (values
  ('safe', '{\rtf1\ansi\deff0 {\fonttbl{\f0 Calibri;}}\f0 Soil report: pH 6.4\par Organic carbon 0.8%\par}'),
  ('object', '{\rtf1\ansi {\object\objemb {\*\objclass Package}{\*\objdata 0105000002}}}'),
  ('template', '{\rtf1\ansi {\*\template http://example.com/x.dotm} hi}'),
  ('dde', '{\rtf1\ansi {\field{\*\fldinst DDEAUTO c:\\windows\\system32\\cmd.exe "/k calc"}}}'),
  ('datastore', '{\rtf1\ansi {\*\datastore 0105000002000000}}'),
  ('fake', 'MZ this is a program, not a document')
) as v(n, body);
insert into f values ('pdf', 'data:application/pdf;base64,JVBERi0='), ('html', 'data:text/html;base64,PGgxPg=='), ('broken', 'data:application/rtf;base64,***');

insert into t select 'a safe .rtf document is accepted', public.kr_doc_file_ok((select data from f where name = 'safe'));
insert into t select 'a PDF is still accepted', public.kr_doc_file_ok((select data from f where name = 'pdf'));
insert into t select 'no file at all is allowed', public.kr_doc_file_ok(null);
insert into t select 'an .rtf with an embedded object is refused', not public.kr_doc_file_ok((select data from f where name = 'object'));
insert into t select 'an .rtf with a remote template is refused', not public.kr_doc_file_ok((select data from f where name = 'template'));
insert into t select 'an .rtf with a DDE field is refused', not public.kr_doc_file_ok((select data from f where name = 'dde'));
insert into t select 'an .rtf with a data store is refused', not public.kr_doc_file_ok((select data from f where name = 'datastore'));
insert into t select 'a file that only claims to be .rtf is refused', not public.kr_doc_file_ok((select data from f where name = 'fake'));
insert into t select 'broken base64 is refused', not public.kr_doc_file_ok((select data from f where name = 'broken'));
insert into t select 'a web page is refused', not public.kr_doc_file_ok((select data from f where name = 'html'));
insert into t select 'a file over the size limit is refused', not public.kr_doc_file_ok('data:application/pdf;base64,' || repeat('A', 3000001));

-- The dealer sends licences.
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000d7', 'rtf-dealer@shop.in', '{"full_name":"Dealer R"}')
on conflict do nothing;
set local role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000d7', true);
select public.kr_dealer_licence_send('gst', 'gst.rtf', (select data from f where name = 'safe'));
insert into t select 'a dealer can send a safe .rtf licence, which waits for a check',
  (select state = 'sent' and file_name = 'gst.rtf' from public.dealer_licences where dealer_id = '00000000-0000-0000-0000-0000000000d7' and kind = 'gst');
do $$ begin
  perform public.kr_dealer_licence_send('seed', 'seed.rtf', (select data from f where name = 'object'));
  insert into t values ('a dealer cannot send an .rtf with an embedded object', false);
exception when others then insert into t values ('a dealer cannot send an .rtf with an embedded object', sqlerrm like '%safe Rich Text%');
end $$;
reset role;

-- The tables themselves refuse an unsafe file, whoever writes it.
do $$ begin
  update public.dealer_licences set file_data = (select data from f where name = 'dde') where dealer_id = '00000000-0000-0000-0000-0000000000d7';
  insert into t values ('the licence table refuses an unsafe .rtf', false);
exception when check_violation then insert into t values ('the licence table refuses an unsafe .rtf', true);
end $$;
insert into t select 'the lab report table checks its file the same way',
  exists (select 1 from pg_constraint where conname = 'lab_reports_file_data_check' and pg_get_constraintdef(oid) like '%kr_doc_file_ok%');
insert into t select 'the setup row says yes', done = 'yes' from public.kr_setup_rows() where step = 58;

select count(*) filter (where not ok) > 0 as bad, coalesce(string_agg(step, '; ') filter (where not ok), '') as which from t \gset
\if :bad
\echo 'FAIL: rich text files —' :'which'
select 1 / 0 as fail;
\else
\echo 'PASS: safe .rtf files are kept like PDFs and photos; embedded objects, remote templates, DDE fields and fake .rtf files are refused'
\endif
