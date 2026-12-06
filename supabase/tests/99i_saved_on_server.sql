-- What people type is kept on the server (20261203000000_saved_on_server.sql). Accounts D (a dealer) and F (a farmer), and
-- an admin A. Every account gets a profiles row from Supabase's own account list, and it follows a sign-in and a change of
-- "My details". Each person reads only their own sign-ins, stock, licence files and saved state, and cannot write any of it
-- around the functions; the admin reads them and is the only one who can mark a licence checked; a signed-out visitor gets
-- nothing. Rolled back.
\set ON_ERROR_STOP on
insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-0000-0000-0000000000d1', 'dealer@shop.in', '{"full_name":"Dealer D","portals":["dealer"],"phone":"9876500011"}'),
  ('00000000-0000-0000-0000-0000000000f1', 'farmer@orchard.in', '{"full_name":"Farmer F","portals":["farmer"],"profile_farmer":{"village":"Sopore"}}'),
  ('00000000-0000-0000-0000-0000000000a9', 'admin@kashroot.in', '{"full_name":"Admin A"}')
on conflict do nothing;
insert into public.staff_roles (user_id, role) values ('00000000-0000-0000-0000-0000000000a9', 'ADMIN') on conflict do nothing;
create temp table t (step text, ok boolean);
grant all on t to anon, authenticated;
\set d '00000000-0000-0000-0000-0000000000d1'
\set f '00000000-0000-0000-0000-0000000000f1'
\set a '00000000-0000-0000-0000-0000000000a9'

-- Supabase's account list is copied into profiles, and kept up to date.
insert into t select 'a new account gets a profiles row with its name, phone and portals',
  exists (select 1 from public.profiles where id = :'d' and full_name = 'Dealer D' and phone = '9876500011' and portals = array['dealer']);
insert into t select 'each portal''s "My details" are in profiles.details',
  (select details -> 'farmer' ->> 'village' from public.profiles where id = :'f') = 'Sopore';
update auth.users set last_sign_in_at = now(), raw_user_meta_data = raw_user_meta_data || '{"profile_dealer":{"shop":"Agro Mart"}}' where id = :'d';
insert into t select 'a sign-in and a change of details reach profiles',
  exists (select 1 from public.profiles where id = :'d' and last_sign_in_at is not null and details -> 'dealer' ->> 'shop' = 'Agro Mart');

-- The dealer: sign-ins, stock, a licence file, saved state.
set local role authenticated;
select set_config('request.jwt.claim.sub', :'d', true);
select public.kr_note_signin('dealer', 'Chrome on Android, Srinagar');
select public.kr_note_signin('dealer', 'Chrome on Android, Srinagar');
insert into t select 'a sign-in is recorded once (a reload within minutes is the same sign-in)',
  (select count(*) from public.signin_log where user_id = :'d' and portal = 'dealer' and device = 'Chrome on Android, Srinagar') = 1;
do $$ begin
  perform public.kr_note_signin('nowhere', null);
  insert into t values ('an unknown portal is refused', false);
exception when others then insert into t values ('an unknown portal is refused', sqlerrm like '%Unknown portal%');
end $$;
do $$ begin
  insert into public.signin_log (user_id, portal) values ('00000000-0000-0000-0000-0000000000f1', 'farmer');
  insert into t values ('nobody writes a sign-in for someone else', false);
exception when others then insert into t values ('nobody writes a sign-in for someone else', true);
end $$;
select public.kr_dealer_stock_save('[{"id":"B-2","name":"Urea 46%","batch":"U-101","expiry":"2027-01-31","stock":40,"type":"fertilizer","registered":false},
                                     {"id":"B-1","name":"","batch":"M-9","expiry":"2027-03","stock":3.6,"type":"odd","registered":true}]'::jsonb);
insert into t select 'the stock list is saved in order, tidied (a name, whole units, a known type)',
  (select string_agg(id || '/' || name || '/' || stock || '/' || type, ',' order by position) from public.dealer_stock where dealer_id = :'d') = 'B-2/Urea 46%/40/fertilizer,B-1/M-9/4/other';
select public.kr_dealer_stock_save('[{"id":"B-1","name":"Mancozeb 75 WP","batch":"M-9","expiry":"2027-03","stock":2,"type":"pesticide","registered":true}]'::jsonb);
insert into t select 'saving the list again changes, adds and removes in one step',
  (select string_agg(id || '/' || name || '/' || stock, ',') from public.dealer_stock where dealer_id = :'d') = 'B-1/Mancozeb 75 WP/2';
do $$ begin
  insert into public.dealer_stock (dealer_id, id, name, batch) values ('00000000-0000-0000-0000-0000000000d1', 'X', 'x', 'x');
  insert into t values ('stock is written only through kr_dealer_stock_save', false);
exception when others then insert into t values ('stock is written only through kr_dealer_stock_save', true);
end $$;
select public.kr_dealer_licence_send('gst', 'gst.pdf', 'data:application/pdf;base64,JVBERi0=');
insert into t select 'a licence file is sent as waiting, never verified by the dealer',
  (select state from public.dealer_licences where dealer_id = :'d' and kind = 'gst') = 'sent';
do $$ begin
  perform public.kr_dealer_licence_send('gst', 'page.html', 'data:text/html;base64,PGgxPg==');
  insert into t values ('only a PDF or a photo can be sent', false);
