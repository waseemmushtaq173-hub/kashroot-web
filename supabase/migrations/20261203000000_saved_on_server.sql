-- KashRoot: what people type is kept on the server, not only on their phone.
--
-- Until now a few screens kept what people typed only in the phone's browser storage, so it never reached Supabase, was lost
-- with the phone or a cleared browser, and nobody running KashRoot could see it. From this step:
--   * profiles        one row per account (name, email, phone, the portals it joined, each portal's "My details", when it
--                     was made and last signed in). A copy of Supabase's own account list (Authentication → Users), kept up
--                     to date by a trigger, so accounts can be seen and counted in the Table Editor next to everything else.
--   * signin_log      each sign-in to a portal: who, which portal, when, on what device ("Chrome on Android").
--   * dealer_stock    an agro-dealer's batch-coded stock (Dealer → Inventory).
--   * dealer_licences the licence files a dealer sends (Dealer → Compliance). "Verified" only when a KashRoot admin checked
--                     the file (kr_dealer_licence_check); choosing a file no longer marks it verified.
--   * saved_state     what else a person is part-way through: the season planner's ticks and sums, the Kissan Tools cart, and
--                     a cold store owner's unfinished setup.
-- Each person reads and changes only their own rows; admins can read profiles, sign-ins, dealer stock and licences.
-- Run after 20261202000000_cold_share_consent.sql. Safe to run again.

-- ───────────────────────── profiles ─────────────────────────
create table if not exists public.profiles (
  id              uuid primary key references auth.users (id) on delete cascade,
  email           text,
  phone           text,
  full_name       text,
  -- the portals this account joined (user_metadata.portals)
  portals         text[] not null default '{}',
  -- each portal's "My details" ({ "farmer": {...}, "dealer": {...} }), from user_metadata.profile_<portal>
  details         jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now(),
  last_sign_in_at timestamptz,
  updated_at      timestamptz not null default now()
);
create index if not exists profiles_created on public.profiles (created_at desc);
alter table public.profiles enable row level security;
revoke all on public.profiles from anon, authenticated;
grant select on public.profiles to authenticated;
drop policy if exists profiles_own_or_admin on public.profiles;
create policy profiles_own_or_admin on public.profiles for select to authenticated
  using (id = auth.uid() or public.kr_has_role('ADMIN'));

-- The portals in user_metadata (a list), and each portal's details (profile_farmer → farmer). Internal.
create or replace function public.kr_profile_portals(meta jsonb) returns text[]
language sql immutable set search_path = public as $$
  select coalesce(array(
    select left(p, 20) from jsonb_array_elements_text(case when jsonb_typeof(meta -> 'portals') = 'array' then meta -> 'portals' else '[]'::jsonb end) as e(p)
  ), '{}')
$$;
create or replace function public.kr_profile_details(meta jsonb) returns jsonb
language sql immutable set search_path = public as $$
  select coalesce(jsonb_object_agg(substr(e.k, 9), e.v), '{}'::jsonb)
  from jsonb_each(case when jsonb_typeof(meta) = 'object' then meta else '{}'::jsonb end) as e(k, v)
  where e.k like 'profile\_%' escape '\' and jsonb_typeof(e.v) = 'object'
$$;
revoke all on function public.kr_profile_portals(jsonb) from public, anon, authenticated;
revoke all on function public.kr_profile_details(jsonb) from public, anon, authenticated;

-- Keeps the copy up to date. A sign-up or sign-in never fails because of it.
create or replace function public.kr_profile_sync() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    insert into public.profiles as p (id, email, phone, full_name, portals, details, created_at, last_sign_in_at, updated_at)
    values (
      new.id,
      new.email,
      coalesce(nullif(new.phone, ''), left(new.raw_user_meta_data ->> 'phone', 20)),
      left(new.raw_user_meta_data ->> 'full_name', 120),
      public.kr_profile_portals(new.raw_user_meta_data),
      public.kr_profile_details(new.raw_user_meta_data),
      coalesce(new.created_at, now()),
      new.last_sign_in_at,
      now())
    on conflict (id) do update
      set email = excluded.email, phone = excluded.phone, full_name = excluded.full_name, portals = excluded.portals,
          details = excluded.details, last_sign_in_at = excluded.last_sign_in_at, updated_at = now();
  exception when others then
    null;
  end;
  return new;
