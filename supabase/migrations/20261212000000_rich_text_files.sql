-- Rich Text Format (.rtf) files (lib/rtf): a lab's own soil report and a dealer's licence file may be a Word document saved
-- as .rtf, as well as a PDF or a photo. An .rtf file is accepted only when it really is RTF (it starts with {\rtf) and has
-- nothing a word processor would fetch or run on its own. Rather than look for particular dangerous words (which can be
-- written in another case, split or escaped), every field is refused: \field, \fldinst and \fldrslt cover DDE, DDEAUTO,
-- INCLUDEPICTURE, INCLUDETEXT, LINK and the rest. So are embedded objects (\obj...), a remote template (\template), a
-- data store (\*\datastore), a mail-merge data source (\mailmerge), an embedded or linked font (\fontemb, \fontfile) and every shape or picture property (\shp..., \sp,
-- \sn, \sv, \picprop), since a property such as pibName can link a picture from another computer and its name can be
-- escaped or split. Control words are matched in any case, after the line breaks a reader skips are taken out. The same
-- check runs in the browser.
-- A kept file's name always ends in the extension of what it really is (kr_doc_file_name). Safe to run again.

-- Is this data: address a file KashRoot keeps (PDF, JPEG, PNG, WebP or safe RTF, up to about 2 MB)? Null is allowed.
create or replace function public.kr_doc_file_ok(p text) returns boolean
language plpgsql immutable set search_path = public as $$
declare raw bytea; t text;
begin
  if p is null then return true; end if;
  if char_length(p) > 3000000 then return false; end if;
  if p ~ '^data:(application/pdf|image/(jpeg|png|webp));base64,' then return true; end if;
  if p !~ '^data:application/rtf;base64,' then return false; end if;
  begin
    raw := decode(substr(p, 29), 'base64');
  exception when others then
    return false;
  end;
  -- A text document has no zero bytes; every other byte reads as one character in LATIN1, so nothing is lost.
  if position(decode('00', 'hex') in raw) > 0 then return false; end if;
  -- Lower case, without the carriage returns and line feeds an RTF reader skips (so \fi<newline>eld is still \field).
  t := lower(translate(convert_from(raw, 'LATIN1'), E'\r\n', ''));
  if left(ltrim(t, E' \t'), 5) <> '{\rtf' then return false; end if;
  if t ~ '\\(field|fldinst|fldrslt|obj[a-z]*|template|datastore|mailmerge|fontemb|fontfile|shp[a-z]*|sp|sn|sv|picprop)([^a-z]|$)' then return false; end if;
  return true;
end $$;

-- The name a kept file is stored under: the uploader's name without any path or extension, ending in the extension of
-- what the file really is (.pdf, .jpg, .png, .webp or .rtf). An .rtf may hold any text, so a lab must not be able to
-- hand a farmer "report.hta" or "report.bat" to save. Null when there is no file.
create or replace function public.kr_doc_file_name(p_name text, p_data text, p_fallback text) returns text
language sql immutable set search_path = public as $$
  select case when p_data is null then null else
    coalesce(nullif(
      left(btrim(regexp_replace(regexp_replace(regexp_replace(coalesce(p_name, ''), '^.*[\\/]', ''), '[[:cntrl:]<>:"|?*]', '', 'g'), '\.[^.]*$', ''), E' .\t'), 90),
    ''), p_fallback)
    || '.' || case substring(p_data from '^data:([^;,]+)')
                when 'application/pdf' then 'pdf' when 'image/jpeg' then 'jpg' when 'image/png' then 'png'
                when 'image/webp' then 'webp' when 'application/rtf' then 'rtf' else 'bin' end
  end
$$;

alter table public.lab_reports drop constraint if exists lab_reports_file_data_check;
alter table public.lab_reports add constraint lab_reports_file_data_check check (public.kr_doc_file_ok(file_data));
alter table public.dealer_licences drop constraint if exists dealer_licences_file_data_check;
alter table public.dealer_licences add constraint dealer_licences_file_data_check check (public.kr_doc_file_ok(file_data));

-- The lab's report (as in 20261128000000_soil_lab_tests.sql), now also taking a safe .rtf file.
create or replace function public.kr_lab_add_report(p_booking uuid, p_report_no text, p_tested_on date, p_results jsonb, p_remarks text, p_file_name text, p_file_data text) returns void
language plpgsql security definer set search_path = public as $$
declare b public.lab_bookings; x jsonb; clean jsonb := '[]'::jsonb; par text; val text; unit text; rate text; file text := nullif(p_file_data, '');
begin
  select * into b from public.lab_bookings where id = p_booking for update;
  if not found then raise exception 'That booking was not found.'; end if;
  perform public.kr_lab_org_ok(b.org_id, false);
  if b.status not in ('accepted', 'sample_collected', 'report_ready') then raise exception 'The report can be added after the request is accepted.'; end if;
  if p_results is not null and jsonb_typeof(p_results) <> 'array' then raise exception 'The values must be a list.'; end if;
  for x in select * from jsonb_array_elements(coalesce(p_results, '[]'::jsonb)) loop
    if jsonb_typeof(x) <> 'object' then raise exception 'Each value needs a name and a number.'; end if;
    par := btrim(coalesce(x ->> 'parameter', '')); val := btrim(coalesce(x ->> 'value', '')); unit := btrim(coalesce(x ->> 'unit', '')); rate := btrim(coalesce(x ->> 'rating', ''));
    if par = '' and val = '' then continue; end if;
    if char_length(par) not between 1 and 60 then raise exception 'Each value needs a name (up to 60 letters), for example "pH".'; end if;
    if char_length(val) not between 1 and 30 then raise exception 'Write the value of "%" (up to 30 characters).', par; end if;
    if char_length(unit) > 20 or char_length(rate) > 20 then raise exception 'The unit and the rating are short words (up to 20 letters).'; end if;
    clean := clean || jsonb_build_array(jsonb_build_object('parameter', par, 'value', val, 'unit', unit, 'rating', rate));
  end loop;
  if jsonb_array_length(clean) > 40 then raise exception 'Up to 40 values in one report.'; end if;
  if jsonb_array_length(clean) = 0 and file is null then raise exception 'Add the values, or the lab''s own file (PDF, photo or .rtf).'; end if;
  if file is not null and not public.kr_doc_file_ok(file) then
    raise exception 'The file must be a PDF, a photo (JPG, PNG or WebP) or a safe Rich Text (.rtf) document (no fields, links, shapes or embedded objects) of up to 2 MB.';
  end if;
  insert into public.lab_reports (booking_id, org_id, farmer_id, report_no, tested_on, results, remarks, file_name, file_data, uploaded_by)
  values (b.id, b.org_id, b.farmer_id, left(nullif(btrim(coalesce(p_report_no, '')), ''), 40), p_tested_on, clean, left(nullif(btrim(coalesce(p_remarks, '')), ''), 2000),
          public.kr_doc_file_name(p_file_name, file, 'lab-report'), file, auth.uid())
  on conflict (booking_id) do update set report_no = excluded.report_no, tested_on = excluded.tested_on, results = excluded.results, remarks = excluded.remarks,
    file_name = excluded.file_name, file_data = excluded.file_data, uploaded_by = excluded.uploaded_by;
  update public.lab_bookings set status = 'report_ready' where id = b.id;
  insert into public.email_outbox (kind, user_id, ref, detail) values ('lab_report_ready', b.farmer_id, b.code, left(b.test_name, 80));
end $$;
revoke all on function public.kr_lab_add_report(uuid, text, date, jsonb, text, text, text) from public, anon;
grant execute on function public.kr_lab_add_report(uuid, text, date, jsonb, text, text, text) to authenticated;

-- A dealer's licence file (as in 20261203000000_saved_on_server.sql), now also taking a safe .rtf file.
create or replace function public.kr_dealer_licence_send(p_kind text, p_file_name text, p_file_data text) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first'; end if;
  if p_file_data is null or char_length(p_file_data) <= 3000000 and not public.kr_doc_file_ok(p_file_data) then
    raise exception 'Send a PDF, a photo (JPG, PNG or WebP) or a safe Rich Text (.rtf) document (no fields, links, shapes or embedded objects)';
  end if;
  if char_length(p_file_data) > 3000000 then raise exception 'The file is too big: at most about 2 MB'; end if;
  insert into public.dealer_licences (dealer_id, kind, file_name, file_data)
  values (me, p_kind, public.kr_doc_file_name(p_file_name, p_file_data, 'licence'), p_file_data)
  on conflict (dealer_id, kind) do update
    set file_name = excluded.file_name, file_data = excluded.file_data, state = 'sent', note = null,
        sent_at = now(), checked_at = null, checked_by = null;
end $$;
revoke all on function public.kr_dealer_licence_send(text, text, text) from public, anon;
grant execute on function public.kr_dealer_licence_send(text, text, text) to authenticated;

notify pgrst, 'reload schema';