exception when others then insert into t values ('only a PDF or a photo can be sent', true);
end $$;
do $$ begin
  update public.dealer_licences set state = 'verified' where dealer_id = '00000000-0000-0000-0000-0000000000d1';
  insert into t values ('the dealer cannot mark a licence verified', false);
exception when others then insert into t values ('the dealer cannot mark a licence verified', true);
end $$;
do $$ begin
  perform public.kr_dealer_licence_check('00000000-0000-0000-0000-0000000000d1', 'gst', 'verified', null);
  insert into t values ('only an admin can check a licence', false);
exception when others then insert into t values ('only an admin can check a licence', sqlerrm like '%Only KashRoot admins%');
end $$;
insert into public.saved_state (key, value) values ('shop_cart', '[{"listing_id":"x","qty":2}]');
insert into public.saved_state (key, value) values ('cold_wizard:new', '{"name":"Al Noor"}');
insert into t select 'the dealer saves their own state', (select count(*) from public.saved_state where user_id = :'d') = 2;
do $$ begin
  insert into public.saved_state (key, value) values ('anything at all', '{}');
  insert into t values ('only the known kinds of state can be saved', false);
exception when others then insert into t values ('only the known kinds of state can be saved', true);
end $$;
do $$ begin
  insert into public.saved_state (user_id, key, value) values ('00000000-0000-0000-0000-0000000000f1', 'shop_cart', '[]');
  insert into t values ('nobody saves state into someone else''s account', false);
exception when others then insert into t values ('nobody saves state into someone else''s account', true);
end $$;
insert into t select 'the dealer sees only their own profile', (select count(*) from public.profiles) = 1;
reset role;

-- The farmer sees nothing of the dealer's.
set local role authenticated;
select set_config('request.jwt.claim.sub', :'f', true);
insert into t select 'another account reads none of the dealer''s sign-ins, stock, licences or state, nor their profile',
  (select count(*) from public.signin_log) + (select count(*) from public.dealer_stock) + (select count(*) from public.dealer_licences)
  + (select count(*) from public.saved_state) + (select count(*) from public.profiles where id <> :'f') = 0;
update public.saved_state set value = '[]' where user_id = :'d';
delete from public.saved_state where user_id = :'d';
select public.kr_dealer_stock_save('[]'::jsonb);
select public.kr_dealer_licence_remove('gst');
reset role;
insert into t select 'another account cannot change or remove the dealer''s state, stock or licence',
  (select count(*) from public.saved_state where user_id = :'d' and value <> '[]'::jsonb) = 2
  and (select count(*) from public.dealer_stock where dealer_id = :'d') = 1
  and (select count(*) from public.dealer_licences where dealer_id = :'d') = 1;

-- The admin (signed in with the second step, as the Admin portal requires) reads people, sign-ins, stock and licence files,
-- and checks the licence.
set local role authenticated;
select set_config('request.jwt.claim.sub', :'a', true);
select set_config('request.jwt.claims', '{"aal":"aal2"}', true);
insert into t select 'the admin reads every profile, sign-in, stock row and licence file',
  (select count(*) from public.profiles where id in (:'d', :'f', :'a')) = 3 and (select count(*) from public.signin_log where user_id = :'d') = 1
  and (select count(*) from public.dealer_stock where dealer_id = :'d') = 1 and (select count(*) from public.dealer_licences where dealer_id = :'d') = 1;
select public.kr_dealer_licence_check(:'d', 'gst', 'rejected', 'The photo is blurred');
insert into t select 'the admin can turn a licence down with a reason', exists (select 1 from public.dealer_licences where dealer_id = :'d' and state = 'rejected' and note = 'The photo is blurred');
select public.kr_dealer_licence_check(:'d', 'gst', 'verified', null);
insert into t select 'the admin marks a licence checked', exists (select 1 from public.dealer_licences where dealer_id = :'d' and state = 'verified' and checked_by = :'a');
select set_config('request.jwt.claims', '', true);
reset role;

-- A new file from the dealer waits for a check again.
set local role authenticated;
select set_config('request.jwt.claim.sub', :'d', true);
select public.kr_dealer_licence_send('gst', 'gst-2027.jpg', 'data:image/jpeg;base64,/9j/');
insert into t select 'a replaced file waits for a check again', (select state from public.dealer_licences where dealer_id = :'d' and kind = 'gst') = 'sent';
reset role;

-- Signed out: nothing.
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$ begin
  perform 1 from public.profiles;
  insert into t values ('a signed-out visitor cannot read profiles', false);
exception when others then insert into t values ('a signed-out visitor cannot read profiles', true);
end $$;
do $$ begin
  perform public.kr_note_signin('farmer', null);
  insert into t values ('a signed-out visitor cannot write a sign-in', false);
exception when others then insert into t values ('a signed-out visitor cannot write a sign-in', true);
end $$;
do $$ begin
  perform 1 from public.saved_state;
  insert into t values ('a signed-out visitor cannot read saved state', false);
exception when others then insert into t values ('a signed-out visitor cannot read saved state', true);
end $$;
reset role;

select count(*) filter (where not ok) > 0 as bad, coalesce(string_agg(step, '; ') filter (where not ok), '') as which from t \gset
\if :bad
\echo 'FAIL: saved on the server —' :'which'
select 1 / 0 as fail;
\else
\echo 'PASS: accounts copied to profiles; sign-ins, dealer stock and licences, and saved state are each person''s own; only an admin checks a licence; the signed-out get nothing'
\endif