end $$;
revoke all on function public.kr_profile_sync() from public, anon, authenticated;
drop trigger if exists kr_profile_sync on auth.users;
create trigger kr_profile_sync after insert or update of email, phone, raw_user_meta_data, last_sign_in_at on auth.users
  for each row execute function public.kr_profile_sync();

-- Accounts made before this step.
insert into public.profiles (id, email, phone, full_name, portals, details, created_at, last_sign_in_at)
select u.id, u.email, coalesce(nullif(u.phone, ''), left(u.raw_user_meta_data ->> 'phone', 20)), left(u.raw_user_meta_data ->> 'full_name', 120),
       public.kr_profile_portals(u.raw_user_meta_data), public.kr_profile_details(u.raw_user_meta_data), coalesce(u.created_at, now()), u.last_sign_in_at
from auth.users u
on conflict (id) do update
  set email = excluded.email, phone = excluded.phone, full_name = excluded.full_name, portals = excluded.portals,
      details = excluded.details, last_sign_in_at = excluded.last_sign_in_at, updated_at = now();

-- ───────────────────────── sign-ins ─────────────────────────
create table if not exists public.signin_log (
  id      bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  portal  text not null check (portal in ('farmer', 'buyer', 'kissan', 'rental', 'tracking', 'dealer', 'expert', 'trader', 'admin', 'business', 'hub')),
  device  text check (device is null or char_length(device) <= 80),
  at      timestamptz not null default now()
);
create index if not exists signin_log_user on public.signin_log (user_id, at desc);
create index if not exists signin_log_at on public.signin_log (at desc);
alter table public.signin_log enable row level security;
revoke all on public.signin_log from anon, authenticated;
grant select on public.signin_log to authenticated;
drop policy if exists signin_log_own_or_admin on public.signin_log;
create policy signin_log_own_or_admin on public.signin_log for select to authenticated
  using (user_id = auth.uid() or public.kr_has_role('ADMIN'));

