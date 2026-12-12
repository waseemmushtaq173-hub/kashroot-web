-- Rich Text Format files (20261212000000_rich_text_files.sql): a safe .rtf document is kept like a PDF or a photo; an
-- .rtf with any field (DDE in any case, split or escaped; INCLUDEPICTURE; LINK), an embedded object, a remote template,
-- a data store, a mail merge or a linked picture is refused, as is a file that only claims to be RTF.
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
  ('dde lower', '{\rtf1\ansi {\field{\*\fldinst ddeauto c:\\windows\\system32\\cmd.exe "/k calc"}}}'),
  ('dde split', '{\rtf1\ansi {\field{\*\fldinst {D}{DEAUTO} cmd}}}'),
  ('dde hex', '{\rtf1\ansi {\field{\*\fldinst \''44DEAUTO cmd}}}'),
  ('includepicture', '{\rtf1\ansi {\field{\*\fldinst INCLUDEPICTURE "\\\\attacker\\x" \\d}}}'),
  ('upper', '{\rtf1\ansi {\FIELD{\*\FLDINST LINK Excel x}}}'),
  ('mailmerge', '{\rtf1\ansi {\*\mailmerge {\*\mmconnectstr x}}}'),
  ('linked picture', '{\rtf1\ansi {\shp{\*\shpinst{\sp{\sn pibName}{\sv \\\\attacker\\x}}}}}'),
  ('pib escaped', '{\rtf1\ansi {\*\picprop{\sp{\sn \''70ibName}{\sv x}}}}'),
  ('pib split', '{\rtf1\ansi {\sp{\sn {\*\x}pibName}{\sv x}}}'),
  ('pib empty group', '{\rtf1\ansi {\sp{\SN pib{}Name}{\sv x}}}'),
  ('font file', '{\rtf1 {\fonttbl{\f0 X{\*\fontemb{\*\fontfile \\\\attacker\\x.ttf}}}}}'),
  ('lookalikes', '{\rtf1 {\stylesheet{\s1\snext0 Normal;}}\sprsspbf Text\par}'),
  ('words', '{\rtf1\ansi The field was tested, objects noted, template DDE.\par}'),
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
insert into t select 'a field is refused in lower case', not public.kr_doc_file_ok((select data from f where name = 'dde lower'));
insert into t select 'a field is refused when its word is split', not public.kr_doc_file_ok((select data from f where name = 'dde split'));
insert into t select 'a field is refused when its word is escaped', not public.kr_doc_file_ok((select data from f where name = 'dde hex'));
insert into t select 'an INCLUDEPICTURE field is refused', not public.kr_doc_file_ok((select data from f where name = 'includepicture'));
insert into t select 'a field in upper case is refused', not public.kr_doc_file_ok((select data from f where name = 'upper'));
insert into t select 'a mail merge data source is refused', not public.kr_doc_file_ok((select data from f where name = 'mailmerge'));
insert into t select 'a linked shape picture is refused', not public.kr_doc_file_ok((select data from f where name = 'linked picture'));
insert into t select 'a picture property with an escaped name is refused', not public.kr_doc_file_ok((select data from f where name = 'pib escaped'));
insert into t select 'a picture property with a split name is refused', not public.kr_doc_file_ok((select data from f where name = 'pib split'));
insert into t select 'a picture property broken by an empty group is refused', not public.kr_doc_file_ok((select data from f where name = 'pib empty group'));
insert into t select 'an embedded font file is refused', not public.kr_doc_file_ok((select data from f where name = 'font file'));
insert into t select 'control words that only start like sn and sp are fine', public.kr_doc_file_ok((select data from f where name = 'lookalikes'));
insert into t select 'a field split by a line break is refused', not public.kr_doc_file_ok('data:application/rtf;base64,' || replace(encode(convert_to(E'{\\rtf1 {\\fi\r\neld{\\*\\fldinst X}}}', 'UTF8'), 'base64'), E'\n', ''));
insert into t select 'a file with a zero byte is refused', not public.kr_doc_file_ok('data:application/rtf;base64,' || encode(decode('7b5c727466310020', 'hex'), 'base64'));
insert into t select 'a kept .rtf named .hta is stored as .rtf', public.kr_doc_file_name('soil_report.hta', (select data from f where name = 'safe'), 'lab-report') = 'soil_report.rtf';
insert into t select 'a kept PDF named .bat is stored as .pdf', public.kr_doc_file_name('run.bat', 'data:application/pdf;base64,JVBE', 'x') = 'run.pdf';
insert into t select 'a path and odd characters are taken out of a kept name', public.kr_doc_file_name('C:\Users\x\..\evil".cmd', 'data:image/png;base64,iVBO', 'x') = 'evil.png';
insert into t select 'a kept file with no name gets the fallback', public.kr_doc_file_name(null, 'data:image/webp;base64,UklG', 'licence') = 'licence.webp';
insert into t select 'no file, no name', public.kr_doc_file_name('x.pdf', null, 'x') is null;
insert into t select 'ordinary words like field, object and DDE are fine', public.kr_doc_file_ok((select data from f where name = 'words'));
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
select public.kr_dealer_licence_send('fertiliser', 'licence.hta', (select data from f where name = 'safe'));
insert into t select 'a dealer''s .rtf sent as .hta is kept as .rtf', (select file_name = 'licence.rtf' from public.dealer_licences where dealer_id = '00000000-0000-0000-0000-0000000000d7' and kind = 'fertiliser');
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
\echo 'PASS: safe .rtf files are kept like PDFs and photos; fields, embedded objects, remote templates, mail merges, linked pictures and fake .rtf files are refused'
\endif