-- Called by the site when a person signs in to a portal (or taps "Continue as …"). The same portal and device again within
-- five minutes is the same sign-in (a reload), not a new one.
create or replace function public.kr_note_signin(p_portal text, p_device text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  me uuid := auth.uid();
  d  text := nullif(btrim(left(regexp_replace(coalesce(p_device, ''), '[^[:alnum:][:space:].,''()/-]', '', 'g'), 80)), '');
begin
  if me is null then return; end if;
  if p_portal is null or p_portal not in ('farmer', 'buyer', 'kissan', 'rental', 'tracking', 'dealer', 'expert', 'trader', 'admin', 'business', 'hub') then
    raise exception 'Unknown portal';
  end if;
  if exists (select 1 from public.signin_log s where s.user_id = me and s.portal = p_portal and s.device is not distinct from d and s.at > now() - interval '5 minutes') then
    return;
  end if;
  insert into public.signin_log (user_id, portal, device) values (me, p_portal, d);
end $$;
revoke all on function public.kr_note_signin(text, text) from public, anon;
grant execute on function public.kr_note_signin(text, text) to authenticated;

-- ───────────────────────── dealer stock ─────────────────────────
create table if not exists public.dealer_stock (
  dealer_id    uuid not null references auth.users (id) on delete cascade,
  -- the id the dealer's screen gave the batch ("B-LZ3K9A1F")
  id           text not null check (id ~ '^[A-Za-z0-9_-]{1,40}$'),
  name         text not null check (char_length(name) between 1 and 120),
  batch        text not null check (char_length(batch) between 1 and 60),
  expiry       text check (expiry is null or char_length(expiry) <= 30),
  stock        integer not null default 0 check (stock between 0 and 100000000),
  manufacturer text check (manufacturer is null or char_length(manufacturer) <= 120),
  type         text not null default 'other' check (type in ('fertilizer', 'pesticide', 'seed', 'other')),
  registration text check (registration is null or char_length(registration) <= 80),
  -- written to the batch registry farmers check (fertilizer_batches)
  registered   boolean not null default false,
  -- the order on the dealer's screen (0 = top)
  position     integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (dealer_id, id)
);
create index if not exists dealer_stock_dealer on public.dealer_stock (dealer_id, position);
alter table public.dealer_stock enable row level security;
revoke all on public.dealer_stock from anon, authenticated;
grant select on public.dealer_stock to authenticated;
drop policy if exists dealer_stock_own_or_admin on public.dealer_stock;
create policy dealer_stock_own_or_admin on public.dealer_stock for select to authenticated
  using (dealer_id = auth.uid() or public.kr_has_role('ADMIN'));

-- The dealer's whole list as it is on the screen now (newest first): adds, changes and removes in one step.
create or replace function public.kr_dealer_stock_save(p_rows jsonb) returns integer
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid(); n integer;
begin
  if me is null then raise exception 'Sign in first'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'The stock list was not readable'; end if;
  if jsonb_array_length(p_rows) > 2000 then raise exception 'At most 2,000 batches can be kept'; end if;
  delete from public.dealer_stock s
   where s.dealer_id = me and not exists (select 1 from jsonb_array_elements(p_rows) r where r ->> 'id' = s.id);
  insert into public.dealer_stock as s (dealer_id, id, name, batch, expiry, stock, manufacturer, type, registration, registered, position)
  select distinct on (r ->> 'id')
         me, r ->> 'id', left(coalesce(nullif(btrim(r ->> 'name'), ''), btrim(r ->> 'batch')), 120), left(btrim(r ->> 'batch'), 60),
         left(nullif(btrim(r ->> 'expiry'), ''), 30),
         least(100000000, greatest(0, round(coalesce(nullif(r ->> 'stock', '')::numeric, 0))))::integer,
         left(nullif(btrim(r ->> 'manufacturer'), ''), 120),
         case when r ->> 'type' in ('fertilizer', 'pesticide', 'seed') then r ->> 'type' else 'other' end,
         left(nullif(btrim(r ->> 'registration'), ''), 80),
         coalesce((r ->> 'registered')::boolean, false), (o - 1)::integer
  from jsonb_array_elements(p_rows) with ordinality as t(r, o)
  where coalesce(r ->> 'id', '') ~ '^[A-Za-z0-9_-]{1,40}$' and nullif(btrim(r ->> 'batch'), '') is not null
  order by r ->> 'id', o
  on conflict (dealer_id, id) do update
    set name = excluded.name, batch = excluded.batch, expiry = excluded.expiry, stock = excluded.stock, manufacturer = excluded.manufacturer,
        type = excluded.type, registration = excluded.registration, registered = excluded.registered, position = excluded.position,
        updated_at = case
          when (s.name, s.batch, s.expiry, s.stock, s.manufacturer, s.type, s.registration, s.registered)
               is distinct from (excluded.name, excluded.batch, excluded.expiry, excluded.stock, excluded.manufacturer, excluded.type, excluded.registration, excluded.registered)
          then now() else s.updated_at end;
  get diagnostics n = row_count;
  return n;
end $$;
revoke all on function public.kr_dealer_stock_save(jsonb) from public, anon;
grant execute on function public.kr_dealer_stock_save(jsonb) to authenticated;

-- ───────────────────────── dealer licences ─────────────────────────
create table if not exists public.dealer_licences (
  dealer_id  uuid not null references auth.users (id) on delete cascade,
  kind       text not null check (kind in ('insecticide', 'fertiliser', 'seed', 'gst')),
  file_name  text not null check (char_length(file_name) between 1 and 100),
  file_data  text not null check (file_data ~ '^data:(application/pdf|image/(jpeg|png|webp));base64,' and char_length(file_data) <= 3000000),
  -- sent: waiting for KashRoot; verified / rejected: a KashRoot admin looked at the file
  state      text not null default 'sent' check (state in ('sent', 'verified', 'rejected')),
  note       text check (note is null or char_length(note) <= 300),
  sent_at    timestamptz not null default now(),
  checked_at timestamptz,
  checked_by uuid references auth.users (id) on delete set null,
  primary key (dealer_id, kind)
);
create index if not exists dealer_licences_waiting on public.dealer_licences (state, sent_at);
alter table public.dealer_licences enable row level security;
revoke all on public.dealer_licences from anon, authenticated;
grant select on public.dealer_licences to authenticated;
drop policy if exists dealer_licences_own_or_admin on public.dealer_licences;
create policy dealer_licences_own_or_admin on public.dealer_licences for select to authenticated
  using (dealer_id = auth.uid() or public.kr_has_role('ADMIN'));

-- The dealer sends (or replaces) a licence file: it waits for KashRoot again.
create or replace function public.kr_dealer_licence_send(p_kind text, p_file_name text, p_file_data text) returns void
language plpgsql security definer set search_path = public as $$
declare me uuid := auth.uid();
begin
  if me is null then raise exception 'Sign in first'; end if;
  if p_file_data is null or p_file_data !~ '^data:(application/pdf|image/(jpeg|png|webp));base64,' then
    raise exception 'Send a PDF or a photo (JPG, PNG or WebP)';
  end if;
  if char_length(p_file_data) > 3000000 then raise exception 'The file is too big: at most about 2 MB'; end if;
  insert into public.dealer_licences (dealer_id, kind, file_name, file_data)
  values (me, p_kind, left(coalesce(nullif(btrim(p_file_name), ''), 'licence'), 100), p_file_data)
  on conflict (dealer_id, kind) do update
    set file_name = excluded.file_name, file_data = excluded.file_data, state = 'sent', note = null,
        sent_at = now(), checked_at = null, checked_by = null;
end $$;
revoke all on function public.kr_dealer_licence_send(text, text, text) from public, anon;
grant execute on function public.kr_dealer_licence_send(text, text, text) to authenticated;

create or replace function public.kr_dealer_licence_remove(p_kind text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  delete from public.dealer_licences where dealer_id = auth.uid() and kind = p_kind;
end $$;
revoke all on function public.kr_dealer_licence_remove(text) from public, anon;
grant execute on function public.kr_dealer_licence_remove(text) to authenticated;

-- A KashRoot admin looked at the file: verified, or rejected with a short reason the dealer sees.
create or replace function public.kr_dealer_licence_check(p_dealer uuid, p_kind text, p_state text, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only KashRoot admins can check licences'; end if;
  if p_state not in ('verified', 'rejected') then raise exception 'Choose verified or rejected'; end if;
  update public.dealer_licences
     set state = p_state, note = nullif(left(btrim(coalesce(p_note, '')), 300), ''), checked_at = now(), checked_by = auth.uid()
   where dealer_id = p_dealer and kind = p_kind;
  if not found then raise exception 'That licence file is no longer there'; end if;
end $$;
revoke all on function public.kr_dealer_licence_check(uuid, text, text, text) from public, anon;
grant execute on function public.kr_dealer_licence_check(uuid, text, text, text) to authenticated;

-- ───────────────────────── what else a person is part-way through ─────────────────────────
create table if not exists public.saved_state (
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  -- season_ticks / season_roi: Farmer → Season planner; shop_cart: Kissan Tools;
  -- cold_wizard:new or cold_wizard:<listing id>: a cold store owner's unfinished setup
  key        text not null check (key in ('season_ticks', 'season_roi', 'shop_cart') or key ~ '^cold_wizard:(new|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$'),
  value      jsonb not null check (pg_column_size(value) <= 1000000),
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.saved_state enable row level security;
revoke all on public.saved_state from anon, authenticated;
grant select, insert, update, delete on public.saved_state to authenticated;
drop policy if exists saved_state_own on public.saved_state;
create policy saved_state_own on public.saved_state for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

notify pgrst, 'reload schema';
