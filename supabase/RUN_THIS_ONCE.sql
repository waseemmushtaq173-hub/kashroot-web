-- KashRoot: ALL database setup in one file.
-- Supabase → SQL Editor → New query → paste this whole file → Run.
-- Safe to run more than once: it only adds what is missing and updates functions.
-- Generated from supabase/migrations/ (oldest first).

-- ════════ 20261010000000_fertilizer_batches.sql ════════
-- Shared fertiliser / agro-input batch registry.
-- Anyone can look a batch up; only accounts an administrator has approved as
-- DEALER, MANUFACTURER or ADMIN (set in app_metadata, which users cannot edit)
-- can register or edit batches.
--
-- Run once: Supabase dashboard → SQL Editor → paste → Run.
-- Approve a dealer: Authentication → Users → user → edit "Raw app meta data":
--   { "role": "DEALER" }

create table if not exists public.fertilizer_batches (
  batch_code    text primary key check (char_length(batch_code) between 3 and 40),
  product       text not null,
  manufacturer  text not null,
  grade         text,
  mfg_date      date,
  expiry_date   date,
  registered_by uuid default auth.uid() references auth.users (id) on delete set null,
  registered_at timestamptz not null default now()
);

alter table public.fertilizer_batches enable row level security;

drop policy if exists "Anyone can verify a batch" on public.fertilizer_batches;
create policy "Anyone can verify a batch"
  on public.fertilizer_batches for select
  using (true);

drop policy if exists "Approved dealers register batches" on public.fertilizer_batches;
create policy "Approved dealers register batches"
  on public.fertilizer_batches for insert to authenticated
  with check (
    coalesce(auth.jwt() -> 'app_metadata' ->> 'role', '') in ('DEALER', 'MANUFACTURER', 'ADMIN')
    and registered_by = auth.uid()
  );

drop policy if exists "Dealers edit their own batches" on public.fertilizer_batches;
create policy "Dealers edit their own batches"
  on public.fertilizer_batches for update to authenticated
  using (registered_by = auth.uid())
  with check (registered_by = auth.uid());

-- ════════ 20261011000000_kashroot_core.sql ════════
-- KashRoot shared data, used by every portal:
--   * staff roles (admin, agronomist/expert, verified dealer) and requests for them
--   * advisory: questions, soil-test bookings and video calls between farmers and experts
--   * rentals: cold stores and machinery, with bookings paid straight to the owner by UPI
--   * marketplace listings and pay-after-delivery orders
--   * payout (bank / UPI) details, shown only to the other side of a booking or order
--   * consignments tracked by the driver's phone GPS
--   * orchard blocks and spray logs
--   * an open fertiliser / pesticide batch registry with dealer verification
--
-- Run once: Supabase dashboard → SQL Editor → New query → paste this file → Run.
-- It is safe to run again. Then make yourself the admin (same SQL Editor):
--   select public.kr_make_admin('you@example.com');
--
-- Every table has row-level security. Status changes that involve both sides
-- (accepting a booking, confirming a payment) go through the kr_* functions,
-- which check who is calling, so nobody can edit the other side's fields.

-- ───────────────────────── helpers ─────────────────────────
create or replace function public.kr_touch() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ───────────────────────── staff roles ─────────────────────────
create table if not exists public.staff_roles (
  user_id    uuid not null references auth.users (id) on delete cascade,
  role       text not null check (role in ('ADMIN', 'EXPERT', 'DEALER', 'REPORTER')),
  granted_by uuid references auth.users (id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key (user_id, role)
);
alter table public.staff_roles enable row level security;

create or replace function public.kr_has_role(wanted text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff_roles where user_id = auth.uid() and role = wanted)
$$;

drop policy if exists "Own roles, admins see all" on public.staff_roles;
create policy "Own roles, admins see all" on public.staff_roles for select to authenticated
  using (user_id = auth.uid() or public.kr_has_role('ADMIN'));

create table if not exists public.role_requests (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  role       text not null check (role in ('EXPERT', 'DEALER', 'REPORTER')),
  full_name  text not null check (char_length(full_name) between 1 and 80),
  phone      text check (char_length(phone) <= 20),
  email      text check (char_length(email) <= 120),
  details    text check (char_length(details) <= 1000),
  status     text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  decided_by uuid references auth.users (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, role)
);
alter table public.role_requests enable row level security;
drop policy if exists "Own requests, admins see all" on public.role_requests;
create policy "Own requests, admins see all" on public.role_requests for select to authenticated
  using (user_id = auth.uid() or public.kr_has_role('ADMIN'));

-- Ask to be an expert or a verified dealer (asking again resets it to pending).
create or replace function public.kr_request_role(p_role text, p_name text, p_phone text, p_email text, p_details text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if p_role not in ('EXPERT', 'DEALER', 'REPORTER') then raise exception 'Unknown role'; end if;
  insert into public.role_requests (user_id, role, full_name, phone, email, details)
  values (auth.uid(), p_role, p_name, p_phone, p_email, p_details)
  on conflict (user_id, role) do update
    set full_name = excluded.full_name, phone = excluded.phone, email = excluded.email,
        details = excluded.details, status = 'pending', decided_by = null, decided_at = null, created_at = now()
    where public.role_requests.status <> 'approved';
end $$;

create or replace function public.kr_grant_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  if p_role not in ('ADMIN', 'EXPERT', 'DEALER', 'REPORTER') then raise exception 'Unknown role'; end if;
  insert into public.staff_roles (user_id, role, granted_by) values (p_user, p_role, auth.uid())
  on conflict do nothing;
  update public.role_requests set status = 'approved', decided_by = auth.uid(), decided_at = now()
  where user_id = p_user and role = p_role;
end $$;

create or replace function public.kr_reject_role(p_request uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  update public.role_requests set status = 'rejected', decided_by = auth.uid(), decided_at = now()
  where id = p_request and status = 'pending';
end $$;

create or replace function public.kr_revoke_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  if p_user = auth.uid() and p_role = 'ADMIN' then raise exception 'You cannot remove your own admin role'; end if;
  delete from public.staff_roles where user_id = p_user and role = p_role;
end $$;

-- First admin. Run from the SQL Editor only (not callable from the website).
create or replace function public.kr_make_admin(p_email text) returns text
language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  select id into uid from auth.users where lower(email) = lower(trim(p_email));
  if uid is null then return 'No account with that email: create it on the website first.'; end if;
  insert into public.staff_roles (user_id, role) values (uid, 'ADMIN') on conflict do nothing;
  return 'Done: ' || p_email || ' is now a KashRoot admin.';
end $$;
revoke execute on function public.kr_make_admin(text) from public, anon, authenticated;

-- ───────────────────────── advisory ─────────────────────────
create table if not exists public.advisory_requests (
  id             uuid primary key default gen_random_uuid(),
  farmer_id      uuid not null default auth.uid() references auth.users (id) on delete cascade,
  farmer_name    text not null check (char_length(farmer_name) between 1 and 80),
  farmer_phone   text check (char_length(farmer_phone) <= 20),
  district       text check (char_length(district) <= 80),
  kind           text not null check (kind in ('question', 'soil_test', 'video_call')),
  crop           text check (char_length(crop) <= 60),
  message        text not null check (char_length(message) between 1 and 2000),
  photo          text check (photo is null or (photo like 'data:image/%' and char_length(photo) <= 600000)),
  preferred_time text check (char_length(preferred_time) <= 80),
  lang           text not null default 'en' check (lang in ('en', 'hi', 'ur', 'ks')),
  status         text not null default 'open' check (status in ('open', 'accepted', 'answered', 'closed')),
  expert_id      uuid references auth.users (id) on delete set null,
  expert_name    text check (char_length(expert_name) <= 80),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists advisory_requests_farmer on public.advisory_requests (farmer_id, created_at desc);
create index if not exists advisory_requests_status on public.advisory_requests (status, created_at desc);
alter table public.advisory_requests enable row level security;
drop trigger if exists advisory_requests_touch on public.advisory_requests;
create trigger advisory_requests_touch before update on public.advisory_requests for each row execute function public.kr_touch();

create or replace function public.kr_can_see_request(p_request uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.advisory_requests r
    where r.id = p_request
      and (r.farmer_id = auth.uid() or public.kr_has_role('EXPERT') or public.kr_has_role('ADMIN'))
  )
$$;

drop policy if exists "Farmers see theirs, experts see all" on public.advisory_requests;
create policy "Farmers see theirs, experts see all" on public.advisory_requests for select to authenticated
  using (farmer_id = auth.uid() or public.kr_has_role('EXPERT') or public.kr_has_role('ADMIN'));
drop policy if exists "Farmers open requests" on public.advisory_requests;
create policy "Farmers open requests" on public.advisory_requests for insert to authenticated
  with check (farmer_id = auth.uid() and status = 'open' and expert_id is null and expert_name is null);

create table if not exists public.advisory_messages (
  id          bigint generated always as identity primary key,
  request_id  uuid not null references public.advisory_requests (id) on delete cascade,
  sender_id   uuid default auth.uid() references auth.users (id) on delete set null,
  sender_role text not null check (sender_role in ('farmer', 'expert', 'ai')),
  sender_name text check (char_length(sender_name) <= 80),
  body        text not null check (char_length(body) between 1 and 4000),
  created_at  timestamptz not null default now()
);
create index if not exists advisory_messages_request on public.advisory_messages (request_id, id);
alter table public.advisory_messages enable row level security;
drop policy if exists "Participants read messages" on public.advisory_messages;
create policy "Participants read messages" on public.advisory_messages for select to authenticated
  using (public.kr_can_see_request(request_id));
drop policy if exists "Participants write messages" on public.advisory_messages;
create policy "Participants write messages" on public.advisory_messages for insert to authenticated
  with check (
    sender_id = auth.uid() and (
      (sender_role in ('farmer', 'ai') and exists (select 1 from public.advisory_requests r where r.id = request_id and r.farmer_id = auth.uid()))
      or (sender_role = 'expert' and (public.kr_has_role('EXPERT') or public.kr_has_role('ADMIN')))
    )
  );

-- A reply moves the request along: expert reply → answered; farmer follow-up → open again.
create or replace function public.kr_after_message() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.advisory_requests r set
    status = case
      when r.status = 'closed' then r.status
      when new.sender_role = 'expert' then case when r.kind = 'video_call' and r.status = 'accepted' then 'accepted' else 'answered' end
      when new.sender_role = 'farmer' and r.status = 'answered' then 'open'
      else r.status end,
    expert_id   = coalesce(r.expert_id, case when new.sender_role = 'expert' then new.sender_id end),
    expert_name = coalesce(r.expert_name, case when new.sender_role = 'expert' then new.sender_name end)
  where r.id = new.request_id;
  return new;
end $$;
drop trigger if exists advisory_messages_after on public.advisory_messages;
create trigger advisory_messages_after after insert on public.advisory_messages for each row execute function public.kr_after_message();

-- accept (expert takes it / will join the call), close, reopen.
create or replace function public.kr_advisory_set(p_request uuid, p_action text, p_name text default null) returns void
language plpgsql security definer set search_path = public as $$
declare r public.advisory_requests;
begin
  select * into r from public.advisory_requests where id = p_request for update;
  if not found then raise exception 'Request not found'; end if;
  if p_action = 'accept' then
    if not (public.kr_has_role('EXPERT') or public.kr_has_role('ADMIN')) then raise exception 'Only an approved expert can accept'; end if;
    if r.status = 'closed' then raise exception 'This request is closed'; end if;
    update public.advisory_requests set status = 'accepted', expert_id = auth.uid(), expert_name = coalesce(nullif(trim(p_name), ''), expert_name) where id = p_request;
  elsif p_action = 'close' then
    if not (r.farmer_id = auth.uid() or r.expert_id = auth.uid() or public.kr_has_role('ADMIN')) then raise exception 'Not allowed'; end if;
    update public.advisory_requests set status = 'closed' where id = p_request;
  elsif p_action = 'reopen' then
    if r.farmer_id <> auth.uid() then raise exception 'Not allowed'; end if;
    update public.advisory_requests set status = 'open' where id = p_request;
  else
    raise exception 'Unknown action';
  end if;
end $$;

-- Video-call signalling (WebRTC offer/answer/ICE), read by polling.
create table if not exists public.call_signals (
  id         bigint generated always as identity primary key,
  request_id uuid not null references public.advisory_requests (id) on delete cascade,
  sender_id  uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind       text not null check (kind in ('join', 'offer', 'answer', 'ice', 'bye')),
  payload    jsonb,
  created_at timestamptz not null default now()
);
create index if not exists call_signals_request on public.call_signals (request_id, id);
alter table public.call_signals enable row level security;
drop policy if exists "Call participants read signals" on public.call_signals;
create policy "Call participants read signals" on public.call_signals for select to authenticated
  using (public.kr_can_see_request(request_id));
drop policy if exists "Call participants send signals" on public.call_signals;
create policy "Call participants send signals" on public.call_signals for insert to authenticated
  with check (sender_id = auth.uid() and public.kr_can_see_request(request_id) and octet_length(coalesce(payload::text, '')) <= 20000);

-- ───────────────────────── payout details ─────────────────────────
create table if not exists public.payout_accounts (
  user_id        uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  account_name   text not null check (char_length(account_name) between 2 and 80),
  upi_id         text check (upi_id is null or upi_id ~ '^[A-Za-z0-9._-]{2,64}@[A-Za-z]{2,64}$'),
  account_number text check (account_number is null or account_number ~ '^[0-9]{6,20}$'),
  ifsc           text check (ifsc is null or ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  bank_name      text check (char_length(bank_name) <= 80),
  updated_at     timestamptz not null default now(),
  check (upi_id is not null or (account_number is not null and ifsc is not null))
);
alter table public.payout_accounts enable row level security;
drop trigger if exists payout_accounts_touch on public.payout_accounts;
create trigger payout_accounts_touch before update on public.payout_accounts for each row execute function public.kr_touch();
drop policy if exists "Own payout details" on public.payout_accounts;
create policy "Own payout details" on public.payout_accounts for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ───────────────────────── rentals ─────────────────────────
create table if not exists public.rental_listings (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind        text not null check (kind in ('cold_store', 'machinery')),
  title       text not null check (char_length(title) between 2 and 100),
  owner_name  text not null check (char_length(owner_name) between 1 and 80),
  phone       text not null check (char_length(phone) between 6 and 20),
  district    text not null check (char_length(district) between 2 and 80),
  address     text check (char_length(address) <= 200),
  unit        text not null check (unit in ('box_month', 'day', 'hour')),
  capacity    integer not null check (capacity between 1 and 10000000),
  available   integer not null check (available >= 0),
  rate        numeric(12, 2) not null check (rate >= 0),
  min_units   integer not null default 1 check (min_units >= 1),
  temperature text check (char_length(temperature) <= 40),
  details     text check (char_length(details) <= 1000),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (available <= capacity)
);
create index if not exists rental_listings_kind on public.rental_listings (kind, district) where active;
alter table public.rental_listings enable row level security;
drop trigger if exists rental_listings_touch on public.rental_listings;
create trigger rental_listings_touch before update on public.rental_listings for each row execute function public.kr_touch();
drop policy if exists "Anyone browses active listings" on public.rental_listings;
create policy "Anyone browses active listings" on public.rental_listings for select
  using (active or owner_id = auth.uid());
drop policy if exists "Owners add listings" on public.rental_listings;
create policy "Owners add listings" on public.rental_listings for insert to authenticated with check (owner_id = auth.uid());
drop policy if exists "Owners edit listings" on public.rental_listings;
create policy "Owners edit listings" on public.rental_listings for update to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid());
drop policy if exists "Owners remove listings" on public.rental_listings;
create policy "Owners remove listings" on public.rental_listings for delete to authenticated using (owner_id = auth.uid());

create table if not exists public.rental_bookings (
  id           uuid primary key default gen_random_uuid(),
  listing_id   uuid not null references public.rental_listings (id) on delete cascade,
  owner_id     uuid references auth.users (id) on delete cascade,
  renter_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  renter_name  text not null check (char_length(renter_name) between 1 and 80),
  renter_phone text not null check (char_length(renter_phone) between 6 and 20),
  units        integer not null check (units >= 1),
  duration     integer not null check (duration between 1 and 365),
  start_date   date not null,
  amount       numeric(12, 2) not null default 0,
  payment_ref  text check (payment_ref is null or payment_ref ~ '^[A-Za-z0-9]{6,30}$'),
  status       text not null default 'requested' check (status in ('requested', 'paid', 'confirmed', 'rejected', 'cancelled', 'completed')),
  owner_note   text check (char_length(owner_note) <= 300),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists rental_bookings_renter on public.rental_bookings (renter_id, created_at desc);
create index if not exists rental_bookings_owner on public.rental_bookings (owner_id, created_at desc);
alter table public.rental_bookings enable row level security;
drop trigger if exists rental_bookings_touch on public.rental_bookings;
create trigger rental_bookings_touch before update on public.rental_bookings for each row execute function public.kr_touch();

-- Price and owner always come from the listing, never from the browser.
create or replace function public.kr_before_booking() returns trigger
language plpgsql security definer set search_path = public as $$
declare l public.rental_listings;
begin
  select * into l from public.rental_listings where id = new.listing_id;
  if not found or not l.active then raise exception 'This listing is not available'; end if;
  if l.owner_id = new.renter_id then raise exception 'You cannot book your own listing'; end if;
  if new.units < l.min_units then raise exception 'Minimum booking is % %', l.min_units, case when l.unit = 'box_month' then 'boxes' else 'units' end; end if;
  if new.units > l.available then raise exception 'Only % available right now', l.available; end if;
  if new.status not in ('requested', 'paid') then raise exception 'New bookings start as requested or paid'; end if;
  if new.status = 'paid' and new.payment_ref is null then raise exception 'Enter the UPI / bank reference number of your payment'; end if;
  new.owner_id := l.owner_id;
  new.amount := round(l.rate * new.units * new.duration, 2);
  new.owner_note := null;
  return new;
end $$;
drop trigger if exists rental_bookings_before on public.rental_bookings;
create trigger rental_bookings_before before insert on public.rental_bookings for each row execute function public.kr_before_booking();

drop policy if exists "Renters and owners see bookings" on public.rental_bookings;
create policy "Renters and owners see bookings" on public.rental_bookings for select to authenticated
  using (renter_id = auth.uid() or owner_id = auth.uid());
drop policy if exists "Renters request bookings" on public.rental_bookings;
create policy "Renters request bookings" on public.rental_bookings for insert to authenticated
  with check (renter_id = auth.uid());

-- renter: pay, cancel · owner: confirm (holds the space), reject, complete (frees it)
create or replace function public.kr_booking_action(p_booking uuid, p_action text, p_ref text default null, p_note text default null)
returns public.rental_bookings language plpgsql security definer set search_path = public as $$
declare b public.rental_bookings; l public.rental_listings;
begin
  select * into b from public.rental_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  select * into l from public.rental_listings where id = b.listing_id for update;
  if p_action = 'pay' then
    if b.renter_id <> auth.uid() then raise exception 'Not your booking'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking can no longer be paid'; end if;
    if p_ref is null or p_ref !~ '^[A-Za-z0-9]{6,30}$' then raise exception 'Enter the 12-digit UPI reference (UTR) from your payment app'; end if;
    update public.rental_bookings set status = 'paid', payment_ref = p_ref where id = p_booking returning * into b;
  elsif p_action = 'cancel' then
    if b.renter_id <> auth.uid() then raise exception 'Not your booking'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'Only bookings not yet confirmed can be cancelled'; end if;
    update public.rental_bookings set status = 'cancelled' where id = p_booking returning * into b;
  elsif p_action = 'confirm' then
    if b.owner_id <> auth.uid() then raise exception 'Only the owner can confirm'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking is already %', b.status; end if;
    if l.available < b.units then raise exception 'Not enough space left: % available', l.available; end if;
    update public.rental_listings set available = available - b.units where id = l.id;
    update public.rental_bookings set status = 'confirmed', owner_note = left(p_note, 300) where id = p_booking returning * into b;
  elsif p_action = 'reject' then
    if b.owner_id <> auth.uid() then raise exception 'Only the owner can reject'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking is already %', b.status; end if;
    update public.rental_bookings set status = 'rejected', owner_note = left(p_note, 300) where id = p_booking returning * into b;
  elsif p_action = 'complete' then
    if b.owner_id <> auth.uid() then raise exception 'Only the owner can close a booking'; end if;
    if b.status <> 'confirmed' then raise exception 'Only confirmed bookings can be completed'; end if;
    update public.rental_listings set available = least(capacity, available + b.units) where id = l.id;
    update public.rental_bookings set status = 'completed' where id = p_booking returning * into b;
  else
    raise exception 'Unknown action';
  end if;
  return b;
end $$;

-- ───────────────────────── marketplace ─────────────────────────
create table if not exists public.market_listings (
  id          uuid primary key default gen_random_uuid(),
  seller_id   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  seller_name text not null check (char_length(seller_name) between 1 and 80),
  phone       text not null check (char_length(phone) between 6 and 20),
  district    text not null check (char_length(district) between 2 and 80),
  category    text not null check (category in ('produce', 'supplies')),
  product     text not null check (char_length(product) between 2 and 80),
  variety     text check (char_length(variety) <= 60),
  grade       text check (char_length(grade) <= 30),
  unit        text not null check (unit in ('kg', 'box', 'quintal', 'bag', 'litre', 'piece')),
  price       numeric(12, 2) not null check (price > 0),
  quantity    numeric(12, 2) not null check (quantity >= 0),
  details     text check (char_length(details) <= 1000),
  photo       text check (photo is null or (photo like 'data:image/%' and char_length(photo) <= 600000)),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.market_listings add column if not exists subcategory text check (char_length(subcategory) <= 40);
create index if not exists market_listings_product on public.market_listings (category, lower(product)) where active;

-- Which sellers KashRoot has verified (dealer or admin), for the badge on listings.
create or replace function public.kr_verified_sellers(p_ids uuid[]) returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct user_id from public.staff_roles where user_id = any(p_ids) and role in ('DEALER', 'ADMIN')
$$;
alter table public.market_listings enable row level security;
drop trigger if exists market_listings_touch on public.market_listings;
create trigger market_listings_touch before update on public.market_listings for each row execute function public.kr_touch();
drop policy if exists "Anyone browses market listings" on public.market_listings;
create policy "Anyone browses market listings" on public.market_listings for select using (active or seller_id = auth.uid());
drop policy if exists "Sellers add listings" on public.market_listings;
create policy "Sellers add listings" on public.market_listings for insert to authenticated with check (seller_id = auth.uid());
drop policy if exists "Sellers edit listings" on public.market_listings;
create policy "Sellers edit listings" on public.market_listings for update to authenticated using (seller_id = auth.uid()) with check (seller_id = auth.uid());
drop policy if exists "Sellers remove listings" on public.market_listings;
create policy "Sellers remove listings" on public.market_listings for delete to authenticated using (seller_id = auth.uid());

create table if not exists public.market_orders (
  id               uuid primary key default gen_random_uuid(),
  listing_id       uuid references public.market_listings (id) on delete set null,
  seller_id        uuid references auth.users (id) on delete cascade,
  buyer_id         uuid not null default auth.uid() references auth.users (id) on delete cascade,
  buyer_name       text not null check (char_length(buyer_name) between 1 and 80),
  buyer_phone      text not null check (char_length(buyer_phone) between 6 and 20),
  delivery_address text not null check (char_length(delivery_address) between 5 and 300),
  product          text,
  unit             text,
  quantity         numeric(12, 2) not null check (quantity > 0),
  unit_price       numeric(12, 2),
  amount           numeric(12, 2) not null default 0,
  payment_ref      text check (payment_ref is null or payment_ref ~ '^[A-Za-z0-9]{6,30}$'),
  status           text not null default 'placed' check (status in ('placed', 'accepted', 'shipped', 'delivered', 'paid', 'completed', 'cancelled', 'rejected', 'disputed')),
  seller_note      text check (char_length(seller_note) <= 300),
  buyer_note       text check (char_length(buyer_note) <= 300),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index if not exists market_orders_buyer on public.market_orders (buyer_id, created_at desc);
create index if not exists market_orders_seller on public.market_orders (seller_id, created_at desc);
alter table public.market_orders enable row level security;
drop trigger if exists market_orders_touch on public.market_orders;
create trigger market_orders_touch before update on public.market_orders for each row execute function public.kr_touch();

create or replace function public.kr_before_order() returns trigger
language plpgsql security definer set search_path = public as $$
declare l public.market_listings;
begin
  select * into l from public.market_listings where id = new.listing_id;
  if not found or not l.active then raise exception 'This product is no longer listed'; end if;
  if l.seller_id = new.buyer_id then raise exception 'You cannot order your own product'; end if;
  if new.quantity > l.quantity then raise exception 'Only % % available', l.quantity, l.unit; end if;
  new.seller_id := l.seller_id;
  new.product := l.product || coalesce(' · ' || l.variety, '');
  new.unit := l.unit;
  new.unit_price := l.price;
  new.amount := round(l.price * new.quantity, 2);
  new.status := 'placed';
  new.payment_ref := null;
  new.seller_note := null;
  return new;
end $$;
drop trigger if exists market_orders_before on public.market_orders;
create trigger market_orders_before before insert on public.market_orders for each row execute function public.kr_before_order();

drop policy if exists "Buyers and sellers see orders" on public.market_orders;
create policy "Buyers and sellers see orders" on public.market_orders for select to authenticated
  using (buyer_id = auth.uid() or seller_id = auth.uid());
-- A buyer's "Report a problem" reaches KashRoot: admins see disputed orders.
drop policy if exists "Admins see reported orders" on public.market_orders;
create policy "Admins see reported orders" on public.market_orders for select to authenticated
  using (status = 'disputed' and public.kr_has_role('ADMIN'));
drop policy if exists "Buyers place orders" on public.market_orders;
create policy "Buyers place orders" on public.market_orders for insert to authenticated with check (buyer_id = auth.uid());

-- Pay after delivery: seller accept → ship; buyer confirms delivery → pays the seller
-- directly by UPI and enters the reference → seller confirms the money arrived.
create or replace function public.kr_order_action(p_order uuid, p_action text, p_ref text default null, p_note text default null)
returns public.market_orders language plpgsql security definer set search_path = public as $$
declare o public.market_orders; l public.market_listings;
begin
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if p_action in ('accept', 'reject', 'ship', 'confirm_payment') then
    if o.seller_id <> auth.uid() then raise exception 'Only the seller can do this'; end if;
  elsif p_action in ('cancel', 'delivered', 'pay', 'dispute') then
    if o.buyer_id <> auth.uid() then raise exception 'Only the buyer can do this'; end if;
  else
    raise exception 'Unknown action';
  end if;

  if p_action = 'accept' then
    if o.status <> 'placed' then raise exception 'Order is already %', o.status; end if;
    select * into l from public.market_listings where id = o.listing_id for update;
    if found then
      if l.quantity < o.quantity then raise exception 'Only % % left in stock', l.quantity, l.unit; end if;
      update public.market_listings set quantity = quantity - o.quantity where id = l.id;
    end if;
    update public.market_orders set status = 'accepted', seller_note = left(p_note, 300) where id = p_order returning * into o;
  elsif p_action = 'reject' then
    if o.status <> 'placed' then raise exception 'Order is already %', o.status; end if;
    update public.market_orders set status = 'rejected', seller_note = left(p_note, 300) where id = p_order returning * into o;
  elsif p_action = 'ship' then
    if o.status <> 'accepted' then raise exception 'Accept the order first'; end if;
    update public.market_orders set status = 'shipped', seller_note = coalesce(left(p_note, 300), seller_note) where id = p_order returning * into o;
  elsif p_action = 'cancel' then
    if o.status <> 'placed' then raise exception 'The seller has already accepted this order'; end if;
    update public.market_orders set status = 'cancelled' where id = p_order returning * into o;
  elsif p_action = 'delivered' then
    if o.status not in ('accepted', 'shipped') then raise exception 'Order is %', o.status; end if;
    update public.market_orders set status = 'delivered' where id = p_order returning * into o;
  elsif p_action = 'pay' then
    if o.status not in ('delivered', 'paid') then raise exception 'Confirm the delivery first'; end if;
    if p_ref is null or p_ref !~ '^[A-Za-z0-9]{6,30}$' then raise exception 'Enter the 12-digit UPI reference (UTR) from your payment app'; end if;
    update public.market_orders set status = 'paid', payment_ref = p_ref where id = p_order returning * into o;
  elsif p_action = 'dispute' then
    if o.status in ('completed', 'cancelled', 'rejected') then raise exception 'Order is %', o.status; end if;
    update public.market_orders set status = 'disputed', buyer_note = left(p_note, 300) where id = p_order returning * into o;
  elsif p_action = 'confirm_payment' then
    if o.status <> 'paid' then raise exception 'The buyer has not marked this order paid yet'; end if;
    update public.market_orders set status = 'completed' where id = p_order returning * into o;
  end if;
  return o;
end $$;

-- Who to pay: the owner's / seller's payout details, only for a renter or buyer
-- with a live booking or order with them.
create or replace function public.kr_payment_details(p_kind text, p_id uuid)
returns table (account_name text, upi_id text, account_number text, ifsc text, bank_name text)
language plpgsql stable security definer set search_path = public as $$
declare payee uuid;
begin
  if p_kind = 'booking' then
    select owner_id into payee from public.rental_bookings where id = p_id and renter_id = auth.uid() and status in ('requested', 'paid', 'confirmed');
  elsif p_kind = 'order' then
    select seller_id into payee from public.market_orders where id = p_id and buyer_id = auth.uid() and status in ('accepted', 'shipped', 'delivered', 'paid');
  end if;
  if payee is null then return; end if;
  return query select a.account_name, a.upi_id, a.account_number, a.ifsc, a.bank_name from public.payout_accounts a where a.user_id = payee;
end $$;

-- ───────────────────────── consignments ─────────────────────────
create table if not exists public.consignments (
  code         text primary key default ('KR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))),
  owner_id     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  vehicle_no   text check (char_length(vehicle_no) <= 20),
  driver_name  text check (char_length(driver_name) <= 80),
  driver_phone text check (char_length(driver_phone) <= 20),
  origin       text not null check (char_length(origin) between 2 and 120),
  destination  text not null check (char_length(destination) between 2 and 120),
  cargo        text check (char_length(cargo) <= 120),
  status       text not null default 'booked' check (status in ('booked', 'in_transit', 'delivered', 'cancelled')),
  driver_token text not null default replace(gen_random_uuid()::text, '-', ''),
  last_lat     double precision,
  last_lng     double precision,
  last_accuracy real,
  last_seen    timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
alter table public.consignments enable row level security;
drop trigger if exists consignments_touch on public.consignments;
create trigger consignments_touch before update on public.consignments for each row execute function public.kr_touch();
drop policy if exists "Owners manage consignments" on public.consignments;
create policy "Owners manage consignments" on public.consignments for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create table if not exists public.consignment_points (
  id    bigint generated always as identity primary key,
  code  text not null references public.consignments (code) on delete cascade,
  lat   double precision not null,
  lng   double precision not null,
  at    timestamptz not null default now()
);
create index if not exists consignment_points_code on public.consignment_points (code, id desc);
alter table public.consignment_points enable row level security;
-- No direct access: read through kr_track, written by kr_driver_ping.

-- Anyone with the code sees where the load is (never the driver link).
create or replace function public.kr_track(p_code text) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when c.code is null then null else jsonb_build_object(
    'code', c.code, 'vehicle_no', c.vehicle_no, 'driver_name', c.driver_name, 'driver_phone', c.driver_phone,
    'origin', c.origin, 'destination', c.destination, 'cargo', c.cargo, 'status', c.status,
    'last_lat', c.last_lat, 'last_lng', c.last_lng, 'last_accuracy', c.last_accuracy, 'last_seen', c.last_seen,
    'created_at', c.created_at,
    'trail', coalesce((select jsonb_agg(jsonb_build_object('lat', p.lat, 'lng', p.lng, 'at', p.at) order by p.id)
                       from (select * from public.consignment_points where code = c.code order by id desc limit 60) p), '[]'::jsonb)
  ) end
  from (select 1) one left join public.consignments c on c.code = upper(trim(p_code))
$$;

create or replace function public.kr_driver_view(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('code', code, 'origin', origin, 'destination', destination, 'cargo', cargo,
                            'vehicle_no', vehicle_no, 'status', status, 'last_seen', last_seen)
  from public.consignments where driver_token = p_token
$$;

create or replace function public.kr_driver_ping(p_token text, p_lat double precision, p_lng double precision, p_accuracy real default null)
returns text language plpgsql security definer set search_path = public as $$
declare c public.consignments;
begin
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then raise exception 'Bad location'; end if;
  select * into c from public.consignments where driver_token = p_token for update;
  if not found then raise exception 'This driver link is not valid'; end if;
  if c.status in ('delivered', 'cancelled') then return c.status; end if;
  -- At most one stored point every 20 seconds.
  if c.last_seen is not null and c.last_seen > now() - interval '20 seconds' then return c.status; end if;
  update public.consignments set last_lat = p_lat, last_lng = p_lng, last_accuracy = p_accuracy, last_seen = now(),
    status = case when status = 'booked' then 'in_transit' else status end
  where code = c.code;
  insert into public.consignment_points (code, lat, lng) values (c.code, p_lat, p_lng);
  delete from public.consignment_points where code = c.code and id not in (select id from public.consignment_points where code = c.code order by id desc limit 500);
  return 'in_transit';
end $$;

create or replace function public.kr_driver_delivered(p_token text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.consignments set status = 'delivered' where driver_token = p_token and status in ('booked', 'in_transit');
  if not found then raise exception 'This driver link is not valid'; end if;
end $$;

-- ───────────────────────── orchard ─────────────────────────
create table if not exists public.orchard_blocks (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 60),
  variety    text check (char_length(variety) <= 60),
  place      text check (char_length(place) <= 120),
  lat        double precision check (lat between -90 and 90),
  lng        double precision check (lng between -180 and 180),
  wet_bias   smallint not null default 0 check (wet_bias between -6 and 12),
  created_at timestamptz not null default now()
);
alter table public.orchard_blocks enable row level security;
drop policy if exists "Own orchard blocks" on public.orchard_blocks;
create policy "Own orchard blocks" on public.orchard_blocks for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

create table if not exists public.spray_logs (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null default auth.uid() references auth.users (id) on delete cascade,
  block_id   uuid references public.orchard_blocks (id) on delete cascade,
  block_name text not null check (char_length(block_name) between 1 and 60),
  product    text not null check (char_length(product) between 1 and 80),
  phi_days   integer not null check (phi_days between 0 and 180),
  sprayed_on date not null,
  note       text check (char_length(note) <= 300),
  created_at timestamptz not null default now()
);
alter table public.spray_logs enable row level security;
drop policy if exists "Own spray logs" on public.spray_logs;
create policy "Own spray logs" on public.spray_logs for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());

-- ───────────────────────── fertiliser / pesticide registry ─────────────────────────
-- (fertilizer_batches comes from 20261010000000_fertilizer_batches.sql)
alter table public.fertilizer_batches add column if not exists product_type text not null default 'fertilizer';
alter table public.fertilizer_batches add column if not exists registration_no text;
alter table public.fertilizer_batches add column if not exists dealer_name text;
alter table public.fertilizer_batches add column if not exists dealer_licence text;
alter table public.fertilizer_batches add column if not exists dealer_district text;
do $$ begin
  alter table public.fertilizer_batches add constraint fertilizer_batches_type check (product_type in ('fertilizer', 'pesticide', 'seed', 'other'));
exception when duplicate_object then null; end $$;

-- Any signed-in dealer can register; farmers see whether KashRoot has verified that dealer.
drop policy if exists "Approved dealers register batches" on public.fertilizer_batches;
drop policy if exists "Signed-in dealers register batches" on public.fertilizer_batches;
create policy "Signed-in dealers register batches" on public.fertilizer_batches for insert to authenticated
  with check (registered_by = auth.uid());
drop policy if exists "Dealers remove their own batches" on public.fertilizer_batches;
create policy "Dealers remove their own batches" on public.fertilizer_batches for delete to authenticated
  using (registered_by = auth.uid());

create table if not exists public.batch_reports (
  id          bigint generated always as identity primary key,
  batch_code  text not null check (char_length(batch_code) between 1 and 40),
  reporter_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  note        text not null check (char_length(note) between 3 and 500),
  created_at  timestamptz not null default now()
);
alter table public.batch_reports enable row level security;
drop policy if exists "Report a suspicious batch" on public.batch_reports;
create policy "Report a suspicious batch" on public.batch_reports for insert to authenticated with check (reporter_id = auth.uid());
drop policy if exists "Own reports, admins see all" on public.batch_reports;
create policy "Own reports, admins see all" on public.batch_reports for select to authenticated
  using (reporter_id = auth.uid() or public.kr_has_role('ADMIN'));

-- Batch lookup for farmers: the batch plus whether KashRoot has verified the dealer.
create or replace function public.kr_check_batch(p_code text) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(b) - 'registered_by' || jsonb_build_object(
    'dealer_verified',
      exists (select 1 from public.staff_roles s where s.user_id = b.registered_by and s.role in ('DEALER', 'ADMIN'))
      or exists (select 1 from auth.users u where u.id = b.registered_by and u.raw_app_meta_data ->> 'role' in ('DEALER', 'MANUFACTURER', 'ADMIN')),
    'reports', (select count(*) from public.batch_reports r where r.batch_code = b.batch_code)
  )
  from public.fertilizer_batches b where b.batch_code = upper(trim(p_code))
$$;

-- ───────────────────────── admin numbers ─────────────────────────
-- Counts across the platform for the Admin portal (admins only).
create or replace function public.kr_admin_stats() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only KashRoot admins can see this'; end if;
  return jsonb_build_object(
    'accounts', (select count(*) from auth.users),
    'accounts_7d', (select count(*) from auth.users where created_at > now() - interval '7 days'),
    'portals', coalesce((
      select jsonb_object_agg(r, n) from (
        select r, count(*) as n
        from auth.users u,
          jsonb_array_elements_text(case when jsonb_typeof(u.raw_user_meta_data -> 'roles') = 'array'
            then u.raw_user_meta_data -> 'roles'
            else jsonb_build_array(coalesce(u.raw_user_meta_data ->> 'role', 'FARMER')) end) as r
        group by r) x), '{}'::jsonb),
    'products_on_sale', (select count(*) from public.market_listings where active and quantity > 0),
    'orders', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) as n from public.market_orders group by status) x), '{}'::jsonb),
    'orders_paid_value', (select coalesce(sum(amount), 0) from public.market_orders where status = 'completed'),
    'cold_stores', (select count(*) from public.rental_listings where kind = 'cold_store' and active),
    'machinery', (select count(*) from public.rental_listings where kind = 'machinery' and active),
    'bookings', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) as n from public.rental_bookings group by status) x), '{}'::jsonb),
    'advisory_total', (select count(*) from public.advisory_requests),
    'advisory_waiting', (select count(*) from public.advisory_requests where status in ('open', 'accepted')),
    'consignments', (select count(*) from public.consignments),
    'consignments_live', (select count(*) from public.consignments where status = 'in_transit'),
    'batches', (select count(*) from public.fertilizer_batches),
    'batch_reports', (select count(*) from public.batch_reports),
    'orchard_blocks', (select count(*) from public.orchard_blocks),
    'spray_logs', (select count(*) from public.spray_logs)
  );
end $$;
revoke execute on function public.kr_admin_stats() from public, anon;
grant execute on function public.kr_admin_stats() to authenticated;

-- ───────────────────────── grants ─────────────────────────
grant select on public.rental_listings, public.market_listings, public.fertilizer_batches to anon;
grant select, insert, update, delete on
  public.staff_roles, public.role_requests, public.advisory_requests, public.advisory_messages, public.call_signals,
  public.payout_accounts, public.rental_listings, public.rental_bookings, public.market_listings, public.market_orders,
  public.consignments, public.orchard_blocks, public.spray_logs, public.fertilizer_batches, public.batch_reports
  to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function public.kr_track(text), public.kr_driver_view(text), public.kr_driver_ping(text, double precision, double precision, real),
  public.kr_driver_delivered(text), public.kr_check_batch(text), public.kr_verified_sellers(uuid[]) to anon, authenticated;

-- ════════ 20261012000000_mandi_rates.sql ════════
-- KashRoot: daily mandi rates posted by approved reporters (traders,
-- commission agents, staff at the mandi). Government price services now
-- block automatic access (Agmarknet asks for a CAPTCHA, data.gov.in refuses
-- connections), so rates come straight from people at the mandi.
--
-- Run after 20261011000000_kashroot_core.sql. Safe to run again.
-- A person applies as a mandi reporter on the Mandi page; an admin approves
-- them in Admin → Approvals (role REPORTER).

-- ── the REPORTER role ──
alter table public.staff_roles drop constraint if exists staff_roles_role_check;
-- KASHMIRI: editors of the old Kashmiri Lab (since removed); still allowed so databases that set it up can run this again.
alter table public.staff_roles add constraint staff_roles_role_check check (role in ('ADMIN', 'EXPERT', 'DEALER', 'REPORTER', 'KASHMIRI'));
alter table public.role_requests drop constraint if exists role_requests_role_check;
alter table public.role_requests add constraint role_requests_role_check check (role in ('EXPERT', 'DEALER', 'REPORTER'));

create or replace function public.kr_request_role(p_role text, p_name text, p_phone text, p_email text, p_details text)
returns void language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if p_role not in ('EXPERT', 'DEALER', 'REPORTER') then raise exception 'Unknown role'; end if;
  insert into public.role_requests (user_id, role, full_name, phone, email, details)
  values (auth.uid(), p_role, p_name, p_phone, p_email, p_details)
  on conflict (user_id, role) do update
    set full_name = excluded.full_name, phone = excluded.phone, email = excluded.email,
        details = excluded.details, status = 'pending', decided_by = null, decided_at = null, created_at = now()
    where public.role_requests.status <> 'approved';
end $$;

create or replace function public.kr_grant_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  if p_role not in ('ADMIN', 'EXPERT', 'DEALER', 'REPORTER') then raise exception 'Unknown role'; end if;
  insert into public.staff_roles (user_id, role, granted_by) values (p_user, p_role, auth.uid())
  on conflict do nothing;
  update public.role_requests set status = 'approved', decided_by = auth.uid(), decided_at = now()
  where user_id = p_user and role = p_role;
end $$;

-- ── the rates ──
create table if not exists public.mandi_rates (
  id            uuid primary key default gen_random_uuid(),
  posted_by     uuid not null default auth.uid() references auth.users (id) on delete cascade,
  reporter_name text not null check (char_length(reporter_name) between 1 and 80),
  phone         text check (char_length(phone) <= 20),
  state         text not null default 'Jammu and Kashmir' check (char_length(state) between 2 and 60),
  district      text check (char_length(district) <= 60),
  mandi         text not null check (char_length(mandi) between 2 and 80),
  commodity     text not null check (char_length(commodity) between 2 and 60),
  variety       text check (char_length(variety) <= 60),
  grade         text check (char_length(grade) <= 30),
  unit          text not null check (unit in ('box', 'kg', 'quintal')),
  box_kg        numeric check (box_kg is null or (box_kg > 0 and box_kg <= 100)),
  min_price     numeric not null check (min_price > 0 and min_price < 10000000),
  modal_price   numeric not null check (modal_price > 0 and modal_price < 10000000),
  max_price     numeric not null check (max_price > 0 and max_price < 10000000),
  rate_date     date not null default ((now() at time zone 'Asia/Kolkata')::date),
  note          text check (char_length(note) <= 200),
  created_at    timestamptz not null default now(),
  check (min_price <= modal_price and modal_price <= max_price)
);
create index if not exists mandi_rates_recent on public.mandi_rates (rate_date desc, mandi, commodity);
alter table public.mandi_rates enable row level security;

drop policy if exists "Anyone can read mandi rates" on public.mandi_rates;
create policy "Anyone can read mandi rates" on public.mandi_rates for select using (true);

-- Only approved reporters (or admins) post, for today or yesterday, as themselves.
drop policy if exists "Reporters post rates" on public.mandi_rates;
create policy "Reporters post rates" on public.mandi_rates for insert to authenticated
  with check (
    posted_by = auth.uid()
    and (public.kr_has_role('REPORTER') or public.kr_has_role('ADMIN'))
    and rate_date between ((now() at time zone 'Asia/Kolkata')::date - 1) and ((now() at time zone 'Asia/Kolkata')::date)
  );
drop policy if exists "Reporters fix their own rates" on public.mandi_rates;
create policy "Reporters fix their own rates" on public.mandi_rates for update to authenticated
  using (posted_by = auth.uid() or public.kr_has_role('ADMIN'))
  with check (
    public.kr_has_role('ADMIN')
    or (posted_by = auth.uid()
        and rate_date between ((now() at time zone 'Asia/Kolkata')::date - 1) and ((now() at time zone 'Asia/Kolkata')::date))
  );
drop policy if exists "Reporters remove their own rates" on public.mandi_rates;
create policy "Reporters remove their own rates" on public.mandi_rates for delete to authenticated
  using (posted_by = auth.uid() or public.kr_has_role('ADMIN'));

grant select on public.mandi_rates to anon;
grant select, insert, update, delete on public.mandi_rates to authenticated;

-- ════════ 20261013000000_contributors.sql ════════
-- KashRoot: checking the people who add information (mandi reporters,
-- agronomists), checking each mandi rate for accuracy, and recording every
-- accepted contribution so contributors can be paid for their work.
--
-- Run after 20261012000000_mandi_rates.sql. Safe to run again.
--
--   1. Proof with an application: the mandi / workplace, a licence or
--      registration number and a photo of a licence or ID card. Only the
--      applicant and admins can see it. The admin also phones the applicant.
--   2. Each mandi rate is checked: other people mark it Correct or Wrong;
--      two reporters posting the same rate confirm each other; an admin
--      decides disputed rates. Rates marked wrong are not shown to farmers.
--   3. contributions: one row per rate posted or farmer request answered,
--      pending → accepted / rejected. pay_rates holds ₹ per accepted
--      contribution (0 = not decided yet); admins mark people paid.

-- ───────────────────────── 1. proof with an application ─────────────────────────
alter table public.role_requests add column if not exists place text check (char_length(place) <= 120);
alter table public.role_requests add column if not exists licence text check (char_length(licence) <= 80);
alter table public.role_requests add column if not exists id_photo text check (id_photo is null or (id_photo like 'data:image/%' and char_length(id_photo) <= 600000));

-- Called right after kr_request_role, for the caller's own pending application.
create or replace function public.kr_role_proof(p_role text, p_place text, p_licence text, p_photo text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  if p_photo is not null and (p_photo not like 'data:image/%' or char_length(p_photo) > 600000) then
    raise exception 'The photo is too large. Take it again a little further away.';
  end if;
  update public.role_requests
     set place = left(nullif(trim(p_place), ''), 120), licence = left(nullif(trim(p_licence), ''), 80), id_photo = p_photo
   where user_id = auth.uid() and role = p_role and status = 'pending';
  if not found then raise exception 'Apply first'; end if;
end $$;

-- ───────────────────────── 2. checking each mandi rate ─────────────────────────
alter table public.mandi_rates add column if not exists status text not null default 'pending';
alter table public.mandi_rates drop constraint if exists mandi_rates_status_check;
alter table public.mandi_rates add constraint mandi_rates_status_check check (status in ('pending', 'verified', 'disputed', 'wrong'));
alter table public.mandi_rates add column if not exists final boolean not null default false; -- decided by an admin
alter table public.mandi_rates add column if not exists confirms int not null default 0;
alter table public.mandi_rates add column if not exists reports int not null default 0;
alter table public.mandi_rates add column if not exists checked_by uuid references auth.users (id) on delete set null;
alter table public.mandi_rates add column if not exists checked_at timestamptz;

create table if not exists public.mandi_rate_checks (
  rate_id    uuid not null references public.mandi_rates (id) on delete cascade,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  verdict    text not null check (verdict in ('correct', 'wrong')),
  note       text check (char_length(note) <= 200),
  created_at timestamptz not null default now(),
  primary key (rate_id, user_id)
);
alter table public.mandi_rate_checks enable row level security;
drop policy if exists "Own checks, checks on own rates, admins all" on public.mandi_rate_checks;
create policy "Own checks, checks on own rates, admins all" on public.mandi_rate_checks for select to authenticated
  using (
    user_id = auth.uid() or public.kr_has_role('ADMIN')
    or exists (select 1 from public.mandi_rates r where r.id = rate_id and r.posted_by = auth.uid())
  );
grant select on public.mandi_rate_checks to authenticated;

-- The same rate from two different reporters (same mandi, crop, variety,
-- grade, unit and day). Within 15 % they confirm each other; more than 30 %
-- apart, both need an admin.
create or replace function public.kr_rate_same(a public.mandi_rates, b public.mandi_rates) returns boolean
language sql immutable as $$
  select a.id <> b.id and a.posted_by <> b.posted_by and a.rate_date = b.rate_date and a.unit = b.unit
     and lower(trim(a.mandi)) = lower(trim(b.mandi)) and lower(trim(a.commodity)) = lower(trim(b.commodity))
     and lower(coalesce(trim(a.variety), '')) = lower(coalesce(trim(b.variety), ''))
     and lower(coalesce(trim(a.grade), '')) = lower(coalesce(trim(b.grade), ''))
     and coalesce(a.box_kg, 0) = coalesce(b.box_kg, 0)
$$;

-- Works out a rate's status from the checks, unless an admin decided it.
create or replace function public.kr_rate_recount(p_rate uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  r public.mandi_rates;
  c int; w int; strong int; agree boolean; clash boolean;
begin
  select * into r from public.mandi_rates where id = p_rate;
  if not found or r.final then return; end if;
  select count(*) filter (where k.verdict = 'correct'),
         count(*) filter (where k.verdict = 'wrong'),
         count(*) filter (where k.verdict = 'correct' and exists (select 1 from public.staff_roles s where s.user_id = k.user_id and s.role in ('REPORTER', 'ADMIN')))
    into c, w, strong
    from public.mandi_rate_checks k where k.rate_id = p_rate;
  select coalesce(bool_or(abs(o.modal_price - r.modal_price) <= 0.15 * greatest(o.modal_price, r.modal_price)), false),
         coalesce(bool_or(abs(o.modal_price - r.modal_price) > 0.30 * greatest(o.modal_price, r.modal_price)), false)
    into agree, clash
    from public.mandi_rates o where public.kr_rate_same(o, r) and o.status <> 'wrong';
  perform set_config('kr.trusted', 'on', true);
  update public.mandi_rates set
    confirms = c,
    reports = w,
    status = case when w > 0 or clash then 'disputed' when strong >= 1 or c >= 2 or agree then 'verified' else 'pending' end
  where id = p_rate;
  perform set_config('kr.trusted', 'off', true);
end $$;
revoke execute on function public.kr_rate_recount(uuid) from public, anon, authenticated;

-- A new rate always starts unchecked; an edit by its reporter cannot set the
-- check fields, and changing the price starts the checking again.
create or replace function public.kr_rate_before() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if current_setting('kr.trusted', true) = 'on' then return new; end if;
  if tg_op = 'INSERT' then
    new.status := 'pending'; new.final := false; new.confirms := 0; new.reports := 0; new.checked_by := null; new.checked_at := null;
    return new;
  end if;
  new.status := old.status; new.final := old.final; new.confirms := old.confirms; new.reports := old.reports;
  new.checked_by := old.checked_by; new.checked_at := old.checked_at; new.posted_by := old.posted_by;
  if (new.mandi, new.commodity, new.variety, new.grade, new.unit, new.box_kg, new.min_price, new.modal_price, new.max_price)
     is distinct from (old.mandi, old.commodity, old.variety, old.grade, old.unit, old.box_kg, old.min_price, old.modal_price, old.max_price) then
    new.status := 'pending'; new.final := false; new.confirms := 0; new.reports := 0; new.checked_by := null; new.checked_at := null;
    delete from public.mandi_rate_checks where rate_id = old.id;
  end if;
  return new;
end $$;
drop trigger if exists mandi_rates_before on public.mandi_rates;
create trigger mandi_rates_before before insert or update on public.mandi_rates for each row execute function public.kr_rate_before();

-- Keeps the reporter's contribution in step with the rate, and re-checks
-- rates for the same mandi and crop.
create or replace function public.kr_rate_after() returns trigger
language plpgsql security definer set search_path = public as $$
declare o record;
begin
  if tg_op = 'DELETE' then
    delete from public.contributions where kind = 'mandi_rate' and ref_id = old.id::text and paid_at is null;
    for o in select m.id from public.mandi_rates m where public.kr_rate_same(m, old) loop
      perform public.kr_rate_recount(o.id);
    end loop;
    return old;
  end if;
  insert into public.contributions (user_id, kind, ref_id, title, status, decided_at)
  values (
    new.posted_by, 'mandi_rate', new.id::text,
    left(format('%s%s · %s · ₹%s per %s · %s', new.commodity, coalesce(' ' || new.variety, ''), new.mandi, new.modal_price, new.unit, to_char(new.rate_date, 'DD Mon')), 160),
    case new.status when 'verified' then 'accepted' when 'wrong' then 'rejected' else 'pending' end,
    case when new.status in ('verified', 'wrong') then now() end
  )
  on conflict (kind, ref_id, user_id) do update
    set status = excluded.status, title = excluded.title, decided_at = excluded.decided_at, final = new.final
    where public.contributions.paid_at is null;
  if current_setting('kr.trusted', true) is distinct from 'on' then
    perform public.kr_rate_recount(new.id);
    for o in select m.id from public.mandi_rates m where public.kr_rate_same(m, new) loop
      perform public.kr_rate_recount(o.id);
    end loop;
  end if;
  return new;
end $$;

-- Anyone signed in (another trader, a farmer back from the mandi) says
-- whether a rate is right. Not on your own rate.
create or replace function public.kr_check_rate(p_rate uuid, p_correct boolean, p_note text default null) returns text
language plpgsql security definer set search_path = public as $$
declare r public.mandi_rates;
begin
  if auth.uid() is null then raise exception 'Sign in first'; end if;
  select * into r from public.mandi_rates where id = p_rate;
  if not found then raise exception 'Rate not found'; end if;
  if r.posted_by = auth.uid() then raise exception 'You cannot check your own rate'; end if;
  insert into public.mandi_rate_checks (rate_id, user_id, verdict, note)
  values (p_rate, auth.uid(), case when p_correct then 'correct' else 'wrong' end, left(nullif(trim(p_note), ''), 200))
  on conflict (rate_id, user_id) do update set verdict = excluded.verdict, note = excluded.note, created_at = now();
  perform public.kr_rate_recount(p_rate);
  return (select status from public.mandi_rates where id = p_rate);
end $$;

-- An admin's final word on a rate.
create or replace function public.kr_decide_rate(p_rate uuid, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  perform set_config('kr.trusted', 'on', true);
  update public.mandi_rates
     set status = case when p_ok then 'verified' else 'wrong' end, final = true, checked_by = auth.uid(), checked_at = now()
   where id = p_rate;
  get diagnostics n = row_count;
  perform set_config('kr.trusted', 'off', true);
  if n = 0 then raise exception 'Rate not found'; end if;
end $$;

-- ───────────────────────── 3. contributions and pay ─────────────────────────
create table if not exists public.contributions (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  kind        text not null check (kind in ('mandi_rate', 'answer', 'soil_test', 'video_call')),
  ref_id      text not null,
  title       text check (char_length(title) <= 160),
  status      text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  final       boolean not null default false, -- decided by an admin
  decided_at  timestamptz,
  paid_at     timestamptz,
  paid_amount numeric check (paid_amount >= 0),
  paid_ref    text check (char_length(paid_ref) <= 80),
  created_at  timestamptz not null default now(),
  unique (kind, ref_id, user_id)
);
create index if not exists contributions_user on public.contributions (user_id, created_at desc);
create index if not exists contributions_status on public.contributions (status, created_at desc);
alter table public.contributions enable row level security;
drop policy if exists "Own contributions, admins all" on public.contributions;
create policy "Own contributions, admins all" on public.contributions for select to authenticated
  using (user_id = auth.uid() or public.kr_has_role('ADMIN'));
grant select on public.contributions to authenticated;

-- The trigger above writes contributions, so it is created after the table.
drop trigger if exists mandi_rates_after on public.mandi_rates;
create trigger mandi_rates_after after insert or update or delete on public.mandi_rates for each row execute function public.kr_rate_after();

-- Rates posted before this file was run count too.
insert into public.contributions (user_id, kind, ref_id, title)
select r.posted_by, 'mandi_rate', r.id::text, left(format('%s%s · %s · ₹%s per %s · %s', r.commodity, coalesce(' ' || r.variety, ''), r.mandi, r.modal_price, r.unit, to_char(r.rate_date, 'DD Mon')), 160)
from public.mandi_rates r
on conflict (kind, ref_id, user_id) do nothing;

-- Farmers say whether an expert's answer helped.
alter table public.advisory_requests add column if not exists farmer_rating text;
alter table public.advisory_requests drop constraint if exists advisory_requests_farmer_rating_check;
alter table public.advisory_requests add constraint advisory_requests_farmer_rating_check check (farmer_rating in ('helpful', 'not_helpful'));

-- An expert's first reply on a request is one contribution.
create or replace function public.kr_advice_contribution() returns trigger
language plpgsql security definer set search_path = public as $$
declare r public.advisory_requests;
begin
  if new.sender_role <> 'expert' or new.sender_id is null then return new; end if;
  select * into r from public.advisory_requests where id = new.request_id;
  insert into public.contributions (user_id, kind, ref_id, title, status, decided_at)
  values (
    new.sender_id,
    case r.kind when 'question' then 'answer' else r.kind end,
    new.request_id::text,
    left(format('%s%s · %s%s', case r.kind when 'question' then 'Answer' when 'soil_test' then 'Soil test' else 'Video call' end,
                coalesce(' · ' || r.crop, ''), r.farmer_name, coalesce(', ' || r.district, '')), 160),
    case when r.farmer_rating = 'helpful' then 'accepted' else 'pending' end,
    case when r.farmer_rating = 'helpful' then now() end
  )
  on conflict (kind, ref_id, user_id) do nothing;
  return new;
end $$;
drop trigger if exists advisory_messages_contribution on public.advisory_messages;
create trigger advisory_messages_contribution after insert on public.advisory_messages for each row execute function public.kr_advice_contribution();

-- Expert replies sent before this file was run count too.
insert into public.contributions (user_id, kind, ref_id, title)
select distinct on (m.sender_id, m.request_id)
       m.sender_id, case r.kind when 'question' then 'answer' else r.kind end, m.request_id::text,
       left(format('%s%s · %s%s', case r.kind when 'question' then 'Answer' when 'soil_test' then 'Soil test' else 'Video call' end,
                   coalesce(' · ' || r.crop, ''), r.farmer_name, coalesce(', ' || r.district, '')), 160)
from public.advisory_messages m join public.advisory_requests r on r.id = m.request_id
where m.sender_role = 'expert' and m.sender_id is not null
on conflict (kind, ref_id, user_id) do nothing;

create or replace function public.kr_rate_advice(p_request uuid, p_helpful boolean) returns void
language plpgsql security definer set search_path = public as $$
declare r public.advisory_requests;
begin
  select * into r from public.advisory_requests where id = p_request;
  if not found or r.farmer_id is distinct from auth.uid() then raise exception 'Only the farmer who asked can say this'; end if;
  if not exists (select 1 from public.advisory_messages m where m.request_id = p_request and m.sender_role = 'expert') then
    raise exception 'No expert has answered yet';
  end if;
  update public.advisory_requests set farmer_rating = case when p_helpful then 'helpful' else 'not_helpful' end where id = p_request;
  -- "Helped" accepts the experts' work; "did not help" leaves it for an admin.
  update public.contributions
     set status = case when p_helpful then 'accepted' else 'pending' end,
         decided_at = case when p_helpful then now() end
   where ref_id = p_request::text and kind in ('answer', 'soil_test', 'video_call') and not final and paid_at is null;
end $$;

-- An admin accepts or rejects any contribution (rates go through kr_decide_rate).
create or replace function public.kr_decide_work(p_id bigint, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
declare c public.contributions;
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  select * into c from public.contributions where id = p_id;
  if not found then raise exception 'Not found'; end if;
  if c.paid_at is not null then raise exception 'Already paid'; end if;
  if c.kind = 'mandi_rate' then
    perform public.kr_decide_rate(c.ref_id::uuid, p_ok);
  else
    update public.contributions set status = case when p_ok then 'accepted' else 'rejected' end, final = true, decided_at = now() where id = p_id;
  end if;
end $$;

-- ₹ paid for each accepted contribution. 0 means not decided yet.
create table if not exists public.pay_rates (
  kind       text primary key check (kind in ('mandi_rate', 'answer', 'soil_test', 'video_call')),
  amount     numeric not null default 0 check (amount >= 0 and amount <= 100000),
  updated_at timestamptz not null default now()
);
insert into public.pay_rates (kind) values ('mandi_rate'), ('answer'), ('soil_test'), ('video_call') on conflict do nothing;
alter table public.pay_rates enable row level security;
drop trigger if exists pay_rates_touch on public.pay_rates;
create trigger pay_rates_touch before update on public.pay_rates for each row execute function public.kr_touch();
drop policy if exists "Everyone signed in sees pay rates" on public.pay_rates;
create policy "Everyone signed in sees pay rates" on public.pay_rates for select to authenticated using (true);
drop policy if exists "Admins set pay rates" on public.pay_rates;
create policy "Admins set pay rates" on public.pay_rates for update to authenticated
  using (public.kr_has_role('ADMIN')) with check (public.kr_has_role('ADMIN'));
grant select, update on public.pay_rates to authenticated;

-- Admin: everyone who has contributed, what is owed and where to pay.
create or replace function public.kr_contributors()
returns table (
  user_id uuid, name text, email text, phone text, roles text[],
  accepted bigint, pending bigint, rejected bigint, unpaid bigint, due numeric, paid numeric,
  upi_id text, account_number text, ifsc text, last_at timestamptz
)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  return query
  select c.user_id,
         coalesce(nullif(u.raw_user_meta_data ->> 'full_name', ''), split_part(u.email::text, '@', 1)),
         u.email::text,
         coalesce(nullif(u.raw_user_meta_data ->> 'phone', ''),
                  (select rr.phone from public.role_requests rr where rr.user_id = c.user_id and rr.phone is not null order by rr.created_at desc limit 1)),
         (select array_agg(s.role order by s.role) from public.staff_roles s where s.user_id = c.user_id),
         count(*) filter (where c.status = 'accepted'),
         count(*) filter (where c.status = 'pending'),
         count(*) filter (where c.status = 'rejected'),
         count(*) filter (where c.status = 'accepted' and c.paid_at is null),
         coalesce(sum(p.amount) filter (where c.status = 'accepted' and c.paid_at is null), 0),
         coalesce(sum(c.paid_amount), 0),
         pa.upi_id, pa.account_number, pa.ifsc,
         max(c.created_at)
    from public.contributions c
    join auth.users u on u.id = c.user_id
    left join public.pay_rates p on p.kind = c.kind
    left join public.payout_accounts pa on pa.user_id = c.user_id
   group by c.user_id, u.raw_user_meta_data, u.email, pa.upi_id, pa.account_number, pa.ifsc
   order by max(c.created_at) desc;
end $$;

-- Admin: after paying someone (UPI / bank), record it. Returns the total.
create or replace function public.kr_mark_paid(p_user uuid, p_ref text) returns numeric
language plpgsql security definer set search_path = public as $$
declare total numeric;
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  with paid as (
    update public.contributions c
       set paid_at = now(), paid_ref = left(nullif(trim(p_ref), ''), 80),
           paid_amount = coalesce((select p.amount from public.pay_rates p where p.kind = c.kind), 0)
     where c.user_id = p_user and c.status = 'accepted' and c.paid_at is null
    returning c.paid_amount
  )
  select coalesce(sum(paid_amount), 0) into total from paid;
  return total;
end $$;

-- ════════ 20261014000000_trust_and_security.sql ════════
-- KashRoot: admin lock, identity checks (KYC) before money moves, and fake
-- fertiliser reports without an account.
--
-- Run after 20261013000000_contributors.sql. Safe to run again.
--
--   1. Admin lock. Being an admin is not enough to open the Admin portal:
--      each sign-in must also enter the admin's own access code (6–32
--      characters). Five wrong codes block it for 15 minutes. The database
--      itself refuses admin actions until the code is entered, so hiding the
--      portal is not the only protection.
--   2. KYC before money. Selling, ordering, booking cold storage, listing a
--      store and adding UPI / bank details need a verified Aadhaar (and PAN,
--      when PAN checking is switched on). Verification is recorded only by
--      the KashRoot server, which proves itself with a secret (see
--      kr_kyc_secret below) — a user cannot mark themselves verified.
--   3. Anyone can report a suspicious fertiliser batch, signed in or not.
--      The public count shown to farmers counts only signed-in reporters, so
--      anonymous reports cannot be used to smear a genuine batch.

-- ───────────────────────── 1. admin lock ─────────────────────────
create table if not exists public.admin_lock (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  salt         text not null,
  code_hash    text not null,
  failed       int not null default 0,
  locked_until timestamptz,
  updated_at   timestamptz not null default now()
);
create table if not exists public.admin_unlocks (
  session_id text primary key,
  user_id    uuid not null references auth.users (id) on delete cascade,
  expires_at timestamptz not null
);
alter table public.admin_lock enable row level security;
alter table public.admin_unlocks enable row level security;
-- No policies: only the functions below (running as the owner) touch these.
revoke all on public.admin_lock, public.admin_unlocks from anon, authenticated;

-- Slow, salted hash of the code (5,000 rounds of SHA-256).
create or replace function public.kr_hash_code(p_salt text, p_code text) returns text
language plpgsql immutable set search_path = public as $$
declare h bytea := convert_to(p_salt || ':' || p_code, 'UTF8');
begin
  for i in 1..5000 loop
    h := sha256(h || convert_to(p_salt, 'UTF8'));
  end loop;
  return encode(h, 'hex');
end $$;
revoke execute on function public.kr_hash_code(text, text) from public, anon, authenticated;

create or replace function public.kr_is_admin_account() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff_roles where user_id = auth.uid() and role = 'ADMIN')
$$;

create or replace function public.kr_session_id() returns text
language sql stable as $$
  select nullif(auth.jwt() ->> 'session_id', '')
$$;

-- No code set yet → not locked (the Admin portal asks for one straight away).
create or replace function public.kr_admin_unlocked() returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from public.admin_lock where user_id = auth.uid())
      or exists (
        select 1 from public.admin_unlocks u
         where u.user_id = auth.uid() and u.session_id = public.kr_session_id() and u.expires_at > now()
      )
$$;

-- Every admin check in KashRoot goes through here, so the lock covers them all.
create or replace function public.kr_has_role(wanted text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff_roles where user_id = auth.uid() and role = wanted)
     and (wanted <> 'ADMIN' or public.kr_admin_unlocked())
$$;

-- 'not_admin' | 'no_code' | 'blocked' | 'locked' | 'unlocked'
create or replace function public.kr_admin_status() returns text
language plpgsql stable security definer set search_path = public as $$
declare l public.admin_lock;
begin
  if not public.kr_is_admin_account() then return 'not_admin'; end if;
  select * into l from public.admin_lock where user_id = auth.uid();
  if not found then return 'no_code'; end if;
  if l.locked_until is not null and l.locked_until > now() then return 'blocked'; end if;
  if public.kr_admin_unlocked() then return 'unlocked'; end if;
  return 'locked';
end $$;

-- First time: set the code. Later: change it (needs the current code too).
create or replace function public.kr_admin_set_code(p_new text, p_old text default null) returns void
language plpgsql security definer set search_path = public as $$
declare l public.admin_lock; s text;
begin
  if not public.kr_is_admin_account() then raise exception 'Only an admin can do this'; end if;
  if public.kr_session_id() is null then raise exception 'Sign in again'; end if;
  if p_new is null or char_length(p_new) < 6 or char_length(p_new) > 32 or p_new !~ '^[A-Za-z0-9@#$%&*!?._-]+$' then
    raise exception 'The admin code must be 6 to 32 letters, numbers or symbols';
  end if;
  select * into l from public.admin_lock where user_id = auth.uid();
  if found then
    if not public.kr_admin_unlocked() or p_old is null or public.kr_hash_code(l.salt, p_old) <> l.code_hash then
      raise exception 'Enter your current admin code to change it';
    end if;
  end if;
  s := replace(gen_random_uuid()::text, '-', '');
  insert into public.admin_lock (user_id, salt, code_hash, failed, locked_until, updated_at)
  values (auth.uid(), s, public.kr_hash_code(s, p_new), 0, null, now())
  on conflict (user_id) do update set salt = excluded.salt, code_hash = excluded.code_hash, failed = 0, locked_until = null, updated_at = now();
  insert into public.admin_unlocks (session_id, user_id, expires_at) values (public.kr_session_id(), auth.uid(), now() + interval '12 hours')
  on conflict (session_id) do update set user_id = excluded.user_id, expires_at = excluded.expires_at;
end $$;

-- Enter the code for this sign-in (lasts 12 hours). 'unlocked' | 'wrong' | 'blocked' | 'no_code'
create or replace function public.kr_admin_unlock(p_code text) returns text
language plpgsql security definer set search_path = public as $$
declare l public.admin_lock;
begin
  if not public.kr_is_admin_account() then raise exception 'Only an admin can do this'; end if;
  if public.kr_session_id() is null then raise exception 'Sign in again'; end if;
  select * into l from public.admin_lock where user_id = auth.uid() for update;
  if not found then return 'no_code'; end if;
  if l.locked_until is not null and l.locked_until > now() then return 'blocked'; end if;
  if p_code is null or public.kr_hash_code(l.salt, p_code) <> l.code_hash then
    update public.admin_lock
       set failed = case when failed + 1 >= 5 then 0 else failed + 1 end,
           locked_until = case when failed + 1 >= 5 then now() + interval '15 minutes' else locked_until end
     where user_id = auth.uid();
    return case when l.failed + 1 >= 5 then 'blocked' else 'wrong' end;
  end if;
  update public.admin_lock set failed = 0, locked_until = null where user_id = auth.uid();
  delete from public.admin_unlocks where expires_at < now();
  insert into public.admin_unlocks (session_id, user_id, expires_at) values (public.kr_session_id(), auth.uid(), now() + interval '12 hours')
  on conflict (session_id) do update set user_id = excluded.user_id, expires_at = excluded.expires_at;
  return 'unlocked';
end $$;

-- Lock again now (e.g. when leaving a shared computer).
create or replace function public.kr_admin_lock_now() returns void
language sql security definer set search_path = public as $$
  delete from public.admin_unlocks where user_id = auth.uid() and session_id = public.kr_session_id()
$$;

-- Forgot the code? Run from the SQL Editor only: select public.kr_admin_reset_code('you@example.com');
create or replace function public.kr_admin_reset_code(p_email text) returns text
language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  select id into uid from auth.users where lower(email) = lower(trim(p_email));
  if uid is null then return 'No account with that email.'; end if;
  delete from public.admin_lock where user_id = uid;
  delete from public.admin_unlocks where user_id = uid;
  return 'Admin code removed. Sign in to the Admin portal to set a new one.';
end $$;
revoke execute on function public.kr_admin_reset_code(text) from public, anon, authenticated;

grant execute on function public.kr_admin_status(), public.kr_admin_set_code(text, text), public.kr_admin_unlock(text), public.kr_admin_lock_now() to authenticated;

-- ───────────────────────── 2. KYC before money ─────────────────────────
-- The table was first called kyc_status; that name clashes with an older
-- database type of the same name (kept by the earlier KashRoot backend), so it
-- is identity_checks now. A project that already has the table gets it renamed.
do $$
begin
  if exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'kyc_status' and c.relkind = 'r')
     and not exists (select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname = 'identity_checks') then
    alter table public.kyc_status rename to identity_checks;
  end if;
end $$;

create table if not exists public.identity_checks (
  user_id             uuid primary key references auth.users (id) on delete cascade,
  aadhaar_last4       text check (aadhaar_last4 ~ '^[0-9]{4}$'),
  aadhaar_name        text check (char_length(aadhaar_name) <= 120),
  aadhaar_method      text check (char_length(aadhaar_method) <= 40),
  aadhaar_verified_at timestamptz,
  pan_last4           text check (pan_last4 ~ '^[A-Z0-9]{4}$'),
  pan_name            text check (char_length(pan_name) <= 120),
  pan_verified_at     timestamptz,
  updated_at          timestamptz not null default now()
);
alter table public.identity_checks enable row level security;
drop policy if exists "Own KYC, admins all" on public.identity_checks;
create policy "Own KYC, admins all" on public.identity_checks for select to authenticated
  using (user_id = auth.uid() or public.kr_has_role('ADMIN'));
grant select on public.identity_checks to authenticated;

create table if not exists public.kr_settings (
  id           int primary key default 1 check (id = 1),
  kyc_required boolean not null default false,
  pan_required boolean not null default false,
  kyc_secret   text,
  updated_at   timestamptz not null default now()
);
insert into public.kr_settings (id) values (1) on conflict do nothing;
alter table public.kr_settings enable row level security;
revoke all on public.kr_settings from anon, authenticated;

-- Run from the SQL Editor only: select public.kr_kyc_secret();
-- It returns a long random text; paste it into Vercel as KYC_DB_SECRET.
create or replace function public.kr_kyc_secret() returns text
language plpgsql security definer set search_path = public as $$
declare s text;
begin
  update public.kr_settings
     set kyc_secret = coalesce(kyc_secret, replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
         updated_at = now()
   where id = 1
  returning kyc_secret into s;
  return s;
end $$;
revoke execute on function public.kr_kyc_secret() from public, anon, authenticated;

-- Called by the KashRoot server (with the signed-in user's token) after it has
-- checked an Aadhaar or PAN. Without the secret it does nothing.
create or replace function public.kr_record_kyc(p_secret text, p_kind text, p_last4 text, p_name text, p_method text) returns boolean
language plpgsql security definer set search_path = public as $$
declare s text;
begin
  if auth.uid() is null then return false; end if;
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then return false; end if;
  if p_kind = 'aadhaar' then
    insert into public.identity_checks (user_id, aadhaar_last4, aadhaar_name, aadhaar_method, aadhaar_verified_at, updated_at)
    values (auth.uid(), nullif(p_last4, ''), left(nullif(trim(p_name), ''), 120), left(p_method, 40), now(), now())
    on conflict (user_id) do update set aadhaar_last4 = coalesce(excluded.aadhaar_last4, public.identity_checks.aadhaar_last4),
      aadhaar_name = coalesce(excluded.aadhaar_name, public.identity_checks.aadhaar_name), aadhaar_method = excluded.aadhaar_method,
      aadhaar_verified_at = now(), updated_at = now();
  elsif p_kind = 'pan' then
    insert into public.identity_checks (user_id, pan_last4, pan_name, pan_verified_at, updated_at)
    values (auth.uid(), nullif(upper(p_last4), ''), left(nullif(trim(p_name), ''), 120), now(), now())
    on conflict (user_id) do update set pan_last4 = coalesce(excluded.pan_last4, public.identity_checks.pan_last4),
      pan_name = coalesce(excluded.pan_name, public.identity_checks.pan_name), pan_verified_at = now(), updated_at = now();
  else
    return false;
  end if;
  return true;
end $$;
grant execute on function public.kr_record_kyc(text, text, text, text, text) to authenticated;

-- What is required, and whether the server can record checks (no secrets returned).
create or replace function public.kr_kyc_rules() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('kyc_required', kyc_required, 'pan_required', pan_required, 'recording', kyc_secret is not null)
  from public.kr_settings where id = 1
$$;
grant execute on function public.kr_kyc_rules() to anon, authenticated;

create or replace function public.kr_set_kyc_rules(p_required boolean, p_pan boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  if p_required and (select kyc_secret is null from public.kr_settings where id = 1) then
    raise exception 'Set up KYC recording first (KYC_DB_SECRET), or nobody could pass the check';
  end if;
  update public.kr_settings set kyc_required = p_required, pan_required = p_pan, updated_at = now() where id = 1;
end $$;
grant execute on function public.kr_set_kyc_rules(boolean, boolean) to authenticated;

-- Has this account done the KYC that money actions need?
create or replace function public.kr_kyc_ok() returns boolean
language sql stable security definer set search_path = public as $$
  select not s.kyc_required
      or exists (
        select 1 from public.identity_checks k
         where k.user_id = auth.uid() and k.aadhaar_verified_at is not null
           and (not s.pan_required or k.pan_verified_at is not null)
      )
  from public.kr_settings s where s.id = 1
$$;
grant execute on function public.kr_kyc_ok() to authenticated;

-- Restrictive policies: these are added to (ANDed with) the existing rules.
drop policy if exists "KYC before selling" on public.market_listings;
create policy "KYC before selling" on public.market_listings as restrictive for insert to authenticated with check (public.kr_kyc_ok());
drop policy if exists "KYC before ordering" on public.market_orders;
create policy "KYC before ordering" on public.market_orders as restrictive for insert to authenticated with check (public.kr_kyc_ok());
drop policy if exists "KYC before listing a store" on public.rental_listings;
create policy "KYC before listing a store" on public.rental_listings as restrictive for insert to authenticated with check (public.kr_kyc_ok());
drop policy if exists "KYC before booking" on public.rental_bookings;
create policy "KYC before booking" on public.rental_bookings as restrictive for insert to authenticated with check (public.kr_kyc_ok());
drop policy if exists "KYC before adding payout details" on public.payout_accounts;
create policy "KYC before adding payout details" on public.payout_accounts as restrictive for insert to authenticated with check (public.kr_kyc_ok());
drop policy if exists "KYC before changing payout details" on public.payout_accounts;
create policy "KYC before changing payout details" on public.payout_accounts as restrictive for update to authenticated using (true) with check (public.kr_kyc_ok());

-- ───────────────────────── 3. fake-batch reports without an account ─────────────────────────
alter table public.batch_reports alter column reporter_id drop not null;
alter table public.batch_reports add column if not exists phone text check (phone is null or phone ~ '^[0-9]{10}$');

create or replace function public.kr_report_batch(p_code text, p_note text, p_phone text default null) returns void
language plpgsql security definer set search_path = public as $$
declare code text := upper(trim(p_code)); phone text := nullif(right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10), '');
begin
  if code is null or char_length(code) not between 1 and 40 then raise exception 'Write the batch number'; end if;
  if p_note is null or char_length(trim(p_note)) < 3 then raise exception 'Say what looked wrong'; end if;
  if phone is not null and char_length(phone) <> 10 then phone := null; end if;
  if auth.uid() is null then
    -- Anonymous: a few per batch per day, and a daily ceiling overall.
    if (select count(*) from public.batch_reports where reporter_id is null and batch_code = code and created_at > now() - interval '1 day') >= 5
       or (select count(*) from public.batch_reports where reporter_id is null and created_at > now() - interval '1 day') >= 300 then
      raise exception 'Many reports were already sent today. Please tell your district agriculture officer as well.';
    end if;
  elsif exists (select 1 from public.batch_reports where reporter_id = auth.uid() and batch_code = code and created_at > now() - interval '1 day') then
    return; -- already reported today
  end if;
  insert into public.batch_reports (batch_code, reporter_id, note, phone)
  values (code, auth.uid(), left(trim(p_note), 500), phone);
end $$;
grant execute on function public.kr_report_batch(text, text, text) to anon, authenticated;

-- The public count shows signed-in farmers only (anonymous reports go to the admin).
create or replace function public.kr_check_batch(p_code text) returns jsonb
language sql stable security definer set search_path = public as $$
  select to_jsonb(b) - 'registered_by' || jsonb_build_object(
    'dealer_verified',
      exists (select 1 from public.staff_roles s where s.user_id = b.registered_by and s.role in ('DEALER', 'ADMIN'))
      or exists (select 1 from auth.users u where u.id = b.registered_by and u.raw_app_meta_data ->> 'role' in ('DEALER', 'MANUFACTURER', 'ADMIN')),
    'reports', (select count(distinct r.reporter_id) from public.batch_reports r where r.batch_code = b.batch_code and r.reporter_id is not null)
  )
  from public.fertilizer_batches b where b.batch_code = upper(trim(p_code))
$$;

-- ════════ 20261015000000_admin_team.sql ════════
-- KashRoot: the admin team.
-- The owner (the admin made in the SQL Editor with kr_make_admin) can give
-- Admin access to a partner by their account email, and take it away. Partners
-- can use the Admin portal but cannot add or remove admins, so nobody can
-- lock the owner out. Each admin chooses their own admin code the first time
-- they open the portal.
-- Run after 20261014000000_trust_and_security.sql. Safe to run again.

-- The owner: an admin whose role was not given by another admin.
create or replace function public.kr_is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select public.kr_has_role('ADMIN')
     and exists (select 1 from public.staff_roles where user_id = auth.uid() and role = 'ADMIN' and granted_by is null)
$$;
revoke execute on function public.kr_is_owner() from public, anon;
grant execute on function public.kr_is_owner() to authenticated;

-- Approving staff stays with every admin; giving Admin itself is owner-only.
create or replace function public.kr_grant_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  if p_role not in ('ADMIN', 'EXPERT', 'DEALER', 'REPORTER') then raise exception 'Unknown role'; end if;
  if p_role = 'ADMIN' and not public.kr_is_owner() then raise exception 'Only the owner can give Admin access'; end if;
  insert into public.staff_roles (user_id, role, granted_by) values (p_user, p_role, auth.uid())
  on conflict do nothing;
  update public.role_requests set status = 'approved', decided_by = auth.uid(), decided_at = now()
  where user_id = p_user and role = p_role;
end $$;

create or replace function public.kr_revoke_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  if p_user = auth.uid() and p_role = 'ADMIN' then raise exception 'You cannot remove your own admin role'; end if;
  if p_role = 'ADMIN' and not public.kr_is_owner() then raise exception 'Only the owner can remove Admin access'; end if;
  delete from public.staff_roles where user_id = p_user and role = p_role;
  -- A removed admin's code goes too: if they are added again they choose a new one.
  if p_role = 'ADMIN' then delete from public.admin_lock where user_id = p_user; end if;
end $$;

create or replace function public.kr_add_admin(p_email text) returns text
language plpgsql security definer set search_path = public as $$
declare uid uuid;
begin
  if not public.kr_is_owner() then raise exception 'Only the owner can give Admin access'; end if;
  select id into uid from auth.users where lower(email) = lower(trim(p_email));
  if uid is null then
    raise exception 'No KashRoot account with that email. Ask them to create an account first (any portal), then add them again.';
  end if;
  insert into public.staff_roles (user_id, role, granted_by) values (uid, 'ADMIN', auth.uid())
  on conflict do nothing;
  return trim(p_email);
end $$;
revoke execute on function public.kr_add_admin(text) from public, anon;
grant execute on function public.kr_add_admin(text) to authenticated;

create or replace function public.kr_admin_team()
returns table (user_id uuid, email text, full_name text, granted_at timestamptz, has_code boolean, is_me boolean, is_owner boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  return query
    select s.user_id, u.email::text, coalesce(u.raw_user_meta_data ->> 'full_name', '')::text, s.granted_at,
           exists (select 1 from public.admin_lock l where l.user_id = s.user_id),
           s.user_id = auth.uid(),
           s.granted_by is null
      from public.staff_roles s join auth.users u on u.id = s.user_id
     where s.role = 'ADMIN'
     order by s.granted_at;
end $$;
revoke execute on function public.kr_admin_team() from public, anon;
grant execute on function public.kr_admin_team() to authenticated;

-- ════════ 20261016000000_admin_accounts.sql ════════
-- KashRoot: the list of accounts for the Admin portal (Admin → Accounts).
-- Who signed up, for which portal, when they joined and last signed in,
-- whether the email is confirmed and the identity checked. Admins only
-- (signed in, with the admin code entered). Passwords are never read.
-- Run after 20261015000000_admin_team.sql. Safe to run again.

-- Dropped first: a later file adds a column, and Postgres cannot change it in place.
drop function if exists public.kr_admin_accounts();
create function public.kr_admin_accounts()
returns table (
  user_id uuid, email text, full_name text, phone text, roles text[], portals text[], staff text[],
  district text, joined_at timestamptz, last_sign_in_at timestamptz, email_confirmed boolean,
  aadhaar_verified boolean, pan_verified boolean
)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only KashRoot admins can see this'; end if;
  return query
    select
      u.id,
      u.email::text,
      coalesce(u.raw_user_meta_data ->> 'full_name', '')::text,
      coalesce(nullif(u.raw_user_meta_data ->> 'phone', ''), nullif(u.phone::text, ''), '')::text,
      -- The kind of account chosen at sign-up (FARMER, BUYER, SELLER, PROVIDER…).
      coalesce((select array_agg(distinct r) from jsonb_array_elements_text(
        case when jsonb_typeof(u.raw_user_meta_data -> 'roles') = 'array' then u.raw_user_meta_data -> 'roles'
             else jsonb_build_array(coalesce(u.raw_user_meta_data ->> 'role', 'FARMER')) end) r), '{}')::text[],
      -- Portals where they filled in "My details" (profile_farmer, profile_seller…).
      coalesce((select array_agg(substr(k, 9) order by k) from jsonb_object_keys(coalesce(u.raw_user_meta_data, '{}'::jsonb)) k where k like 'profile\_%'), '{}')::text[],
      coalesce((select array_agg(s.role order by s.role) from public.staff_roles s where s.user_id = u.id), '{}')::text[],
      coalesce((select v ->> 'district' from jsonb_each(coalesce(u.raw_user_meta_data, '{}'::jsonb)) e(k, v)
                 where k like 'profile\_%' and jsonb_typeof(v) = 'object' and coalesce(v ->> 'district', '') <> '' limit 1), '')::text,
      u.created_at,
      u.last_sign_in_at,
      u.email_confirmed_at is not null,
      exists (select 1 from public.identity_checks k where k.user_id = u.id and k.aadhaar_verified_at is not null),
      exists (select 1 from public.identity_checks k where k.user_id = u.id and k.pan_verified_at is not null)
    from auth.users u
    order by coalesce(u.last_sign_in_at, u.created_at) desc
    limit 2000;
end $$;
revoke execute on function public.kr_admin_accounts() from public, anon;
grant execute on function public.kr_admin_accounts() to authenticated;

-- ════════ 20261017000000_security_log.sql ════════
-- KashRoot: security log (Admin → Security → Security log).
-- Records, automatically and without anyone being able to edit them:
--   admin code created / changed, wrong admin codes, the portal blocked after
--   wrong codes, Admin portal opened / locked, admin accounts signing in,
--   roles given or taken away, identity-check rules changed, contributors
--   marked paid. Only admins (with the code entered) can read it; nobody can
--   change or delete entries from the website. Kept for one year.
-- Run after 20261016000000_admin_accounts.sql. Safe to run again.

create table if not exists public.security_log (
  id      bigint generated always as identity primary key,
  at      timestamptz not null default now(),
  user_id uuid,
  email   text,
  event   text not null,
  detail  text
);
create index if not exists security_log_at on public.security_log (at desc);
alter table public.security_log enable row level security;
revoke all on public.security_log from anon, authenticated;
grant select on public.security_log to authenticated;
drop policy if exists security_log_admins on public.security_log;
create policy security_log_admins on public.security_log for select to authenticated using (public.kr_has_role('ADMIN'));

-- Writes one entry. `who` is the account the event is about (default: the caller).
create or replace function public.kr_log(p_event text, p_detail text default null, p_who uuid default null) returns void
language plpgsql security definer set search_path = public, auth as $$
declare uid uuid := coalesce(p_who, auth.uid());
begin
  insert into public.security_log (user_id, email, event, detail)
  values (uid, (select email from auth.users where id = uid), left(p_event, 200), left(p_detail, 500));
  delete from public.security_log where at < now() - interval '1 year';
end $$;
revoke execute on function public.kr_log(text, text, uuid) from public, anon, authenticated;

-- Admin code and wrong codes.
create or replace function public.kr_log_admin_lock() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform public.kr_log('Admin code created', null, new.user_id);
  else
    if new.code_hash is distinct from old.code_hash then perform public.kr_log('Admin code changed', null, new.user_id); end if;
    if new.failed > old.failed then perform public.kr_log('Wrong admin code', 'attempt ' || new.failed, new.user_id); end if;
    if new.locked_until is distinct from old.locked_until and new.locked_until > now() then
      perform public.kr_log('Admin portal blocked for 15 minutes', 'too many wrong codes', new.user_id);
    end if;
  end if;
  return null;
end $$;
drop trigger if exists kr_log_admin_lock on public.admin_lock;
create trigger kr_log_admin_lock after insert or update on public.admin_lock for each row execute function public.kr_log_admin_lock();

-- Admin portal opened / locked.
create or replace function public.kr_log_admin_unlocks() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op in ('INSERT', 'UPDATE') then
    perform public.kr_log('Admin portal opened', 'with the admin code', new.user_id);
  elsif old.expires_at > now() then
    perform public.kr_log('Admin portal locked', null, old.user_id);
  end if;
  return null;
end $$;
drop trigger if exists kr_log_admin_unlocks on public.admin_unlocks;
create trigger kr_log_admin_unlocks after insert or update or delete on public.admin_unlocks for each row execute function public.kr_log_admin_unlocks();

-- Roles given and taken away (admins, agronomists, dealers, Mandi Helpers).
create or replace function public.kr_log_staff_roles() returns trigger
language plpgsql security definer set search_path = public, auth as $$
begin
  if tg_op = 'INSERT' then
    perform public.kr_log('Role given: ' || new.role, 'to ' || coalesce((select email from auth.users where id = new.user_id), new.user_id::text), coalesce(auth.uid(), new.user_id));
  else
    perform public.kr_log('Role removed: ' || old.role, 'from ' || coalesce((select email from auth.users where id = old.user_id), old.user_id::text), coalesce(auth.uid(), old.user_id));
  end if;
  return null;
end $$;
drop trigger if exists kr_log_staff_roles on public.staff_roles;
create trigger kr_log_staff_roles after insert or delete on public.staff_roles for each row execute function public.kr_log_staff_roles();

-- Identity-check (KYC) rules. The secret itself is never written to the log.
create or replace function public.kr_log_settings() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.kyc_required is distinct from old.kyc_required or new.pan_required is distinct from old.pan_required then
    perform public.kr_log('Identity-check rules changed', 'Aadhaar required: ' || new.kyc_required || ', PAN required: ' || new.pan_required);
  end if;
  if new.kyc_secret is distinct from old.kyc_secret then perform public.kr_log('KYC server secret changed'); end if;
  return null;
end $$;
drop trigger if exists kr_log_settings on public.kr_settings;
create trigger kr_log_settings after update on public.kr_settings for each row execute function public.kr_log_settings();

-- Contributors marked paid (one entry per payment).
create or replace function public.kr_log_paid() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int; total numeric;
begin
  select count(*), coalesce(sum(nr.paid_amount), 0) into n, total
    from new_rows nr join old_rows o on o.id = nr.id
   where o.paid_at is null and nr.paid_at is not null;
  if n > 0 then perform public.kr_log('Contributors marked paid', n || ' item(s), ₹' || total); end if;
  return null;
end $$;
drop trigger if exists kr_log_paid on public.contributions;
create trigger kr_log_paid after update on public.contributions referencing new table as new_rows old table as old_rows
  for each statement execute function public.kr_log_paid();

-- Admin accounts signing in (so a stolen admin password is noticed).
-- Supabase allows triggers on auth.users; if this project does not, it is skipped.
create or replace function public.kr_log_admin_sign_in() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.last_sign_in_at is distinct from old.last_sign_in_at
     and exists (select 1 from public.staff_roles where user_id = new.id and role = 'ADMIN') then
    perform public.kr_log('Admin account signed in', null, new.id);
  end if;
  return null;
end $$;
do $$
begin
  drop trigger if exists kr_log_admin_sign_in on auth.users;
  create trigger kr_log_admin_sign_in after update of last_sign_in_at on auth.users for each row execute function public.kr_log_admin_sign_in();
exception when others then
  raise notice 'Admin sign-in logging skipped: %', sqlerrm;
end $$;

-- ════════ 20261018000000_accounts_last_active.sql ════════
-- KashRoot: Admin → Accounts shows when each person last USED KashRoot.
-- People now stay signed in until they press Sign out, so "last sign-in"
-- stops moving for regular users. Their app renews its sign-in token while
-- they use it (auth.refresh_tokens), so the newest of those is when they
-- were last active. Admins only. Run after 20261016000000_admin_accounts.sql.
-- Safe to run again.

drop function if exists public.kr_admin_accounts();
create function public.kr_admin_accounts()
returns table (
  user_id uuid, email text, full_name text, phone text, roles text[], portals text[], staff text[],
  district text, joined_at timestamptz, last_sign_in_at timestamptz, email_confirmed boolean,
  aadhaar_verified boolean, pan_verified boolean, last_active_at timestamptz
)
language plpgsql stable security definer set search_path = public, auth as $$
declare
  seen jsonb := '{}'::jsonb;
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only KashRoot admins can see this'; end if;
  -- Newest token renewal per person. If this Supabase version keeps them
  -- differently, the list still loads and uses the last sign-in instead.
  begin
    select coalesce(jsonb_object_agg(t.user_id, t.at), '{}'::jsonb) into seen
      from (select r.user_id::text as user_id, max(greatest(r.created_at, r.updated_at)) as at
              from auth.refresh_tokens r where r.user_id is not null group by r.user_id) t;
  exception when others then
    seen := '{}'::jsonb;
  end;
  return query
    select
      a.id, a.email, a.full_name, a.phone, a.roles, a.portals, a.staff, a.district, a.joined_at,
      a.last_sign_in_at, a.email_confirmed, a.aadhaar_verified, a.pan_verified,
      greatest(a.last_sign_in_at, a.renewed) as last_active_at
    from (
      select
        u.id,
        u.email::text as email,
        coalesce(u.raw_user_meta_data ->> 'full_name', '')::text as full_name,
        coalesce(nullif(u.raw_user_meta_data ->> 'phone', ''), nullif(u.phone::text, ''), '')::text as phone,
        -- The kind of account chosen at sign-up (FARMER, BUYER, SELLER, PROVIDER…).
        coalesce((select array_agg(distinct r) from jsonb_array_elements_text(
          case when jsonb_typeof(u.raw_user_meta_data -> 'roles') = 'array' then u.raw_user_meta_data -> 'roles'
               else jsonb_build_array(coalesce(u.raw_user_meta_data ->> 'role', 'FARMER')) end) r), '{}')::text[] as roles,
        -- Portals where they filled in "My details" (profile_farmer, profile_seller…).
        coalesce((select array_agg(substr(k, 9) order by k) from jsonb_object_keys(coalesce(u.raw_user_meta_data, '{}'::jsonb)) k where k like 'profile\_%'), '{}')::text[] as portals,
        coalesce((select array_agg(s.role order by s.role) from public.staff_roles s where s.user_id = u.id), '{}')::text[] as staff,
        coalesce((select v ->> 'district' from jsonb_each(coalesce(u.raw_user_meta_data, '{}'::jsonb)) e(k, v)
                   where k like 'profile\_%' and jsonb_typeof(v) = 'object' and coalesce(v ->> 'district', '') <> '' limit 1), '')::text as district,
        u.created_at as joined_at,
        u.last_sign_in_at,
        u.email_confirmed_at is not null as email_confirmed,
        exists (select 1 from public.identity_checks k where k.user_id = u.id and k.aadhaar_verified_at is not null) as aadhaar_verified,
        exists (select 1 from public.identity_checks k where k.user_id = u.id and k.pan_verified_at is not null) as pan_verified,
        (seen ->> u.id::text)::timestamptz as renewed
      from auth.users u
    ) a
    order by coalesce(greatest(a.last_sign_in_at, a.renewed), a.joined_at) desc
    limit 2000;
end $$;
revoke execute on function public.kr_admin_accounts() from public, anon;
grant execute on function public.kr_admin_accounts() to authenticated;


-- ════════ 20261020000000_cold_store_map.sql ════════
-- KashRoot: the cold store map — farmers choose their own place in the store,
-- the way a seat is chosen when booking a flight.
--   cold_chambers       each chamber of a cold store: rows × columns of places
--                       (bays / pallet spaces), each holding a number of boxes.
--                       Places that cannot be used (pillars, doors, the aisle)
--                       are marked blocked. A place is named row + column
--                       letter: 3B is row 3, column B.
--   cold_slot_bookings  the places a booking holds.
-- A place is taken for a period while a booking holding it is confirmed, paid
-- (waiting for the owner) or requested in the last 24 hours (held while the
-- farmer pays the owner). The map shows which places are taken, never by whom;
-- the owner sees who. Two farmers can never hold the same place for the same
-- months: booking and confirming check it inside one locked transaction.
-- Stores with a map count their free boxes from it (capacity and vacancy are
-- kept up to date automatically).
-- Run after 20261018000000_accounts_last_active.sql. Safe to run again.

-- ───────────────────────── chambers ─────────────────────────
create table if not exists public.cold_chambers (
  id             uuid primary key default gen_random_uuid(),
  listing_id     uuid not null references public.rental_listings (id) on delete cascade,
  name           text not null check (char_length(trim(name)) between 1 and 40),
  position       integer not null default 1 check (position between 1 and 100),
  rows           integer not null check (rows between 1 and 60),
  cols           integer not null check (cols between 1 and 26),
  boxes_per_slot integer not null check (boxes_per_slot between 1 and 5000),
  blocked        text[] not null default '{}' check (cardinality(blocked) <= 1560),
  note           text check (char_length(note) <= 200),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists cold_chambers_listing on public.cold_chambers (listing_id, position);
alter table public.cold_chambers enable row level security;
drop trigger if exists cold_chambers_touch on public.cold_chambers;
create trigger cold_chambers_touch before update on public.cold_chambers for each row execute function public.kr_touch();

create table if not exists public.cold_slot_bookings (
  booking_id uuid not null references public.rental_bookings (id) on delete cascade,
  chamber_id uuid not null references public.cold_chambers (id) on delete cascade,
  slot       text not null check (slot ~ '^[1-9][0-9]?[A-Z]$'),
  primary key (booking_id, chamber_id, slot)
);
create index if not exists cold_slot_bookings_place on public.cold_slot_bookings (chamber_id, slot);
alter table public.cold_slot_bookings enable row level security;

-- ───────────────────────── helpers ─────────────────────────
-- The months a booking covers: from its start date, for `months` months.
create or replace function public.kr_cold_period(p_start date, p_months integer) returns daterange
language sql immutable as $$
  select daterange(p_start, (p_start + make_interval(months => greatest(p_months, 1)))::date, '[)')
$$;

-- Does this booking hold its places right now? (Requested bookings are held for 24 hours.)
create or replace function public.kr_cold_holds(p_status text, p_created timestamptz) returns boolean
language sql stable as $$
  select p_status in ('confirmed', 'paid') or (p_status = 'requested' and p_created > now() - interval '24 hours')
$$;

-- Is "3B" a usable place in this chamber?
create or replace function public.kr_cold_valid_slot(c public.cold_chambers, p_slot text) returns boolean
language sql immutable as $$
  select p_slot ~ '^[1-9][0-9]?[A-Z]$'
     and substring(p_slot from '^[0-9]+')::int between 1 and c.rows
     and ascii(right(p_slot, 1)) - 64 between 1 and c.cols
     and not (p_slot = any (c.blocked))
$$;

-- Capacity and vacancy of a store with a map, counted from its places
-- (null when the store has no map: then the owner keeps the box count by hand).
create or replace function public.kr_cold_counts(p_listing uuid, out capacity integer, out available integer)
language plpgsql stable security definer set search_path = public as $$
declare used integer;
begin
  select coalesce(sum((c.rows * c.cols - cardinality(c.blocked)) * c.boxes_per_slot), 0)::int into capacity
    from public.cold_chambers c where c.listing_id = p_listing;
  if capacity <= 0 then capacity := null; available := null; return; end if;
  select coalesce(sum(c.boxes_per_slot), 0)::int into used
    from public.cold_slot_bookings s
    join public.cold_chambers c on c.id = s.chamber_id
    join public.rental_bookings b on b.id = s.booking_id
   where c.listing_id = p_listing and b.status in ('confirmed', 'paid')
     and public.kr_cold_period(b.start_date, b.duration) @> current_date;
  available := greatest(0, capacity - used);
end $$;
revoke execute on function public.kr_cold_counts(uuid) from public, anon, authenticated;

-- Whenever a store with a map is saved, its capacity and vacancy come from the map.
create or replace function public.kr_cold_listing_counts() returns trigger
language plpgsql security definer set search_path = public as $$
declare cap integer; free integer;
begin
  select k.capacity, k.available into cap, free from public.kr_cold_counts(new.id) k;
  if cap is not null then
    new.capacity := cap;
    new.available := free;
  end if;
  return new;
end $$;
drop trigger if exists rental_listings_cold_counts on public.rental_listings;
create trigger rental_listings_cold_counts before update on public.rental_listings for each row execute function public.kr_cold_listing_counts();

create or replace function public.kr_cold_recount(p_listing uuid) returns void
language sql security definer set search_path = public as $$
  -- The trigger above fills in the numbers.
  update public.rental_listings set updated_at = now() where id = p_listing
$$;
revoke execute on function public.kr_cold_recount(uuid) from public, anon, authenticated;

-- Chambers: keep the blocked list tidy, never shrink or block under a booking,
-- and keep the store's capacity in step.
create or replace function public.kr_cold_chamber_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare taken text;
begin
  -- The same lock as booking, so the owner cannot block a place while a farmer books it.
  perform pg_advisory_xact_lock(hashtext('cold:' || (case when tg_op = 'DELETE' then old.listing_id else new.listing_id end)::text));
  if tg_op in ('INSERT', 'UPDATE') then
    if not exists (select 1 from public.rental_listings l where l.id = new.listing_id and l.kind = 'cold_store') then
      raise exception 'Chambers belong to a cold store';
    end if;
    new.name := trim(new.name);
    -- Only real places of this grid, once each.
    new.blocked := coalesce((
      select array_agg(distinct b order by b) from unnest(new.blocked) b
       where b ~ '^[1-9][0-9]?[A-Z]$' and substring(b from '^[0-9]+')::int <= new.rows and ascii(right(b, 1)) - 64 <= new.cols
    ), '{}');
  end if;
  -- Removing the whole store (its bookings go too) is allowed; only changing
  -- or deleting a chamber under a live booking is not.
  if tg_op = 'DELETE' and not exists (select 1 from public.rental_listings where id = old.listing_id) then
    return old;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    select s.slot into taken
      from public.cold_slot_bookings s join public.rental_bookings b on b.id = s.booking_id
     where s.chamber_id = old.id and public.kr_cold_holds(b.status, b.created_at)
       and (tg_op = 'DELETE' or not public.kr_cold_valid_slot(new, s.slot))
     limit 1;
    if taken is not null then
      raise exception 'Place % in % is booked by a farmer. Finish or cancel that booking first.', taken, old.name;
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists cold_chambers_before on public.cold_chambers;
create trigger cold_chambers_before before insert or update or delete on public.cold_chambers for each row execute function public.kr_cold_chamber_before();

create or replace function public.kr_cold_chamber_after() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.kr_cold_recount(coalesce(new.listing_id, old.listing_id));
  return null;
end $$;
drop trigger if exists cold_chambers_after on public.cold_chambers;
create trigger cold_chambers_after after insert or update or delete on public.cold_chambers for each row execute function public.kr_cold_chamber_after();

-- ───────────────────────── who sees what ─────────────────────────
revoke all on public.cold_chambers, public.cold_slot_bookings from anon, authenticated;
grant select on public.cold_chambers to anon, authenticated;
grant insert, update, delete on public.cold_chambers to authenticated;
grant select on public.cold_slot_bookings to authenticated;

drop policy if exists cold_chambers_read on public.cold_chambers;
create policy cold_chambers_read on public.cold_chambers for select to anon, authenticated
  using (exists (select 1 from public.rental_listings l where l.id = listing_id and (l.active or l.owner_id = auth.uid())));
drop policy if exists cold_chambers_owner on public.cold_chambers;
create policy cold_chambers_owner on public.cold_chambers for all to authenticated
  using (exists (select 1 from public.rental_listings l where l.id = listing_id and l.owner_id = auth.uid()))
  with check (exists (select 1 from public.rental_listings l where l.id = listing_id and l.owner_id = auth.uid()));

-- A booking's places: the farmer who booked and the store owner.
drop policy if exists cold_slot_bookings_read on public.cold_slot_bookings;
create policy cold_slot_bookings_read on public.cold_slot_bookings for select to authenticated
  using (exists (select 1 from public.rental_bookings b where b.id = booking_id and (b.renter_id = auth.uid() or b.owner_id = auth.uid())));

-- ───────────────────────── the map ─────────────────────────
-- Taken places of a store for the months asked: 'mine', 'booked' or 'held'
-- (requested or paid, waiting). Never says who.
-- (20261022000000_cold_shared_places.sql changes what it returns, so it is
-- dropped first when this file is run again.)
drop function if exists public.kr_cold_map(uuid, date, integer);
create or replace function public.kr_cold_map(p_listing uuid, p_start date, p_months integer)
returns table (chamber_id uuid, slot text, state text)
language sql stable security definer set search_path = public as $$
  select s.chamber_id, s.slot,
         case when b.renter_id = auth.uid() then 'mine' when b.status = 'confirmed' then 'booked' else 'held' end
    from public.cold_slot_bookings s
    join public.cold_chambers c on c.id = s.chamber_id
    join public.rental_bookings b on b.id = s.booking_id
    join public.rental_listings l on l.id = c.listing_id
   where c.listing_id = p_listing and (l.active or l.owner_id = auth.uid())
     and public.kr_cold_holds(b.status, b.created_at)
     and public.kr_cold_period(b.start_date, b.duration) && public.kr_cold_period(p_start, p_months)
$$;
grant execute on function public.kr_cold_map(uuid, date, integer) to anon, authenticated;

-- The first place of a booking that another live booking holds for overlapping months, if any.
create or replace function public.kr_cold_clash(p_booking uuid) returns text
language sql stable security definer set search_path = public as $$
  select c.name || ' · ' || s.slot
    from public.cold_slot_bookings s
    join public.rental_bookings me on me.id = s.booking_id
    join public.cold_slot_bookings o on o.chamber_id = s.chamber_id and o.slot = s.slot and o.booking_id <> s.booking_id
    join public.rental_bookings ob on ob.id = o.booking_id
    join public.cold_chambers c on c.id = s.chamber_id
   where s.booking_id = p_booking
     and public.kr_cold_holds(ob.status, ob.created_at)
     and public.kr_cold_period(ob.start_date, ob.duration) && public.kr_cold_period(me.start_date, me.duration)
   limit 1
$$;
revoke execute on function public.kr_cold_clash(uuid) from public, anon, authenticated;

-- ───────────────────────── booking places ─────────────────────────
-- p_slots: ['<chamber id>:3B', …]. Returns the new booking's id. The farmer
-- then pays the owner by UPI (the places are held for 24 hours) and the owner
-- confirms.
create or replace function public.kr_book_cold_slots(p_listing uuid, p_slots text[], p_start date, p_months integer, p_name text, p_phone text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  l public.rental_listings;
  c public.cold_chambers;
  item text;
  chamber uuid;
  place text;
  boxes integer := 0;
  wanted jsonb := '[]'::jsonb;
  booking uuid;
  clash text;
begin
  if auth.uid() is null then raise exception 'Please sign in to book'; end if;
  if not public.kr_kyc_ok() then raise exception 'Verify your Aadhaar first (My details → Identity check), then book.'; end if;
  select * into l from public.rental_listings where id = p_listing;
  if not found or not l.active or l.kind <> 'cold_store' then raise exception 'This cold store is not taking bookings'; end if;
  if l.owner_id = auth.uid() then raise exception 'You cannot book your own cold store'; end if;
  if p_months is null or p_months not between 1 and 24 then raise exception 'Choose from 1 to 24 months'; end if;
  if p_start is null or p_start < current_date - 1 or p_start > current_date + 400 then raise exception 'Choose a start date from today'; end if;
  if coalesce(cardinality(p_slots), 0) = 0 then raise exception 'Choose at least one place on the map'; end if;
  if cardinality(p_slots) > 300 then raise exception 'Choose at most 300 places in one booking'; end if;

  -- One booking at a time per store, so two farmers can never take the same place.
  perform pg_advisory_xact_lock(hashtext('cold:' || p_listing::text));

  foreach item in array (select array_agg(distinct x) from unnest(p_slots) x) loop
    chamber := nullif(split_part(item, ':', 1), '')::uuid;
    place := upper(split_part(item, ':', 2));
    select * into c from public.cold_chambers where id = chamber and listing_id = p_listing;
    if not found then raise exception 'That chamber is not part of this cold store'; end if;
    if not public.kr_cold_valid_slot(c, place) then raise exception 'Place % in % cannot be booked', place, c.name; end if;
    if exists (
      select 1 from public.cold_slot_bookings s join public.rental_bookings b on b.id = s.booking_id
       where s.chamber_id = c.id and s.slot = place and public.kr_cold_holds(b.status, b.created_at)
         and public.kr_cold_period(b.start_date, b.duration) && public.kr_cold_period(p_start, p_months)
    ) then
      raise exception 'Place % in % was just taken by someone else. Please choose another.', place, c.name;
    end if;
    boxes := boxes + c.boxes_per_slot;
    wanted := wanted || jsonb_build_object('chamber', c.id, 'slot', place);
  end loop;

  perform set_config('kr.cold_slots', 'on', true);
  insert into public.rental_bookings (listing_id, renter_id, renter_name, renter_phone, units, duration, start_date, status)
  values (p_listing, auth.uid(), left(trim(p_name), 80), left(regexp_replace(p_phone, '\s', '', 'g'), 20), boxes, p_months, p_start, 'requested')
  returning id into booking;
  perform set_config('kr.cold_slots', 'off', true);

  insert into public.cold_slot_bookings (booking_id, chamber_id, slot)
  select booking, (w ->> 'chamber')::uuid, w ->> 'slot' from jsonb_array_elements(wanted) w;

  clash := public.kr_cold_clash(booking);
  if clash is not null then raise exception 'Place % was just taken by someone else. Please choose another.', clash; end if;
  return booking;
end $$;
revoke execute on function public.kr_book_cold_slots(uuid, text[], date, integer, text, text) from public, anon;
grant execute on function public.kr_book_cold_slots(uuid, text[], date, integer, text, text) to authenticated;

-- Price and owner always come from the listing, never from the browser.
-- Stores with a map are booked by place (kr_book_cold_slots), not by a box count.
create or replace function public.kr_before_booking() returns trigger
language plpgsql security definer set search_path = public as $$
declare l public.rental_listings; by_place boolean := coalesce(current_setting('kr.cold_slots', true), '') = 'on';
begin
  select * into l from public.rental_listings where id = new.listing_id;
  if not found or not l.active then raise exception 'This listing is not available'; end if;
  if l.owner_id = new.renter_id then raise exception 'You cannot book your own listing'; end if;
  if not by_place then
    if exists (select 1 from public.cold_chambers c where c.listing_id = l.id) then
      raise exception 'Choose your places on the cold store map to book this store';
    end if;
    if new.units < l.min_units then raise exception 'Minimum booking is % %', l.min_units, case when l.unit = 'box_month' then 'boxes' else 'units' end; end if;
    if new.units > l.available then raise exception 'Only % available right now', l.available; end if;
  end if;
  if new.status not in ('requested', 'paid') then raise exception 'New bookings start as requested or paid'; end if;
  if new.status = 'paid' and new.payment_ref is null then raise exception 'Enter the UPI / bank reference number of your payment'; end if;
  new.owner_id := l.owner_id;
  new.amount := round(l.rate * new.units * new.duration, 2);
  new.owner_note := null;
  return new;
end $$;

-- renter: pay, cancel · owner: confirm (holds the space), reject, complete (frees it).
-- Bookings by place: paying after the 24-hour hold, and confirming, check that
-- nobody else holds the places for those months; the store's vacancy is
-- counted from the map instead of by hand.
create or replace function public.kr_booking_action(p_booking uuid, p_action text, p_ref text default null, p_note text default null)
returns public.rental_bookings language plpgsql security definer set search_path = public as $$
declare b public.rental_bookings; l public.rental_listings; by_place boolean; clash text;
begin
  select * into b from public.rental_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  select * into l from public.rental_listings where id = b.listing_id for update;
  by_place := exists (select 1 from public.cold_slot_bookings where booking_id = b.id);
  if by_place then perform pg_advisory_xact_lock(hashtext('cold:' || l.id::text)); end if;
  if p_action = 'pay' then
    if b.renter_id <> auth.uid() then raise exception 'Not your booking'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking can no longer be paid'; end if;
    if p_ref is null or p_ref !~ '^[A-Za-z0-9]{6,30}$' then raise exception 'Enter the 12-digit UPI reference (UTR) from your payment app'; end if;
    if by_place and b.status = 'requested' and b.created_at <= now() - interval '24 hours' then
      clash := public.kr_cold_clash(b.id);
      if clash is not null then
        raise exception 'Your 24-hour hold ended and % has been booked by someone else. Cancel this booking and choose another place. (If you already paid, ask the owner for the money back.)', clash;
      end if;
    end if;
    update public.rental_bookings set status = 'paid', payment_ref = p_ref where id = p_booking returning * into b;
  elsif p_action = 'cancel' then
    if b.renter_id <> auth.uid() then raise exception 'Not your booking'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'Only bookings not yet confirmed can be cancelled'; end if;
    update public.rental_bookings set status = 'cancelled' where id = p_booking returning * into b;
  elsif p_action = 'confirm' then
    if b.owner_id <> auth.uid() then raise exception 'Only the owner can confirm'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking is already %', b.status; end if;
    if by_place then
      -- Another farmer's paid or confirmed booking on the same place and months.
      select c.name || ' · ' || s.slot into clash
        from public.cold_slot_bookings s
        join public.cold_slot_bookings o on o.chamber_id = s.chamber_id and o.slot = s.slot and o.booking_id <> s.booking_id
        join public.rental_bookings ob on ob.id = o.booking_id
        join public.cold_chambers c on c.id = s.chamber_id
       where s.booking_id = b.id and ob.status in ('confirmed', 'paid')
         and public.kr_cold_period(ob.start_date, ob.duration) && public.kr_cold_period(b.start_date, b.duration)
       limit 1;
      if clash is not null then raise exception '% is already booked for those months. Decline this booking.', clash; end if;
    else
      if l.available < b.units then raise exception 'Not enough space left: % available', l.available; end if;
      update public.rental_listings set available = available - b.units where id = l.id;
    end if;
    update public.rental_bookings set status = 'confirmed', owner_note = left(p_note, 300) where id = p_booking returning * into b;
  elsif p_action = 'reject' then
    if b.owner_id <> auth.uid() then raise exception 'Only the owner can reject'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking is already %', b.status; end if;
    update public.rental_bookings set status = 'rejected', owner_note = left(p_note, 300) where id = p_booking returning * into b;
  elsif p_action = 'complete' then
    if b.owner_id <> auth.uid() then raise exception 'Only the owner can close a booking'; end if;
    if b.status <> 'confirmed' then raise exception 'Only confirmed bookings can be completed'; end if;
    if not by_place then update public.rental_listings set available = least(capacity, available + b.units) where id = l.id; end if;
    update public.rental_bookings set status = 'completed' where id = p_booking returning * into b;
  else
    raise exception 'Unknown action';
  end if;
  if by_place then perform public.kr_cold_recount(l.id); end if;
  return b;
end $$;

-- ════════ 20261021000000_cold_chamber_size.sql ════════
-- KashRoot: cold store chambers drawn from their real size.
--   cold_chambers.size  what the owner measured — length (door to back wall),
--                       breadth and height in metres, the unit they use, and
--                       their store's standards (box size, stack base,
--                       walkway, air gaps). The app works out the rows, stacks
--                       and boxes per place from it; rows / cols /
--                       boxes_per_slot keep what booking uses.
-- Run after 20261020000000_cold_store_map.sql. Safe to run again.

alter table public.cold_chambers add column if not exists size jsonb;
alter table public.cold_chambers drop constraint if exists cold_chambers_size_check;
alter table public.cold_chambers add constraint cold_chambers_size_check
  check (size is null or (jsonb_typeof(size) = 'object' and pg_column_size(size) < 4000));

-- ════════ 20261022000000_cold_shared_places.sql ════════
-- KashRoot: shared places in the cold store — every farmer books just the
-- boxes they have, 20 or 2,000, and pays for those boxes only.
--   A place (one stack) holds the boxes the owner set. Several farmers can
--   share a place until it is full; each farmer's boxes on it are counted.
--   cold_slot_bookings.boxes   how many of the booking's boxes stand on that place
-- Bookings made before this took the whole place (filled in below).
-- The map shows, for each place, how many boxes are already booked on it
-- (never by whom); booking and confirming check that a place never holds
-- more than it can, inside the same lock as before.
-- Run after 20261021000000_cold_chamber_size.sql. Safe to run again.

alter table public.cold_slot_bookings add column if not exists boxes integer;
alter table public.cold_slot_bookings drop constraint if exists cold_slot_bookings_boxes_check;
alter table public.cold_slot_bookings add constraint cold_slot_bookings_boxes_check check (boxes is null or boxes between 1 and 5000);
update public.cold_slot_bookings s set boxes = c.boxes_per_slot
  from public.cold_chambers c where c.id = s.chamber_id and s.boxes is null;

-- Boxes on a place held by live bookings for months overlapping p_period
-- (p_firm: only paid and confirmed bookings), leaving out one booking.
create or replace function public.kr_cold_used(p_chamber uuid, p_slot text, p_period daterange, p_except uuid default null, p_firm boolean default false)
returns integer
language sql stable security definer set search_path = public as $$
  select coalesce(sum(coalesce(s.boxes, c.boxes_per_slot)), 0)::int
    from public.cold_slot_bookings s
    join public.cold_chambers c on c.id = s.chamber_id
    join public.rental_bookings b on b.id = s.booking_id
   where s.chamber_id = p_chamber and s.slot = p_slot
     and (p_except is null or s.booking_id <> p_except)
     and case when p_firm then b.status in ('confirmed', 'paid') else public.kr_cold_holds(b.status, b.created_at) end
     and public.kr_cold_period(b.start_date, b.duration) && p_period
$$;
revoke execute on function public.kr_cold_used(uuid, text, daterange, uuid, boolean) from public, anon, authenticated;

-- The first place of a booking that would hold more boxes than it can,
-- counting the other live bookings for overlapping months.
create or replace function public.kr_cold_over(p_booking uuid, p_firm boolean default false) returns text
language sql stable security definer set search_path = public as $$
  select c.name || ' · ' || s.slot
    from public.cold_slot_bookings s
    join public.rental_bookings me on me.id = s.booking_id
    join public.cold_chambers c on c.id = s.chamber_id
   where s.booking_id = p_booking
     and coalesce(s.boxes, c.boxes_per_slot)
       + public.kr_cold_used(s.chamber_id, s.slot, public.kr_cold_period(me.start_date, me.duration), p_booking, p_firm) > c.boxes_per_slot
   limit 1
$$;
revoke execute on function public.kr_cold_over(uuid, boolean) from public, anon, authenticated;

-- Kept for kr_booking_action (paying after the 24-hour hold): now "is a place over full".
create or replace function public.kr_cold_clash(p_booking uuid) returns text
language sql stable security definer set search_path = public as $$
  select public.kr_cold_over(p_booking, false)
$$;
revoke execute on function public.kr_cold_clash(uuid) from public, anon, authenticated;

-- Capacity and vacancy of a store with a map: booked boxes, place by place.
create or replace function public.kr_cold_counts(p_listing uuid, out capacity integer, out available integer)
language plpgsql stable security definer set search_path = public as $$
declare used integer;
begin
  select coalesce(sum((c.rows * c.cols - cardinality(c.blocked)) * c.boxes_per_slot), 0)::int into capacity
    from public.cold_chambers c where c.listing_id = p_listing;
  if capacity <= 0 then capacity := null; available := null; return; end if;
  select coalesce(sum(coalesce(s.boxes, c.boxes_per_slot)), 0)::int into used
    from public.cold_slot_bookings s
    join public.cold_chambers c on c.id = s.chamber_id
    join public.rental_bookings b on b.id = s.booking_id
   where c.listing_id = p_listing and b.status in ('confirmed', 'paid')
     and public.kr_cold_period(b.start_date, b.duration) @> current_date;
  available := greatest(0, capacity - used);
end $$;
revoke execute on function public.kr_cold_counts(uuid) from public, anon, authenticated;

-- Chambers: as before, and a place cannot be made smaller than the boxes
-- farmers have booked on it.
create or replace function public.kr_cold_chamber_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare taken text; booked integer;
begin
  -- The same lock as booking, so the owner cannot block a place while a farmer books it.
  perform pg_advisory_xact_lock(hashtext('cold:' || (case when tg_op = 'DELETE' then old.listing_id else new.listing_id end)::text));
  if tg_op in ('INSERT', 'UPDATE') then
    if not exists (select 1 from public.rental_listings l where l.id = new.listing_id and l.kind = 'cold_store') then
      raise exception 'Chambers belong to a cold store';
    end if;
    new.name := trim(new.name);
    -- Only real places of this grid, once each.
    new.blocked := coalesce((
      select array_agg(distinct b order by b) from unnest(new.blocked) b
       where b ~ '^[1-9][0-9]?[A-Z]$' and substring(b from '^[0-9]+')::int <= new.rows and ascii(right(b, 1)) - 64 <= new.cols
    ), '{}');
  end if;
  -- Removing the whole store (its bookings go too) is allowed; only changing
  -- or deleting a chamber under a live booking is not.
  if tg_op = 'DELETE' and not exists (select 1 from public.rental_listings where id = old.listing_id) then
    return old;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    select s.slot into taken
      from public.cold_slot_bookings s join public.rental_bookings b on b.id = s.booking_id
     where s.chamber_id = old.id and public.kr_cold_holds(b.status, b.created_at)
       and (tg_op = 'DELETE' or not public.kr_cold_valid_slot(new, s.slot))
     limit 1;
    if taken is not null then
      raise exception 'Place % in % is booked by a farmer. Finish or cancel that booking first.', taken, old.name;
    end if;
  end if;
  if tg_op = 'UPDATE' and new.boxes_per_slot < old.boxes_per_slot then
    -- The most boxes booked on one place at one time.
    select s.slot, coalesce(s.boxes, old.boxes_per_slot)
             + public.kr_cold_used(old.id, s.slot, public.kr_cold_period(b.start_date, b.duration), s.booking_id)
      into taken, booked
      from public.cold_slot_bookings s join public.rental_bookings b on b.id = s.booking_id
     where s.chamber_id = old.id and public.kr_cold_holds(b.status, b.created_at)
     order by 2 desc
     limit 1;
    if booked > new.boxes_per_slot then
      raise exception 'Place % in % is booked by a farmer with % boxes. Keep at least % boxes on each place, or finish that booking first.', taken, old.name, booked, booked;
    end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;

-- ───────────────────────── the map ─────────────────────────
-- For each place with boxes booked for the months asked: its state, the
-- boxes others have booked on it, and the boxes the caller has on it.
--   mine     the caller has boxes here
--   booked   full, all confirmed        held   full, some waiting for payment
--   part     some boxes booked, room left for more
-- Never says who.
drop function if exists public.kr_cold_map(uuid, date, integer);
create function public.kr_cold_map(p_listing uuid, p_start date, p_months integer)
returns table (chamber_id uuid, slot text, state text, used integer, mine integer)
language sql stable security definer set search_path = public as $$
  with live as (
    select s.chamber_id, s.slot, c.boxes_per_slot as cap,
           coalesce(s.boxes, c.boxes_per_slot) as n,
           coalesce(b.renter_id = auth.uid(), false) as is_mine,
           b.status = 'confirmed' as firm
      from public.cold_slot_bookings s
      join public.cold_chambers c on c.id = s.chamber_id
      join public.rental_bookings b on b.id = s.booking_id
      join public.rental_listings l on l.id = c.listing_id
     where c.listing_id = p_listing and (l.active or l.owner_id = auth.uid())
       and public.kr_cold_holds(b.status, b.created_at)
       and public.kr_cold_period(b.start_date, b.duration) && public.kr_cold_period(p_start, p_months)
  )
  select live.chamber_id, live.slot,
         case when bool_or(is_mine) then 'mine'
              when sum(n) >= max(cap) then case when bool_and(firm) then 'booked' else 'held' end
              else 'part' end,
         (coalesce(sum(n) filter (where not is_mine), 0))::int,
         (coalesce(sum(n) filter (where is_mine), 0))::int
    from live
   group by live.chamber_id, live.slot
$$;
grant execute on function public.kr_cold_map(uuid, date, integer) to anon, authenticated;

-- ───────────────────────── booking ─────────────────────────
-- p_places: ['<chamber id>:3B:50', …] — a place and how many of the farmer's
-- boxes go on it (no count: the whole place). Returns the new booking's id.
-- The farmer pays for their own boxes only, then pays the owner by UPI (the
-- boxes are held for 24 hours) and the owner confirms.
create or replace function public.kr_book_cold_places(p_listing uuid, p_places text[], p_start date, p_months integer, p_name text, p_phone text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  l public.rental_listings;
  c public.cold_chambers;
  item text;
  chamber uuid;
  place text;
  count_text text;
  n integer;
  room integer;
  boxes integer := 0;
  seen text[] := '{}';
  wanted jsonb := '[]'::jsonb;
  booking uuid;
  clash text;
begin
  if auth.uid() is null then raise exception 'Please sign in to book'; end if;
  if not public.kr_kyc_ok() then raise exception 'Verify your Aadhaar first (My details → Identity check), then book.'; end if;
  select * into l from public.rental_listings where id = p_listing;
  if not found or not l.active or l.kind <> 'cold_store' then raise exception 'This cold store is not taking bookings'; end if;
  if l.owner_id = auth.uid() then raise exception 'You cannot book your own cold store'; end if;
  if p_months is null or p_months not between 1 and 24 then raise exception 'Choose from 1 to 24 months'; end if;
  if p_start is null or p_start < current_date - 1 or p_start > current_date + 400 then raise exception 'Choose a start date from today'; end if;
  if coalesce(cardinality(p_places), 0) = 0 then raise exception 'Choose at least one place on the map'; end if;
  if cardinality(p_places) > 300 then raise exception 'Choose at most 300 places in one booking'; end if;

  -- One booking at a time per store, so a place can never be filled twice over.
  perform pg_advisory_xact_lock(hashtext('cold:' || p_listing::text));

  foreach item in array p_places loop
    chamber := nullif(split_part(item, ':', 1), '')::uuid;
    place := upper(split_part(item, ':', 2));
    count_text := split_part(item, ':', 3);
    select * into c from public.cold_chambers where id = chamber and listing_id = p_listing;
    if not found then raise exception 'That chamber is not part of this cold store'; end if;
    if not public.kr_cold_valid_slot(c, place) then raise exception 'Place % in % cannot be booked', place, c.name; end if;
    if (c.id::text || ':' || place) = any (seen) then raise exception 'Choose place % in % once', place, c.name; end if;
    seen := seen || (c.id::text || ':' || place);
    if count_text !~ '^[0-9]{0,4}$' then raise exception 'Choose how many boxes go on place % in %', place, c.name; end if;
    n := coalesce(nullif(count_text, '')::int, c.boxes_per_slot);
    if n < 1 or n > c.boxes_per_slot then
      raise exception 'Place % in % holds % boxes. Choose from 1 to % boxes for it.', place, c.name, c.boxes_per_slot, c.boxes_per_slot;
    end if;
    room := c.boxes_per_slot - public.kr_cold_used(c.id, place, public.kr_cold_period(p_start, p_months));
    if room <= 0 then
      raise exception 'Place % in % was just taken by someone else. Please choose another.', place, c.name;
    elsif n > room then
      raise exception 'Place % in % was just partly taken by someone else: room is left for % boxes. Please choose again.', place, c.name, room;
    end if;
    boxes := boxes + n;
    wanted := wanted || jsonb_build_object('chamber', c.id, 'slot', place, 'boxes', n);
  end loop;
  if boxes < l.min_units then
    raise exception 'This cold store takes at least % boxes in one booking', l.min_units;
  end if;

  perform set_config('kr.cold_slots', 'on', true);
  insert into public.rental_bookings (listing_id, renter_id, renter_name, renter_phone, units, duration, start_date, status)
  values (p_listing, auth.uid(), left(trim(p_name), 80), left(regexp_replace(p_phone, '\s', '', 'g'), 20), boxes, p_months, p_start, 'requested')
  returning id into booking;
  perform set_config('kr.cold_slots', 'off', true);

  insert into public.cold_slot_bookings (booking_id, chamber_id, slot, boxes)
  select booking, (w ->> 'chamber')::uuid, w ->> 'slot', (w ->> 'boxes')::int from jsonb_array_elements(wanted) w;

  clash := public.kr_cold_over(booking, false);
  if clash is not null then raise exception 'Place % was just taken by someone else. Please choose another.', clash; end if;
  return booking;
end $$;
revoke execute on function public.kr_book_cold_places(uuid, text[], date, integer, text, text) from public, anon;
grant execute on function public.kr_book_cold_places(uuid, text[], date, integer, text, text) to authenticated;

-- The older call books whole places: the same thing without counts (a place
-- named twice counts once, as before).
create or replace function public.kr_book_cold_slots(p_listing uuid, p_slots text[], p_start date, p_months integer, p_name text, p_phone text)
returns uuid
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from unnest(p_slots) x where split_part(x, ':', 3) <> '') then
    raise exception 'Choose how many boxes go on each place';
  end if;
  return public.kr_book_cold_places(
    p_listing,
    (select array_agg(distinct lower(split_part(x, ':', 1)) || ':' || upper(split_part(x, ':', 2))) from unnest(p_slots) x),
    p_start, p_months, p_name, p_phone);
end $$;
revoke execute on function public.kr_book_cold_slots(uuid, text[], date, integer, text, text) from public, anon;
grant execute on function public.kr_book_cold_slots(uuid, text[], date, integer, text, text) to authenticated;

-- renter: pay, cancel · owner: confirm (holds the space), reject, complete (frees it).
-- Bookings by place: paying after the 24-hour hold, and confirming, check that
-- no place would hold more boxes than it can for those months; the store's
-- vacancy is counted from the map instead of by hand.
create or replace function public.kr_booking_action(p_booking uuid, p_action text, p_ref text default null, p_note text default null)
returns public.rental_bookings language plpgsql security definer set search_path = public as $$
declare b public.rental_bookings; l public.rental_listings; by_place boolean; clash text;
begin
  select * into b from public.rental_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  select * into l from public.rental_listings where id = b.listing_id for update;
  by_place := exists (select 1 from public.cold_slot_bookings where booking_id = b.id);
  if by_place then perform pg_advisory_xact_lock(hashtext('cold:' || l.id::text)); end if;
  if p_action = 'pay' then
    if b.renter_id <> auth.uid() then raise exception 'Not your booking'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking can no longer be paid'; end if;
    if p_ref is null or p_ref !~ '^[A-Za-z0-9]{6,30}$' then raise exception 'Enter the 12-digit UPI reference (UTR) from your payment app'; end if;
    if by_place and b.status = 'requested' and b.created_at <= now() - interval '24 hours' then
      clash := public.kr_cold_clash(b.id);
      if clash is not null then
        raise exception 'Your 24-hour hold ended and % has been booked by someone else. Cancel this booking and choose another place. (If you already paid, ask the owner for the money back.)', clash;
      end if;
    end if;
    update public.rental_bookings set status = 'paid', payment_ref = p_ref where id = p_booking returning * into b;
  elsif p_action = 'cancel' then
    if b.renter_id <> auth.uid() then raise exception 'Not your booking'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'Only bookings not yet confirmed can be cancelled'; end if;
    update public.rental_bookings set status = 'cancelled' where id = p_booking returning * into b;
  elsif p_action = 'confirm' then
    if b.owner_id <> auth.uid() then raise exception 'Only the owner can confirm'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking is already %', b.status; end if;
    if by_place then
      -- Other farmers' paid or confirmed boxes on the same places and months.
      clash := public.kr_cold_over(b.id, true);
      if clash is not null then raise exception '% is already booked for those months. Decline this booking.', clash; end if;
    else
      if l.available < b.units then raise exception 'Not enough space left: % available', l.available; end if;
      update public.rental_listings set available = available - b.units where id = l.id;
    end if;
    update public.rental_bookings set status = 'confirmed', owner_note = left(p_note, 300) where id = p_booking returning * into b;
  elsif p_action = 'reject' then
    if b.owner_id <> auth.uid() then raise exception 'Only the owner can reject'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking is already %', b.status; end if;
    update public.rental_bookings set status = 'rejected', owner_note = left(p_note, 300) where id = p_booking returning * into b;
  elsif p_action = 'complete' then
    if b.owner_id <> auth.uid() then raise exception 'Only the owner can close a booking'; end if;
    if b.status <> 'confirmed' then raise exception 'Only confirmed bookings can be completed'; end if;
    if not by_place then update public.rental_listings set available = least(capacity, available + b.units) where id = l.id; end if;
    update public.rental_bookings set status = 'completed' where id = p_booking returning * into b;
  else
    raise exception 'Unknown action';
  end if;
  if by_place then perform public.kr_cold_recount(l.id); end if;
  return b;
end $$;

-- Every store with a map: count again with the boxes on each place.
do $$ begin
  perform public.kr_cold_recount(l.id) from public.rental_listings l
   where exists (select 1 from public.cold_chambers c where c.listing_id = l.id);
end $$;

-- ════════ 20261023000000_cold_store_directory.sql ════════
-- KashRoot: the directory of ALL cold stores — not only those on KashRoot.
--   cold_store_directory  real cold stores and CA stores in Jammu & Kashmir,
--                         each saying where it comes from (e.g. the National
--                         Horticulture Board's cold storage database, a MoFPI
--                         list, the owner). Everyone can read it; only an
--                         admin adds, imports or removes entries.
-- The KashRoot server also reads the official NHB list and OpenStreetMap
-- live (api/cold-stores); this table keeps what the admin has imported or
-- checked, so the directory never depends on one website being up.
-- Stores listed on KashRoot (rental_listings) are shown with it, bookable.
-- Run after 20261022000000_cold_shared_places.sql. Safe to run again.

create table if not exists public.cold_store_directory (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(trim(name)) between 2 and 120),
  district    text check (char_length(district) <= 60),
  place       text check (char_length(place) <= 160),
  state       text not null default 'Jammu & Kashmir' check (char_length(state) between 2 and 60),
  capacity_mt integer check (capacity_mt is null or capacity_mt between 1 and 1000000),
  kind        text check (kind is null or kind in ('ca', 'cold', 'multi')),
  phone       text check (phone is null or char_length(phone) between 6 and 20),
  lat         double precision check (lat is null or lat between -90 and 90),
  lon         double precision check (lon is null or lon between -180 and 180),
  source      text not null check (char_length(trim(source)) between 2 and 200),
  source_url  text check (source_url is null or (source_url ~ '^https?://' and char_length(source_url) <= 500)),
  added_by    uuid default auth.uid() references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
-- One entry per store: the same name in the same district is the same store.
create unique index if not exists cold_store_directory_store on public.cold_store_directory (lower(trim(name)), lower(coalesce(trim(district), '')));
create index if not exists cold_store_directory_district on public.cold_store_directory (district);
alter table public.cold_store_directory enable row level security;
drop trigger if exists cold_store_directory_touch on public.cold_store_directory;
create trigger cold_store_directory_touch before update on public.cold_store_directory for each row execute function public.kr_touch();

revoke all on public.cold_store_directory from anon, authenticated;
grant select on public.cold_store_directory to anon, authenticated;
grant insert, update, delete on public.cold_store_directory to authenticated;

drop policy if exists cold_store_directory_read on public.cold_store_directory;
create policy cold_store_directory_read on public.cold_store_directory for select to anon, authenticated using (true);
drop policy if exists cold_store_directory_admin on public.cold_store_directory;
create policy cold_store_directory_admin on public.cold_store_directory for all to authenticated
  using (public.kr_has_role('ADMIN')) with check (public.kr_has_role('ADMIN'));

-- Admin: import many entries at once (e.g. the NHB file). Stores already in
-- the directory (same name and district) are left as they are. Returns how
-- many were added.
create or replace function public.kr_directory_import(p_rows jsonb, p_source text, p_source_url text default null)
returns integer
language plpgsql security definer set search_path = public as $$
declare added integer;
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can import cold stores'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'Nothing to import'; end if;
  if jsonb_array_length(p_rows) > 5000 then raise exception 'Import at most 5,000 cold stores at a time'; end if;
  if char_length(trim(coalesce(p_source, ''))) < 2 then raise exception 'Say where the list comes from'; end if;
  with rows as (
    select left(trim(r ->> 'name'), 120) as name,
           nullif(left(trim(r ->> 'district'), 60), '') as district,
           nullif(left(trim(r ->> 'place'), 160), '') as place,
           coalesce(nullif(left(trim(r ->> 'state'), 60), ''), 'Jammu & Kashmir') as state,
           case when (r ->> 'capacity_mt') ~ '^[0-9]{1,7}$' and (r ->> 'capacity_mt')::int between 1 and 1000000 then (r ->> 'capacity_mt')::int end as capacity_mt,
           case when r ->> 'kind' in ('ca', 'cold', 'multi') then r ->> 'kind' end as kind,
           case when char_length(regexp_replace(coalesce(r ->> 'phone', ''), '\s', '', 'g')) between 6 and 20 then regexp_replace(r ->> 'phone', '\s', '', 'g') end as phone,
           case when (r ->> 'lat') ~ '^-?[0-9]+(\.[0-9]+)?$' and (r ->> 'lat')::float8 between -90 and 90 then (r ->> 'lat')::float8 end as lat,
           case when (r ->> 'lon') ~ '^-?[0-9]+(\.[0-9]+)?$' and (r ->> 'lon')::float8 between -180 and 180 then (r ->> 'lon')::float8 end as lon
      from jsonb_array_elements(p_rows) r
     where char_length(trim(coalesce(r ->> 'name', ''))) between 2 and 120
  ), ins as (
    insert into public.cold_store_directory (name, district, place, state, capacity_mt, kind, phone, lat, lon, source, source_url)
    select distinct on (lower(name), lower(coalesce(district, ''))) name, district, place, state, capacity_mt, kind, phone, lat, lon,
           left(trim(p_source), 200), case when p_source_url ~ '^https?://' then left(p_source_url, 500) end
      from rows
    on conflict do nothing
    returning 1
  )
  select count(*) into added from ins;
  return added;
end $$;
revoke execute on function public.kr_directory_import(jsonb, text, text) from public, anon;
grant execute on function public.kr_directory_import(jsonb, text, text) to authenticated;

-- ════════ 20261024000000_cold_store_suggestions.sql ════════
-- KashRoot: farmers, owners and helpers can suggest a cold store that is
-- missing from the directory (e.g. a CA store in Lassipora the official list
-- does not have). A suggestion waits ("pending") until the KashRoot admin
-- checks it; only then does everyone see it. The person who suggested it
-- sees their own suggestion while it waits.
-- Run after 20261023000000_cold_store_directory.sql. Safe to run again.

alter table public.cold_store_directory add column if not exists status text not null default 'approved';
alter table public.cold_store_directory drop constraint if exists cold_store_directory_status_check;
alter table public.cold_store_directory add constraint cold_store_directory_status_check check (status in ('approved', 'pending'));
create index if not exists cold_store_directory_pending on public.cold_store_directory (created_at) where status = 'pending';

-- Everyone reads checked entries; the admin and the person who suggested an entry also see it while it waits.
drop policy if exists cold_store_directory_read on public.cold_store_directory;
create policy cold_store_directory_read on public.cold_store_directory for select to anon, authenticated
  using (status = 'approved' or added_by = auth.uid() or public.kr_has_role('ADMIN'));

-- Anyone signed in may suggest one (it waits for the admin).
drop policy if exists cold_store_directory_suggest on public.cold_store_directory;
create policy cold_store_directory_suggest on public.cold_store_directory for insert to authenticated
  with check (status = 'pending' and added_by = auth.uid());

-- Suggestions: a plain source line, and at most 20 a day per person.
create or replace function public.kr_cold_suggestion_before() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'pending' and not public.kr_has_role('ADMIN') then
    if (select count(*) from public.cold_store_directory
         where added_by = auth.uid() and status = 'pending' and created_at > now() - interval '1 day') >= 20 then
      raise exception 'Thank you — that is enough suggestions for today. Please send more tomorrow.';
    end if;
    new.source := 'Suggested by a KashRoot user';
    new.source_url := null;
    new.lat := null;
    new.lon := null;
  end if;
  return new;
end $$;
drop trigger if exists cold_store_directory_suggestion on public.cold_store_directory;
create trigger cold_store_directory_suggestion before insert on public.cold_store_directory for each row execute function public.kr_cold_suggestion_before();

-- ════════ 20261025000000_cold_store_details.sql ════════
-- KashRoot: cold stores described in full by their owners (the owner wizard,
-- components/rental/owner and lib/coldStore).
--   rental_listings  + manager_name, manager_phone (10 digits), state (default
--                      Jammu & Kashmir), area (area / village), building:
--                      {unit: 'ft' | 'm', length, width, height,
--                       door: {wall: 'front' | 'back' | 'left' | 'right',
--                              from, width, height}}
--                      in metres; length runs along the front, width from the
--                      front to the back; the door's `from` is from the left
--                      corner of its wall as you stand outside facing it.
--   cold_chambers    + chamber_no, floor (1 = lowest), storage ('bins',
--                      'crates', or 'boxes' for stores set up before),
--                      unit_kg (kg in one bin / crate), capacity_mt (what the
--                      owner says the whole chamber holds), rate (rupees per
--                      bin / crate per month; null = the store's rate).
--                      Each floor of a chamber is its own row ("Chamber 1 ·
--                      Floor 2"), so booking, holds and the map work as
--                      before: one place = one stack, boxes_per_slot = bins /
--                      crates in it. A floor may now have up to 99 rows.
--   kr_save_cold_chambers(listing, rows)  the owner saves all the wizard's
--                      chambers of a store at once: new floors added, changed
--                      ones changed in place, removed ones deleted — refused
--                      (nothing saved) when a farmer has booked a place that
--                      would go or shrink. Older chambers are left alone.
--   A booking by place costs each chamber's own rate (else the store's):
--   boxes × rate × months, worked out here, never in the browser.
-- Run after 20261024000000_cold_store_suggestions.sql. Safe to run again.

-- ───────────────────────── the store ─────────────────────────
alter table public.rental_listings add column if not exists manager_name text;
alter table public.rental_listings add column if not exists manager_phone text;
alter table public.rental_listings add column if not exists state text not null default 'Jammu & Kashmir';
alter table public.rental_listings add column if not exists area text;
alter table public.rental_listings add column if not exists building jsonb;

alter table public.rental_listings drop constraint if exists rental_listings_manager_name_check;
alter table public.rental_listings add constraint rental_listings_manager_name_check check (manager_name is null or char_length(manager_name) <= 80);
alter table public.rental_listings drop constraint if exists rental_listings_manager_phone_check;
alter table public.rental_listings add constraint rental_listings_manager_phone_check check (manager_phone is null or manager_phone ~ '^[6-9][0-9]{9}$');
alter table public.rental_listings drop constraint if exists rental_listings_state_check;
alter table public.rental_listings add constraint rental_listings_state_check check (char_length(state) between 2 and 60);
alter table public.rental_listings drop constraint if exists rental_listings_area_check;
alter table public.rental_listings add constraint rental_listings_area_check check (area is null or char_length(area) <= 80);
alter table public.rental_listings drop constraint if exists rental_listings_building_check;
alter table public.rental_listings add constraint rental_listings_building_check
  check (building is null or (jsonb_typeof(building) = 'object' and pg_column_size(building) < 2000));

-- ───────────────────────── chambers and their floors ─────────────────────────
alter table public.cold_chambers add column if not exists chamber_no integer;
alter table public.cold_chambers add column if not exists floor integer not null default 1;
alter table public.cold_chambers add column if not exists storage text not null default 'boxes';
alter table public.cold_chambers add column if not exists unit_kg numeric(10, 2);
alter table public.cold_chambers add column if not exists capacity_mt numeric(12, 3);
alter table public.cold_chambers add column if not exists rate numeric(12, 2);

alter table public.cold_chambers drop constraint if exists cold_chambers_chamber_no_check;
alter table public.cold_chambers add constraint cold_chambers_chamber_no_check check (chamber_no is null or chamber_no between 1 and 999);
alter table public.cold_chambers drop constraint if exists cold_chambers_floor_check;
alter table public.cold_chambers add constraint cold_chambers_floor_check check (floor between 1 and 10);
alter table public.cold_chambers drop constraint if exists cold_chambers_storage_check;
alter table public.cold_chambers add constraint cold_chambers_storage_check check (storage in ('bins', 'crates', 'boxes'));
alter table public.cold_chambers drop constraint if exists cold_chambers_unit_kg_check;
alter table public.cold_chambers add constraint cold_chambers_unit_kg_check check (unit_kg is null or (unit_kg > 0 and unit_kg <= 5000));
alter table public.cold_chambers drop constraint if exists cold_chambers_capacity_mt_check;
alter table public.cold_chambers add constraint cold_chambers_capacity_mt_check check (capacity_mt is null or (capacity_mt > 0 and capacity_mt <= 1000000));
alter table public.cold_chambers drop constraint if exists cold_chambers_rate_check;
alter table public.cold_chambers add constraint cold_chambers_rate_check check (rate is null or (rate >= 0 and rate <= 100000));
-- A floor of a big chamber may need more rows than the old map's 60 (place codes allow 1–99).
alter table public.cold_chambers drop constraint if exists cold_chambers_rows_check;
alter table public.cold_chambers add constraint cold_chambers_rows_check check (rows between 1 and 99);
alter table public.cold_chambers drop constraint if exists cold_chambers_blocked_check;
alter table public.cold_chambers add constraint cold_chambers_blocked_check check (cardinality(blocked) <= 2574);
-- One row per floor of each numbered chamber.
create unique index if not exists cold_chambers_floor on public.cold_chambers (listing_id, chamber_no, floor) where chamber_no is not null;

-- ───────────────────────── saving a store's chambers ─────────────────────────
-- p_rows: [{chamber_no, floor, name, position, rows, cols, boxes_per_slot,
-- blocked, storage, unit_kg, capacity_mt, rate, size}, …] — every floor of
-- every wizard chamber the store should have (lib/coldStore storeModel).
create or replace function public.kr_save_cold_chambers(p_listing uuid, p_rows jsonb)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  l public.rental_listings;
  r jsonb;
  keep text[] := '{}';
  found_id uuid;
  n integer := 0;
  lowest numeric;
begin
  if auth.uid() is null then raise exception 'Please sign in again to save your cold store'; end if;
  select * into l from public.rental_listings where id = p_listing;
  if not found or l.owner_id is distinct from auth.uid() then raise exception 'This is not your cold store'; end if;
  if l.kind <> 'cold_store' then raise exception 'Chambers belong to a cold store'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'Nothing to save'; end if;
  if jsonb_array_length(p_rows) > 100 then
    raise exception 'A cold store on KashRoot can have at most 100 chamber floors (chambers × floors). Use fewer chambers or floors.';
  end if;

  -- The same lock as booking, so nobody books a place while it changes.
  perform pg_advisory_xact_lock(hashtext('cold:' || p_listing::text));

  for r in select * from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(r) <> 'object' or coalesce(r ->> 'chamber_no', '') !~ '^[0-9]{1,3}$' or coalesce(r ->> 'floor', '') !~ '^[0-9]{1,2}$' then
      raise exception 'Each chamber needs a number (1 to 999) and a floor (1 to 10)';
    end if;
    if coalesce(r ->> 'storage', '') not in ('bins', 'crates') then raise exception 'Each chamber holds bins or crates'; end if;
    keep := keep || ((r ->> 'chamber_no')::int || ':' || (r ->> 'floor')::int);
  end loop;
  if cardinality(keep) <> (select count(distinct k) from unnest(keep) k) then
    raise exception 'Two chambers have the same number. Give each chamber its own number.';
  end if;

  -- Floors no longer there go first (the chamber trigger refuses a booked one).
  delete from public.cold_chambers c
   where c.listing_id = p_listing and c.chamber_no is not null
     and not ((c.chamber_no || ':' || c.floor) = any (keep));

  -- Then every floor: changed in place, or added.
  for r in select * from jsonb_array_elements(p_rows) loop
    update public.cold_chambers c set
      name = r ->> 'name',
      position = (r ->> 'position')::int,
      rows = (r ->> 'rows')::int,
      cols = (r ->> 'cols')::int,
      boxes_per_slot = (r ->> 'boxes_per_slot')::int,
      blocked = coalesce((select array_agg(b) from jsonb_array_elements_text(coalesce(r -> 'blocked', '[]'::jsonb)) b), '{}'),
      storage = r ->> 'storage',
      unit_kg = (r ->> 'unit_kg')::numeric,
      capacity_mt = (r ->> 'capacity_mt')::numeric,
      rate = (r ->> 'rate')::numeric,
      size = r -> 'size'
     where c.listing_id = p_listing and c.chamber_no = (r ->> 'chamber_no')::int and c.floor = (r ->> 'floor')::int
     returning c.id into found_id;
    if found_id is null then
      insert into public.cold_chambers (listing_id, chamber_no, floor, name, position, rows, cols, boxes_per_slot, blocked, storage, unit_kg, capacity_mt, rate, size)
      values (
        p_listing, (r ->> 'chamber_no')::int, (r ->> 'floor')::int, r ->> 'name', (r ->> 'position')::int, (r ->> 'rows')::int, (r ->> 'cols')::int,
        (r ->> 'boxes_per_slot')::int,
        coalesce((select array_agg(b) from jsonb_array_elements_text(coalesce(r -> 'blocked', '[]'::jsonb)) b), '{}'),
        r ->> 'storage', (r ->> 'unit_kg')::numeric, (r ->> 'capacity_mt')::numeric, (r ->> 'rate')::numeric, r -> 'size'
      );
    end if;
    n := n + 1;
  end loop;

  -- The store's own rate (shown as "from ₹…"): the lowest chamber rate, unless
  -- older chambers (which use the store's rate) are still there.
  if not exists (select 1 from public.cold_chambers where listing_id = p_listing and chamber_no is null) then
    select min(rate) into lowest from public.cold_chambers where listing_id = p_listing and rate is not null;
    if lowest is not null then update public.rental_listings set rate = lowest where id = p_listing; end if;
  end if;
  return n;
end $$;
revoke execute on function public.kr_save_cold_chambers(uuid, jsonb) from public, anon;
grant execute on function public.kr_save_cold_chambers(uuid, jsonb) to authenticated;

-- ───────────────────────── what a booking costs ─────────────────────────
-- Once a booking's places are in: its boxes on each place × that chamber's
-- rate (else the store's) × months. Same as before for stores without
-- chamber rates.
create or replace function public.kr_cold_booking_amount() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.rental_bookings b
     set amount = round(b.duration * coalesce((
           select sum(coalesce(s.boxes, c.boxes_per_slot) * coalesce(c.rate, l.rate))
             from public.cold_slot_bookings s
             join public.cold_chambers c on c.id = s.chamber_id
             join public.rental_listings l on l.id = c.listing_id
            where s.booking_id = b.id), 0), 2)
   where b.id in (select distinct a.booking_id from added a);
  return null;
end $$;
revoke execute on function public.kr_cold_booking_amount() from public, anon, authenticated;
drop trigger if exists cold_slot_bookings_amount on public.cold_slot_bookings;
create trigger cold_slot_bookings_amount after insert on public.cold_slot_bookings
  referencing new table as added for each statement execute function public.kr_cold_booking_amount();

-- ════════ 20261025100000_cold_booking_pay.sql ════════
-- KashRoot: booking bins and crates in a cold store, paying the owner
-- directly, and the receipt the farmer shows at the store
-- (components/rental/ColdBooking, components/rental/receipt,
-- app/(dashboards)/rental/receipt/[id]).
--   rental_bookings     + paid_at (when the farmer said they paid and gave the
--                         payment reference), confirmed_at (when the owner
--                         pressed "Money received"), paid_to (whom the farmer
--                         was asked to pay at that moment: name, UPI ID, last 4
--                         digits of the account, IFSC, bank). Written only by
--                         the database.
--   cold_slot_bookings  + rate: the rupees a month for one bin / crate / box on
--                         that place when it was booked (the chamber's own
--                         rate, else the store's), so a receipt keeps the
--                         price even if the owner changes the rent later.
--   kr_book_cold_places   as before (24-hour hold, one booking at a time, a
--                         place never over full), but it speaks of bins,
--                         crates or boxes as each chamber holds them, names a
--                         place in words ("Chamber 1 · Floor 2 · Row 3, stack
--                         2"), and keeps each place's rate. The price is
--                         worked out here: bins on each place × that rate ×
--                         months (kr_cold_booking_amount).
--   kr_cold_free_now(stores)  per chamber floor: bins / crates free today.
--   kr_cold_receipt(booking)  everything the receipt shows — only to the farmer
--                         who booked and to the store's owner.
-- KashRoot never holds money: these only record what the farmer says they
-- paid directly to the owner, and what the owner confirmed.
-- Run after 20261025000000_cold_store_details.sql. Safe to run again.

-- ───────────────────────── words ─────────────────────────
-- "bin" / "bins", "crate" / "crates", "box" / "boxes".
create or replace function public.kr_cold_word(p_storage text, p_n integer) returns text
language sql immutable as $$
  select case coalesce(p_storage, 'boxes')
           when 'bins' then case when p_n = 1 then 'bin' else 'bins' end
           when 'crates' then case when p_n = 1 then 'crate' else 'crates' end
           else case when p_n = 1 then 'box' else 'boxes' end
         end
$$;

-- "Chamber 1 · Floor 2" + "3B" → "Chamber 1 · Floor 2 · Row 3, stack 2".
create or replace function public.kr_cold_place_name(p_chamber text, p_slot text) returns text
language sql immutable as $$
  select p_chamber || ' · Row ' || coalesce(substring(p_slot from '^[0-9]+'), '?') || ', stack ' || (ascii(right(p_slot, 1)) - 64)
$$;

-- ───────────────────────── what a booking records ─────────────────────────
alter table public.rental_bookings add column if not exists paid_at timestamptz;
alter table public.rental_bookings add column if not exists confirmed_at timestamptz;
alter table public.rental_bookings add column if not exists paid_to jsonb;
alter table public.cold_slot_bookings add column if not exists rate numeric(12, 2);
alter table public.cold_slot_bookings drop constraint if exists cold_slot_bookings_rate_check;
alter table public.cold_slot_bookings add constraint cold_slot_bookings_rate_check check (rate is null or rate >= 0);

-- Only the database writes when a booking was paid and confirmed, and whom
-- the farmer paid (the owner's payment details at that moment).
create or replace function public.kr_booking_stamps() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.paid_at := null;
    new.confirmed_at := null;
    new.paid_to := null;
  else
    new.paid_at := old.paid_at;
    new.confirmed_at := old.confirmed_at;
    new.paid_to := old.paid_to;
  end if;
  if new.status = 'paid' and new.payment_ref is not null
     and (tg_op = 'INSERT' or old.status is distinct from 'paid' or old.payment_ref is distinct from new.payment_ref) then
    new.paid_at := now();
    new.paid_to := (
      select jsonb_build_object('name', a.account_name, 'upi', a.upi_id, 'account_end', right(a.account_number, 4), 'ifsc', a.ifsc, 'bank', a.bank_name)
        from public.payout_accounts a where a.user_id = new.owner_id
    );
  end if;
  if new.status = 'confirmed' and (tg_op = 'INSERT' or old.status is distinct from 'confirmed') then
    new.confirmed_at := now();
  end if;
  return new;
end $$;
revoke execute on function public.kr_booking_stamps() from public, anon, authenticated;
-- Runs after rental_bookings_before (which sets the owner) — triggers go in name order.
drop trigger if exists rental_bookings_stamps on public.rental_bookings;
create trigger rental_bookings_stamps before insert or update on public.rental_bookings
  for each row execute function public.kr_booking_stamps();

-- ───────────────────────── places in words ─────────────────────────
-- The first place of a booking that would hold more than it can (as before),
-- named in words for the farmer.
create or replace function public.kr_cold_over(p_booking uuid, p_firm boolean default false) returns text
language sql stable security definer set search_path = public as $$
  select public.kr_cold_place_name(c.name, s.slot)
    from public.cold_slot_bookings s
    join public.rental_bookings me on me.id = s.booking_id
    join public.cold_chambers c on c.id = s.chamber_id
   where s.booking_id = p_booking
     and coalesce(s.boxes, c.boxes_per_slot)
       + public.kr_cold_used(s.chamber_id, s.slot, public.kr_cold_period(me.start_date, me.duration), p_booking, p_firm) > c.boxes_per_slot
   limit 1
$$;
revoke execute on function public.kr_cold_over(uuid, boolean) from public, anon, authenticated;

-- ───────────────────────── booking ─────────────────────────
-- p_places: ['<chamber id>:3B:50', …] — a place and how many of the farmer's
-- bins / crates / boxes go on it (no count: the whole place). Returns the new
-- booking's id. The places are held for 24 hours while the farmer pays the
-- owner directly; the owner confirms when the money arrives.
create or replace function public.kr_book_cold_places(p_listing uuid, p_places text[], p_start date, p_months integer, p_name text, p_phone text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  l public.rental_listings;
  c public.cold_chambers;
  item text;
  chamber_text text;
  place text;
  here text;
  count_text text;
  n integer;
  room integer;
  boxes integer := 0;
  seen text[] := '{}';
  kinds text[] := '{}';
  wanted jsonb := '[]'::jsonb;
  booking uuid;
  clash text;
begin
  if auth.uid() is null then raise exception 'Please sign in to book'; end if;
  if not public.kr_kyc_ok() then raise exception 'Verify your Aadhaar first (My details → Identity check), then book.'; end if;
  select * into l from public.rental_listings where id = p_listing;
  if not found or not l.active or l.kind <> 'cold_store' then raise exception 'This cold store is not taking bookings'; end if;
  if l.owner_id = auth.uid() then raise exception 'You cannot book your own cold store'; end if;
  if p_months is null or p_months not between 1 and 24 then raise exception 'Choose from 1 to 24 months'; end if;
  if p_start is null or p_start < current_date - 1 or p_start > current_date + 400 then raise exception 'Choose a start date from today'; end if;
  if coalesce(cardinality(p_places), 0) = 0 then raise exception 'Choose at least one place on the map'; end if;
  if cardinality(p_places) > 300 then raise exception 'Choose at most 300 places in one booking'; end if;

  -- One booking at a time per store, so a place can never be filled twice over.
  perform pg_advisory_xact_lock(hashtext('cold:' || p_listing::text));

  foreach item in array p_places loop
    chamber_text := split_part(item, ':', 1);
    place := upper(split_part(item, ':', 2));
    count_text := split_part(item, ':', 3);
    if chamber_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'That chamber is not part of this cold store. Close the window, open the store again and choose again.';
    end if;
    select * into c from public.cold_chambers where id = chamber_text::uuid and listing_id = p_listing;
    if not found then raise exception 'That chamber is not part of this cold store. Close the window, open the store again and choose again.'; end if;
    here := public.kr_cold_place_name(c.name, place);
    if not public.kr_cold_valid_slot(c, place) then raise exception '% cannot be booked. Please choose another place.', here; end if;
    if (c.id::text || ':' || place) = any (seen) then raise exception '% is chosen twice. Choose each place once.', here; end if;
    seen := seen || (c.id::text || ':' || place);
    if count_text !~ '^[0-9]{0,4}$' then raise exception 'Choose how many % go on %', public.kr_cold_word(c.storage, 2), here; end if;
    n := coalesce(nullif(count_text, '')::int, c.boxes_per_slot);
    if n < 1 or n > c.boxes_per_slot then
      raise exception '% holds % %. Choose from 1 to % for it.', here, c.boxes_per_slot, public.kr_cold_word(c.storage, c.boxes_per_slot), c.boxes_per_slot;
    end if;
    room := c.boxes_per_slot - public.kr_cold_used(c.id, place, public.kr_cold_period(p_start, p_months));
    if room <= 0 then
      raise exception '% was just taken by someone else. Please choose another place.', here;
    elsif n > room then
      raise exception '% was just partly taken by someone else: room is left for % %. Please choose again.', here, room, public.kr_cold_word(c.storage, room);
    end if;
    boxes := boxes + n;
    if not (c.storage = any (kinds)) then kinds := kinds || c.storage; end if;
    wanted := wanted || jsonb_build_object('chamber', c.id, 'slot', place, 'boxes', n, 'rate', coalesce(c.rate, l.rate));
  end loop;
  if boxes < l.min_units then
    raise exception 'This cold store takes at least % % in one booking', l.min_units,
      case when cardinality(kinds) = 1 then public.kr_cold_word(kinds[1], l.min_units) else 'bins or crates' end;
  end if;

  perform set_config('kr.cold_slots', 'on', true);
  insert into public.rental_bookings (listing_id, renter_id, renter_name, renter_phone, units, duration, start_date, status)
  values (p_listing, auth.uid(), left(trim(p_name), 80), left(regexp_replace(p_phone, '\s', '', 'g'), 20), boxes, p_months, p_start, 'requested')
  returning id into booking;
  perform set_config('kr.cold_slots', 'off', true);

  -- The price is set by cold_slot_bookings_amount once the places are in.
  insert into public.cold_slot_bookings (booking_id, chamber_id, slot, boxes, rate)
  select booking, (w ->> 'chamber')::uuid, w ->> 'slot', (w ->> 'boxes')::int, (w ->> 'rate')::numeric from jsonb_array_elements(wanted) w;

  clash := public.kr_cold_over(booking, false);
  if clash is not null then raise exception '% was just taken by someone else. Please choose another place.', clash; end if;
  return booking;
end $$;
revoke execute on function public.kr_book_cold_places(uuid, text[], date, integer, text, text) from public, anon;
grant execute on function public.kr_book_cold_places(uuid, text[], date, integer, text, text) to authenticated;

-- What a booking costs, once its places are in: the bins on each place × the
-- rate kept on that place (the chamber's own, else the store's) × months.
create or replace function public.kr_cold_booking_amount() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.rental_bookings b
     set amount = round(b.duration * coalesce((
           select sum(coalesce(s.boxes, c.boxes_per_slot) * coalesce(s.rate, c.rate, l.rate))
             from public.cold_slot_bookings s
             join public.cold_chambers c on c.id = s.chamber_id
             join public.rental_listings l on l.id = c.listing_id
            where s.booking_id = b.id), 0), 2)
   where b.id in (select distinct a.booking_id from added a);
  return null;
end $$;
revoke execute on function public.kr_cold_booking_amount() from public, anon, authenticated;
drop trigger if exists cold_slot_bookings_amount on public.cold_slot_bookings;
create trigger cold_slot_bookings_amount after insert on public.cold_slot_bookings
  referencing new table as added for each statement execute function public.kr_cold_booking_amount();

-- ───────────────────────── free now ─────────────────────────
-- For the store cards: bins / crates / boxes still free today on each chamber
-- floor (places held for payment count as taken). Never says who.
create or replace function public.kr_cold_free_now(p_listings uuid[])
returns table (chamber_id uuid, free integer)
language sql stable security definer set search_path = public as $$
  select c.id,
         greatest(0, (c.rows * c.cols - cardinality(c.blocked)) * c.boxes_per_slot - coalesce((
           select sum(coalesce(s.boxes, c.boxes_per_slot))
             from public.cold_slot_bookings s
             join public.rental_bookings b on b.id = s.booking_id
            where s.chamber_id = c.id
              and public.kr_cold_holds(b.status, b.created_at)
              and public.kr_cold_period(b.start_date, b.duration) @> current_date), 0))::int
    from public.cold_chambers c
    join public.rental_listings l on l.id = c.listing_id
   where c.listing_id = any ((coalesce(p_listings, '{}'::uuid[]))[1:200])
     and (l.active or l.owner_id = auth.uid())
$$;
revoke execute on function public.kr_cold_free_now(uuid[]) from public;
grant execute on function public.kr_cold_free_now(uuid[]) to anon, authenticated;

-- ───────────────────────── the receipt ─────────────────────────
-- Everything the receipt shows, as JSON — only for the farmer who booked
-- ('farmer') and the store's owner ('owner'); anyone else gets null.
create or replace function public.kr_cold_receipt(p_booking uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  b public.rental_bookings;
  l public.rental_listings;
  viewer text;
begin
  if auth.uid() is null or p_booking is null then return null; end if;
  select * into b from public.rental_bookings where id = p_booking;
  if not found then return null; end if;
  viewer := case when b.renter_id = auth.uid() then 'farmer' when b.owner_id = auth.uid() then 'owner' end;
  if viewer is null then return null; end if;
  select * into l from public.rental_listings where id = b.listing_id;
  return jsonb_build_object(
    'viewer', viewer,
    'booking', jsonb_build_object(
      'id', b.id, 'status', b.status, 'units', b.units, 'months', b.duration, 'start', b.start_date, 'amount', b.amount,
      'payment_ref', b.payment_ref, 'created_at', b.created_at, 'paid_at', b.paid_at, 'confirmed_at', b.confirmed_at,
      'paid_to', b.paid_to, 'farmer_name', b.renter_name, 'farmer_phone', b.renter_phone, 'owner_note', b.owner_note),
    'store', jsonb_build_object(
      'title', l.title, 'owner_name', l.owner_name, 'phone', l.phone, 'manager_name', l.manager_name, 'manager_phone', l.manager_phone,
      'address', l.address, 'area', l.area, 'district', l.district, 'state', l.state, 'rate', l.rate, 'unit', l.unit),
    'places', coalesce((
      select jsonb_agg(jsonb_build_object(
               'chamber_id', c.id, 'name', c.name, 'chamber_no', c.chamber_no, 'floor', c.floor, 'position', c.position,
               'storage', c.storage, 'boxes_per_slot', c.boxes_per_slot, 'slot', s.slot,
               'boxes', coalesce(s.boxes, c.boxes_per_slot), 'rate', coalesce(s.rate, c.rate, l.rate), 'rate_kept', s.rate is not null)
             order by c.position, c.name, s.slot)
        from public.cold_slot_bookings s
        join public.cold_chambers c on c.id = s.chamber_id
       where s.booking_id = b.id), '[]'::jsonb)
  );
end $$;
revoke execute on function public.kr_cold_receipt(uuid) from public, anon;
grant execute on function public.kr_cold_receipt(uuid) to authenticated;

-- ════════ 20261026000000_shop_orders.sql ════════
-- Kissan Tools shop: farm tools and inputs with up to three photos, and
-- pay-first orders with shipping and live delivery tracking.
--
--   * market_listings.photos: up to three photos (data URLs). The old single
--     photo column stays and always holds the first photo, so older pages and
--     older rows keep working.
--   * market_orders, pay_first (Kissan Tools only — Price Comparison and the
--     Buyer portal stay pay-after-delivery). One checkout to one seller is one
--     basket: each product line is a row with the same basket id, and every
--     step moves the whole basket:
--       placed → seller accepts (stock checked and reserved; needs the
--       seller's payout details) → buyer pays the seller directly by UPI or
--       bank and enters the reference (payment_state 'paid') → seller
--       confirms the money arrived ('received') → seller ships (vehicle or
--       courier, driver) and the vehicle's position comes from the seller's
--       phone or the driver's tracking link → buyer presses "I received it"
--       (completed). KashRoot never holds the money.
--   * market_order_drivers: the driver's tracking-link token per basket. No
--     direct access: only the functions below read or use it.
--   * market_listings.photo_at: when the photos last changed, so a list that
--     refreshes often fetches a photo again only when it is new.
--   * market_orders.seller_name / seller_phone / seller_district: who sells
--     it, copied when the order is made, so the buyer keeps the name and the
--     call button even if the product is hidden or removed later.
-- Safe to run again; no existing row changes.

-- ───────────────────────── listing photos ─────────────────────────
alter table public.market_listings add column if not exists photos text[];
alter table public.market_listings add column if not exists photo_at timestamptz;

create or replace function public.kr_photos_ok(p text[]) returns boolean
language sql immutable set search_path = public as $$
  select p is null or (
    cardinality(p) <= 3
    and not exists (select 1 from unnest(p) x where x is null or x not like 'data:image/%' or char_length(x) > 600000)
  )
$$;
alter table public.market_listings drop constraint if exists market_listings_photos_check;
alter table public.market_listings add constraint market_listings_photos_check check (public.kr_photos_ok(photos));

-- photo is always the first of photos. A page that only knows the single
-- photo still works: what it sets becomes the first photo. photo_at moves
-- only when the photos change (not with the price or the stock).
create or replace function public.kr_listing_photos() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if coalesce(cardinality(new.photos), 0) > 0 then new.photo := new.photos[1];
    elsif new.photo is not null then new.photos := array[new.photo];
    else new.photos := null;
    end if;
    new.photo_at := case when new.photo is not null then now() end;
    return new;
  end if;
  if new.photos is distinct from old.photos then
    new.photo := case when coalesce(cardinality(new.photos), 0) > 0 then new.photos[1] end;
    if coalesce(cardinality(new.photos), 0) = 0 then new.photos := null; end if;
  elsif new.photo is distinct from old.photo then
    new.photos := case when new.photo is null then null else array[new.photo] || coalesce(old.photos[2:3], '{}') end;
  end if;
  new.photo_at := case when new.photo is distinct from old.photo or new.photos is distinct from old.photos then now() else old.photo_at end;
  return new;
end $$;
drop trigger if exists market_listings_photos on public.market_listings;
create trigger market_listings_photos before insert or update on public.market_listings for each row execute function public.kr_listing_photos();

-- ───────────────────────── pay-first orders ─────────────────────────
alter table public.market_orders add column if not exists pay_first boolean not null default false;
alter table public.market_orders add column if not exists basket uuid;
alter table public.market_orders add column if not exists payment_state text;
alter table public.market_orders add column if not exists paid_at timestamptz;
alter table public.market_orders add column if not exists payment_confirmed_at timestamptz;
alter table public.market_orders add column if not exists delivery_lat double precision;
alter table public.market_orders add column if not exists delivery_lon double precision;
alter table public.market_orders add column if not exists ship_vehicle text;
alter table public.market_orders add column if not exists driver_name text;
alter table public.market_orders add column if not exists driver_phone text;
alter table public.market_orders add column if not exists shipped_at timestamptz;
alter table public.market_orders add column if not exists last_lat double precision;
alter table public.market_orders add column if not exists last_lon double precision;
alter table public.market_orders add column if not exists last_accuracy real;
alter table public.market_orders add column if not exists last_at timestamptz;
alter table public.market_orders add column if not exists delivered_at timestamptz;
alter table public.market_orders add column if not exists seller_name text;
alter table public.market_orders add column if not exists seller_phone text;
alter table public.market_orders add column if not exists seller_district text;

alter table public.market_orders drop constraint if exists market_orders_payment_state_check;
alter table public.market_orders add constraint market_orders_payment_state_check check (payment_state is null or payment_state in ('unpaid', 'paid', 'received'));
alter table public.market_orders drop constraint if exists market_orders_delivery_point_check;
alter table public.market_orders add constraint market_orders_delivery_point_check
  check ((delivery_lat is null and delivery_lon is null) or (delivery_lat between -90 and 90 and delivery_lon between -180 and 180));
alter table public.market_orders drop constraint if exists market_orders_last_point_check;
alter table public.market_orders add constraint market_orders_last_point_check
  check ((last_lat is null and last_lon is null) or (last_lat between -90 and 90 and last_lon between -180 and 180));
alter table public.market_orders drop constraint if exists market_orders_ship_vehicle_check;
alter table public.market_orders add constraint market_orders_ship_vehicle_check check (ship_vehicle is null or char_length(ship_vehicle) between 2 and 40);
alter table public.market_orders drop constraint if exists market_orders_driver_name_check;
alter table public.market_orders add constraint market_orders_driver_name_check check (driver_name is null or char_length(driver_name) <= 80);
alter table public.market_orders drop constraint if exists market_orders_driver_phone_check;
alter table public.market_orders add constraint market_orders_driver_phone_check check (driver_phone is null or driver_phone ~ '^[6-9][0-9]{9}$');
create index if not exists market_orders_basket on public.market_orders (basket) where basket is not null;

-- The driver's tracking link: one per basket (or per order without a basket).
create table if not exists public.market_order_drivers (
  basket     uuid primary key,
  token      text not null unique default (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '')),
  created_at timestamptz not null default now()
);
alter table public.market_order_drivers enable row level security;
revoke all on public.market_order_drivers from anon, authenticated;

-- New orders: the price, seller and product come from the listing (and the
-- seller's name, mobile and district are kept on the order). Pay first is
-- only for farm tools and inputs, and a basket holds one buyer's products
-- from one seller. Nothing about payment or shipping can be set by the buyer.
create or replace function public.kr_before_order() returns trigger
language plpgsql security definer set search_path = public as $$
declare l public.market_listings; other public.market_orders;
begin
  select * into l from public.market_listings where id = new.listing_id;
  if not found or not l.active then raise exception 'This product is no longer listed'; end if;
  if l.seller_id = new.buyer_id then raise exception 'You cannot order your own product'; end if;
  if new.quantity > l.quantity then
    raise exception 'Only % % of % left. Order % or less.', trim_scale(l.quantity), l.unit, l.product, trim_scale(l.quantity);
  end if;
  new.seller_id := l.seller_id;
  new.seller_name := l.seller_name;
  new.seller_phone := l.phone;
  new.seller_district := l.district;
  new.product := l.product || coalesce(' · ' || l.variety, '');
  new.unit := l.unit;
  new.unit_price := l.price;
  new.amount := round(l.price * new.quantity, 2);
  new.status := 'placed';
  new.payment_ref := null;
  new.seller_note := null;
  new.pay_first := coalesce(new.pay_first, false);
  if new.pay_first then
    if l.category <> 'supplies' then raise exception 'Paying first is only for farm tools and inputs'; end if;
    new.basket := coalesce(new.basket, gen_random_uuid());
    select * into other from public.market_orders where basket = new.basket limit 1;
    if found and (other.buyer_id <> new.buyer_id or other.seller_id <> new.seller_id or other.status <> 'placed' or not other.pay_first) then
      raise exception 'One order can hold products from one seller only';
    end if;
    new.payment_state := 'unpaid';
  else
    new.basket := null;
    new.payment_state := null;
  end if;
  new.paid_at := null;
  new.payment_confirmed_at := null;
  new.shipped_at := null;
  new.delivered_at := null;
  new.ship_vehicle := null;
  new.driver_name := null;
  new.driver_phone := null;
  new.last_lat := null;
  new.last_lon := null;
  new.last_accuracy := null;
  new.last_at := null;
  return new;
end $$;

-- Puts a basket's reserved stock back: an accepted order that is cancelled,
-- or stopped by "Report a problem" before it was shipped (the goods are
-- still with the seller).
create or replace function public.kr_shop_restock(p_basket uuid) returns void
language plpgsql security definer set search_path = public as $$
declare r public.market_orders;
begin
  for r in select * from public.market_orders where basket = p_basket loop
    update public.market_listings set quantity = quantity + r.quantity where id = r.listing_id;
  end loop;
end $$;

-- One step of a pay-first order; the whole basket moves together. Called
-- from kr_order_action after it has checked who is asking.
create or replace function public.kr_shop_step(o public.market_orders, p_action text, p_ref text, p_note text)
returns public.market_orders language plpgsql security definer set search_path = public as $$
declare r public.market_orders; l public.market_listings; b uuid := o.basket;
begin
  perform 1 from public.market_orders where basket = b for update;
  if p_action = 'accept' then
    if o.status <> 'placed' then raise exception 'This order is already %', o.status; end if;
    if not exists (select 1 from public.payout_accounts where user_id = o.seller_id) then
      raise exception 'Add where buyers pay you first (UPI ID or bank account). Then accept the order.';
    end if;
    for r in select * from public.market_orders where basket = b order by created_at loop
      select * into l from public.market_listings where id = r.listing_id for update;
      if found then
        if l.quantity < r.quantity then
          raise exception 'Only % % of % left in stock. Add stock first, or decline the order.', trim_scale(l.quantity), l.unit, l.product;
        end if;
        update public.market_listings set quantity = quantity - r.quantity where id = l.id;
      end if;
    end loop;
    update public.market_orders set status = 'accepted', seller_note = coalesce(left(p_note, 300), seller_note) where basket = b;
  elsif p_action = 'reject' then
    if o.status <> 'placed' then raise exception 'This order is already %', o.status; end if;
    update public.market_orders set status = 'rejected', seller_note = left(p_note, 300) where basket = b;
  elsif p_action = 'cancel' then
    if o.status = 'placed' then
      update public.market_orders set status = 'cancelled' where basket = b;
    elsif o.status = 'accepted' and o.payment_state = 'unpaid' then
      perform public.kr_shop_restock(b);
      update public.market_orders set status = 'cancelled' where basket = b;
    elsif o.status = 'accepted' then
      raise exception 'You have already paid for this order. Call the seller, or press “Report a problem”.';
    else
      raise exception 'This order is already %. It cannot be cancelled now.', o.status;
    end if;
  elsif p_action = 'seller_cancel' then
    if not (o.status = 'accepted' and o.payment_state = 'unpaid') then raise exception 'You can cancel only while the buyer has not paid'; end if;
    -- The buyer gave a payment reference: the seller cannot just cancel it away.
    if o.payment_ref is not null then
      raise exception 'The buyer says they paid (reference %). Check your bank or UPI app again, or call the buyer. If the money did not come, press “Report a problem”.', o.payment_ref;
    end if;
    perform public.kr_shop_restock(b);
    update public.market_orders set status = 'cancelled', seller_note = coalesce(left(p_note, 300), 'Cancelled by the seller: the payment did not come.') where basket = b;
  elsif p_action = 'pay' then
    if o.status = 'placed' then raise exception 'Wait until the seller accepts the order. Then pay.'; end if;
    if o.status <> 'accepted' then raise exception 'This order is already %', o.status; end if;
    if o.payment_state = 'received' then raise exception 'The seller has already confirmed your payment'; end if;
    if p_ref is null or p_ref !~ '^[A-Za-z0-9]{6,30}$' then
      raise exception 'Enter the payment reference (UTR) from your UPI app or bank: 6 to 30 letters or numbers, no spaces.';
    end if;
    -- A new payment: an older "money not received" note no longer applies.
    update public.market_orders set payment_state = 'paid', payment_ref = p_ref, paid_at = now(), seller_note = null where basket = b;
  elsif p_action in ('confirm_payment', 'not_received') then
    -- "Money received" also works after "not received", when the money came late.
    if o.status <> 'accepted' or not (o.payment_state = 'paid' or (p_action = 'confirm_payment' and o.payment_state = 'unpaid' and o.payment_ref is not null)) then
      raise exception 'The buyer has not marked this order paid yet';
    end if;
    if p_action = 'confirm_payment' then
      update public.market_orders set payment_state = 'received', payment_confirmed_at = now(), seller_note = null where basket = b;
    else
      update public.market_orders set payment_state = 'unpaid', seller_note = coalesce(left(p_note, 300), 'The money has not reached the seller yet.') where basket = b;
    end if;
  elsif p_action = 'ship' then
    raise exception 'Write the vehicle or courier first, then press “Mark shipped”';
  elsif p_action = 'delivered' then
    if o.status <> 'shipped' then raise exception 'The seller has not shipped this order yet'; end if;
    update public.market_orders set status = 'completed', delivered_at = now() where basket = b;
  elsif p_action in ('dispute', 'seller_dispute') then
    -- "Report a problem", by the buyer or (for a payment the seller cannot
    -- find) the seller. KashRoot's admins see it. Not shipped yet: the goods
    -- are still with the seller, so their stock goes back on sale.
    if o.status = 'placed' then raise exception 'The seller has not accepted this order yet. Press “Cancel order” instead.'; end if;
    if o.status = 'disputed' then raise exception 'A problem is already reported on this order.'; end if;
    if o.status not in ('accepted', 'shipped') then raise exception 'This order is already %. A problem cannot be reported now.', o.status; end if;
    if btrim(coalesce(p_note, '')) = '' then raise exception 'Write what went wrong, for example: wrong item, broken, not delivered, money not received.'; end if;
    if o.status = 'accepted' then perform public.kr_shop_restock(b); end if;
    if p_action = 'dispute' then
      update public.market_orders set status = 'disputed', buyer_note = left(btrim(p_note), 300) where basket = b;
    else
      update public.market_orders set status = 'disputed', seller_note = left(btrim(p_note), 300) where basket = b;
    end if;
  end if;
  select * into r from public.market_orders where id = o.id;
  return r;
end $$;

-- Pay after delivery (Price Comparison, Buyer portal), unchanged: seller
-- accept → ship; buyer confirms delivery → pays the seller directly and
-- enters the reference → seller confirms. Pay-first orders go to kr_shop_step.
create or replace function public.kr_order_action(p_order uuid, p_action text, p_ref text default null, p_note text default null)
returns public.market_orders language plpgsql security definer set search_path = public as $$
declare o public.market_orders; l public.market_listings;
begin
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if p_action in ('accept', 'reject', 'ship', 'confirm_payment', 'not_received', 'seller_cancel', 'seller_dispute') then
    if o.seller_id is distinct from auth.uid() then raise exception 'Only the seller can do this'; end if;
  elsif p_action in ('cancel', 'delivered', 'pay', 'dispute') then
    if o.buyer_id is distinct from auth.uid() then raise exception 'Only the buyer can do this'; end if;
  else
    raise exception 'Unknown action';
  end if;
  if o.pay_first and o.basket is not null then return public.kr_shop_step(o, p_action, p_ref, p_note); end if;
  if p_action in ('not_received', 'seller_cancel', 'seller_dispute') then raise exception 'Unknown action'; end if;

  if p_action = 'accept' then
    if o.status <> 'placed' then raise exception 'Order is already %', o.status; end if;
    select * into l from public.market_listings where id = o.listing_id for update;
    if found then
      if l.quantity < o.quantity then raise exception 'Only % % left in stock', l.quantity, l.unit; end if;
      update public.market_listings set quantity = quantity - o.quantity where id = l.id;
    end if;
    update public.market_orders set status = 'accepted', seller_note = left(p_note, 300) where id = p_order returning * into o;
  elsif p_action = 'reject' then
    if o.status <> 'placed' then raise exception 'Order is already %', o.status; end if;
    update public.market_orders set status = 'rejected', seller_note = left(p_note, 300) where id = p_order returning * into o;
  elsif p_action = 'ship' then
    if o.status <> 'accepted' then raise exception 'Accept the order first'; end if;
    update public.market_orders set status = 'shipped', shipped_at = now(), seller_note = coalesce(left(p_note, 300), seller_note) where id = p_order returning * into o;
  elsif p_action = 'cancel' then
    if o.status <> 'placed' then raise exception 'The seller has already accepted this order'; end if;
    update public.market_orders set status = 'cancelled' where id = p_order returning * into o;
  elsif p_action = 'delivered' then
    if o.status not in ('accepted', 'shipped') then raise exception 'Order is %', o.status; end if;
    update public.market_orders set status = 'delivered', delivered_at = now() where id = p_order returning * into o;
  elsif p_action = 'pay' then
    if o.status not in ('delivered', 'paid') then raise exception 'Confirm the delivery first'; end if;
    if p_ref is null or p_ref !~ '^[A-Za-z0-9]{6,30}$' then raise exception 'Enter the 12-digit UPI reference (UTR) from your payment app'; end if;
    update public.market_orders set status = 'paid', payment_ref = p_ref, paid_at = now() where id = p_order returning * into o;
  elsif p_action = 'dispute' then
    if o.status in ('completed', 'cancelled', 'rejected') then raise exception 'Order is %', o.status; end if;
    update public.market_orders set status = 'disputed', buyer_note = left(p_note, 300) where id = p_order returning * into o;
  elsif p_action = 'confirm_payment' then
    if o.status <> 'paid' then raise exception 'The buyer has not marked this order paid yet'; end if;
    update public.market_orders set status = 'completed', payment_confirmed_at = now() where id = p_order returning * into o;
  end if;
  return o;
end $$;

-- The seller ships: vehicle number or courier, and the driver (optional).
-- A pay-first order ships only after the seller confirmed the money arrived.
-- Called again on a shipped order, it corrects the details.
create or replace function public.kr_order_ship(p_order uuid, p_vehicle text, p_driver_name text default null, p_driver_phone text default null, p_note text default null)
returns public.market_orders language plpgsql security definer set search_path = public as $$
declare o public.market_orders; v text := btrim(coalesce(p_vehicle, '')); ph text := regexp_replace(coalesce(p_driver_phone, ''), '\D', '', 'g');
begin
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.seller_id is distinct from auth.uid() then raise exception 'Only the seller can do this'; end if;
  if o.status not in ('accepted', 'shipped') then raise exception 'This order is %. It cannot be shipped now.', o.status; end if;
  if o.pay_first and o.status = 'accepted' and o.payment_state is distinct from 'received' then
    raise exception 'Ship after the money reaches you. First press “Money received”.';
  end if;
  if char_length(v) < 2 or char_length(v) > 40 then
    raise exception 'Write the vehicle number or the courier name (for example JK01 AB 1234, or India Post).';
  end if;
  if char_length(ph) = 12 and ph like '91%' then ph := substr(ph, 3); end if;
  if ph <> '' and ph !~ '^[6-9][0-9]{9}$' then
    raise exception 'Write the driver’s 10-digit mobile number (for example 9876543210), or leave it empty.';
  end if;
  update public.market_orders
     set status = 'shipped', shipped_at = coalesce(shipped_at, now()), ship_vehicle = upper(v),
         driver_name = nullif(left(btrim(coalesce(p_driver_name, '')), 80), ''), driver_phone = nullif(ph, ''),
         seller_note = coalesce(left(nullif(btrim(p_note), ''), 300), seller_note)
   where (o.basket is not null and basket = o.basket) or (o.basket is null and id = o.id);
  select * into o from public.market_orders where id = p_order;
  return o;
end $$;

-- Where the vehicle is now, from the seller's phone. At most one update every 10 seconds.
create or replace function public.kr_order_location(p_order uuid, p_lat double precision, p_lon double precision, p_accuracy real default null)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare o public.market_orders;
begin
  if p_lat is null or p_lon is null or p_lat not between -90 and 90 or p_lon not between -180 and 180 then raise exception 'Bad location'; end if;
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.seller_id is distinct from auth.uid() then raise exception 'Only the seller can do this'; end if;
  if o.status = 'accepted' or o.status = 'placed' then raise exception 'Share the location after the order is shipped'; end if;
  if o.status <> 'shipped' then raise exception 'This order is not on the way any more. Sharing the location has stopped.'; end if;
  if o.last_at is not null and o.last_at > now() - interval '10 seconds' then return o.last_at; end if;
  update public.market_orders set last_lat = p_lat, last_lon = p_lon, last_accuracy = p_accuracy, last_at = now()
   where (o.basket is not null and basket = o.basket) or (o.basket is null and id = o.id);
  return now();
end $$;

-- The seller's link for the driver (makes one the first time).
create or replace function public.kr_order_driver_link(p_order uuid) returns text
language plpgsql security definer set search_path = public as $$
declare o public.market_orders; k uuid; t text;
begin
  select * into o from public.market_orders where id = p_order;
  if not found then raise exception 'Order not found'; end if;
  if o.seller_id is distinct from auth.uid() then raise exception 'Only the seller can do this'; end if;
  if o.status not in ('accepted', 'shipped') or (o.pay_first and o.status = 'accepted' and o.payment_state is distinct from 'received') then
    raise exception 'Make the driver link when the order is ready to ship';
  end if;
  k := coalesce(o.basket, o.id);
  insert into public.market_order_drivers (basket) values (k) on conflict (basket) do nothing;
  select token into t from public.market_order_drivers where basket = k;
  return t;
end $$;

-- The driver's page (no sign-in; the token is the key): what to deliver and where.
create or replace function public.kr_order_driver_view(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'status', o.status, 'delivery_address', o.delivery_address, 'delivery_lat', o.delivery_lat, 'delivery_lon', o.delivery_lon,
    'buyer_name', o.buyer_name, 'buyer_phone', o.buyer_phone, 'ship_vehicle', o.ship_vehicle, 'last_at', o.last_at,
    'items', (select jsonb_agg(jsonb_build_object('product', x.product, 'quantity', x.quantity, 'unit', x.unit) order by x.created_at)
                from public.market_orders x where x.basket = d.basket or x.id = d.basket))
  from public.market_order_drivers d
  join lateral (select * from public.market_orders m where m.basket = d.basket or m.id = d.basket order by m.created_at limit 1) o on true
  where p_token is not null and char_length(p_token) >= 32 and d.token = p_token
$$;

-- The driver's phone sends its position (only while the order is on the way).
create or replace function public.kr_order_driver_ping(p_token text, p_lat double precision, p_lon double precision, p_accuracy real default null)
returns text language plpgsql security definer set search_path = public as $$
declare k uuid; o public.market_orders;
begin
  if p_lat is null or p_lon is null or p_lat not between -90 and 90 or p_lon not between -180 and 180 then raise exception 'Bad location'; end if;
  select basket into k from public.market_order_drivers where p_token is not null and char_length(p_token) >= 32 and token = p_token;
  if k is null then raise exception 'This driver link is not valid. Ask the seller for a new one.'; end if;
  select * into o from public.market_orders where basket = k or id = k order by created_at limit 1 for update;
  if not found then raise exception 'This driver link is not valid. Ask the seller for a new one.'; end if;
  if o.status <> 'shipped' then return o.status; end if;
  if o.last_at is not null and o.last_at > now() - interval '10 seconds' then return o.status; end if;
  update public.market_orders set last_lat = p_lat, last_lon = p_lon, last_accuracy = p_accuracy, last_at = now()
   where basket = k or id = k;
  return 'shipped';
end $$;

-- ───────────────────────── grants ─────────────────────────
revoke execute on function public.kr_shop_step(public.market_orders, text, text, text) from public, anon, authenticated;
revoke execute on function public.kr_shop_restock(uuid) from public, anon, authenticated;
revoke execute on function public.kr_order_action(uuid, text, text, text) from public, anon;
revoke execute on function public.kr_order_ship(uuid, text, text, text, text) from public, anon;
revoke execute on function public.kr_order_location(uuid, double precision, double precision, real) from public, anon;
revoke execute on function public.kr_order_driver_link(uuid) from public, anon;
grant execute on function public.kr_order_action(uuid, text, text, text), public.kr_order_ship(uuid, text, text, text, text),
  public.kr_order_location(uuid, double precision, double precision, real), public.kr_order_driver_link(uuid) to authenticated;
grant execute on function public.kr_order_driver_view(text), public.kr_order_driver_ping(text, double precision, double precision, real) to anon, authenticated;

-- ════════ 20261027000000_pan_and_signin.sql ════════
-- KashRoot: a PAN counts as verified only when its number was really read.
-- Before this, a DigiLocker sign-in where the person only ALLOWED sharing a
-- PAN (without having one in DigiLocker) recorded "PAN verified" with no PAN
-- number, and Admin → Accounts showed "PAN ✓" for people with no PAN card.
--   1. kr_record_kyc refuses a PAN without the last four characters of the
--      PAN number (read from the Income Tax record or the DigiLocker PAN card).
--   2. Those wrong records are cleared (the PAN part only; Aadhaar stays).
--   3. The table itself refuses "PAN verified" without the last four.
--   4. Admin → Accounts counts PAN only with its last four, and shows the
--      last four of the PAN and the Aadhaar so an admin can check them. It
--      also lists every account now (it stopped at 2,000 before, so the
--      least recently active people could not be found).
-- (The sign-in time limits of this change live in the browser: no SQL.)
-- Run after 20261018000000_accounts_last_active.sql. Safe to run again.

-- ───────────────────────── 1. recording a check ─────────────────────────
create or replace function public.kr_record_kyc(p_secret text, p_kind text, p_last4 text, p_name text, p_method text) returns boolean
language plpgsql security definer set search_path = public as $$
declare s text;
begin
  if auth.uid() is null then return false; end if;
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then return false; end if;
  if p_kind = 'aadhaar' then
    insert into public.identity_checks (user_id, aadhaar_last4, aadhaar_name, aadhaar_method, aadhaar_verified_at, updated_at)
    values (auth.uid(), nullif(p_last4, ''), left(nullif(trim(p_name), ''), 120), left(p_method, 40), now(), now())
    on conflict (user_id) do update set aadhaar_last4 = coalesce(excluded.aadhaar_last4, public.identity_checks.aadhaar_last4),
      aadhaar_name = coalesce(excluded.aadhaar_name, public.identity_checks.aadhaar_name), aadhaar_method = excluded.aadhaar_method,
      aadhaar_verified_at = now(), updated_at = now();
  elsif p_kind = 'pan' then
    -- No PAN number read, no PAN: allowing PAN on a consent screen is not having one.
    if coalesce(upper(trim(p_last4)), '') !~ '^[A-Z0-9]{4}$' then return false; end if;
    insert into public.identity_checks (user_id, pan_last4, pan_name, pan_verified_at, updated_at)
    values (auth.uid(), upper(trim(p_last4)), left(nullif(trim(p_name), ''), 120), now(), now())
    on conflict (user_id) do update set pan_last4 = excluded.pan_last4,
      pan_name = coalesce(excluded.pan_name, public.identity_checks.pan_name), pan_verified_at = now(), updated_at = now();
  else
    return false;
  end if;
  return true;
end $$;
revoke execute on function public.kr_record_kyc(text, text, text, text, text) from public, anon;
grant execute on function public.kr_record_kyc(text, text, text, text, text) to authenticated;

-- ───────────────────────── 2. clear the wrong records ─────────────────────────
update public.identity_checks
   set pan_verified_at = null, pan_name = null, updated_at = now()
 where pan_verified_at is not null and pan_last4 is null;

-- ───────────────────────── 3. the table refuses it too ─────────────────────────
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'identity_checks_pan_needs_last4' and conrelid = 'public.identity_checks'::regclass) then
    alter table public.identity_checks
      add constraint identity_checks_pan_needs_last4 check (pan_verified_at is null or pan_last4 is not null);
  end if;
end $$;

-- ───────────────────────── 4. Admin → Accounts ─────────────────────────
-- Dropped first: the answer has two more columns, and Postgres cannot change it in place.
drop function if exists public.kr_admin_accounts();
create function public.kr_admin_accounts()
returns table (
  user_id uuid, email text, full_name text, phone text, roles text[], portals text[], staff text[],
  district text, joined_at timestamptz, last_sign_in_at timestamptz, email_confirmed boolean,
  aadhaar_verified boolean, pan_verified boolean, last_active_at timestamptz,
  aadhaar_last4 text, pan_last4 text
)
language plpgsql stable security definer set search_path = public, auth as $$
declare
  seen jsonb := '{}'::jsonb;
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only KashRoot admins can see this'; end if;
  -- Newest token renewal per person. If this Supabase version keeps them
  -- differently, the list still loads and uses the last sign-in instead.
  begin
    select coalesce(jsonb_object_agg(t.user_id, t.at), '{}'::jsonb) into seen
      from (select r.user_id::text as user_id, max(greatest(r.created_at, r.updated_at)) as at
              from auth.refresh_tokens r where r.user_id is not null group by r.user_id) t;
  exception when others then
    seen := '{}'::jsonb;
  end;
  return query
    select
      a.id, a.email, a.full_name, a.phone, a.roles, a.portals, a.staff, a.district, a.joined_at,
      a.last_sign_in_at, a.email_confirmed,
      a.aadhaar_at is not null,
      -- A PAN counts only with the last four characters of its number.
      a.pan_at is not null and a.pan4 is not null,
      greatest(a.last_sign_in_at, a.renewed),
      case when a.aadhaar_at is not null then a.aadhaar4 end,
      case when a.pan_at is not null then a.pan4 end
    from (
      select
        u.id,
        u.email::text as email,
        coalesce(u.raw_user_meta_data ->> 'full_name', '')::text as full_name,
        coalesce(nullif(u.raw_user_meta_data ->> 'phone', ''), nullif(u.phone::text, ''), '')::text as phone,
        -- The kind of account chosen at sign-up (FARMER, BUYER, SELLER, PROVIDER…).
        coalesce((select array_agg(distinct r) from jsonb_array_elements_text(
          case when jsonb_typeof(u.raw_user_meta_data -> 'roles') = 'array' then u.raw_user_meta_data -> 'roles'
               else jsonb_build_array(coalesce(u.raw_user_meta_data ->> 'role', 'FARMER')) end) r), '{}')::text[] as roles,
        -- Portals where they filled in "My details" (profile_farmer, profile_seller…).
        coalesce((select array_agg(substr(k, 9) order by k) from jsonb_object_keys(coalesce(u.raw_user_meta_data, '{}'::jsonb)) k where k like 'profile\_%'), '{}')::text[] as portals,
        coalesce((select array_agg(s.role order by s.role) from public.staff_roles s where s.user_id = u.id), '{}')::text[] as staff,
        coalesce((select v ->> 'district' from jsonb_each(coalesce(u.raw_user_meta_data, '{}'::jsonb)) e(k, v)
                   where k like 'profile\_%' and jsonb_typeof(v) = 'object' and coalesce(v ->> 'district', '') <> '' limit 1), '')::text as district,
        u.created_at as joined_at,
        u.last_sign_in_at,
        u.email_confirmed_at is not null as email_confirmed,
        k.aadhaar_verified_at as aadhaar_at,
        k.aadhaar_last4::text as aadhaar4,
        k.pan_verified_at as pan_at,
        k.pan_last4::text as pan4,
        (seen ->> u.id::text)::timestamptz as renewed
      from auth.users u
      left join public.identity_checks k on k.user_id = u.id
    ) a
    -- Every account (no cap): Admin → Accounts reads them page by page. The
    -- id keeps the order the same between pages.
    order by coalesce(greatest(a.last_sign_in_at, a.renewed), a.joined_at) desc, a.id;
end $$;
revoke execute on function public.kr_admin_accounts() from public, anon;
grant execute on function public.kr_admin_accounts() to authenticated;

-- ════════ 20261028000000_buyer_shop_verified_sellers.sql ════════
-- Buyer shop: the "Verified seller" badge for farmers too.
--
-- Until now only dealers and admins counted as verified, so a farmer who had
-- finished the identity check (Aadhaar) never showed the badge in the Buyer
-- portal's shop or on Price Comparison, and "Verified sellers only" hid every
-- farmer. A seller now counts as verified when KashRoot has checked their
-- Aadhaar, or when they are a dealer (or admin).
--
-- It returns only ids, never Aadhaar details. The Aadhaar part answers only
-- for people who have a product on sale, so it cannot be used to ask about
-- any account.
--
-- Safe to run again: create or replace, and grants that can be repeated.

create or replace function public.kr_verified_sellers(p_ids uuid[]) returns setof uuid
language sql stable security definer set search_path = public as $$
  select user_id from public.staff_roles
   where user_id = any(p_ids) and role in ('DEALER', 'ADMIN')
  union
  select k.user_id from public.identity_checks k
   where k.user_id = any(p_ids)
     and k.aadhaar_verified_at is not null
     and exists (select 1 from public.market_listings l where l.seller_id = k.user_id and l.active)
$$;

revoke all on function public.kr_verified_sellers(uuid[]) from public;
grant execute on function public.kr_verified_sellers(uuid[]) to anon, authenticated;

-- ════════ 20261029000000_official_registry.sql ════════
-- KashRoot TrueScan: the official lists of registered products.
--   official_products  products the Government lists as registered or
--                      specified — e.g. the CIB&RC list of registered
--                      pesticides (registration numbers "CIR-12345/2019-…",
--                      the product and the registrant company) or a
--                      Fertiliser (Control) Order list. The KashRoot admin
--                      imports each list from the file the Government
--                      publishes, always with its name and link (source,
--                      source_url). Nothing here is typed in by KashRoot.
-- Everyone (signed in or not) can read the lists and search them; only an
-- admin imports or removes a list. The Government publishes no list of
-- batch numbers, so there is none here.
-- Run after 20261028000000_buyer_shop_verified_sellers.sql. Safe to run again.

-- ── How registration numbers and names are compared ──
-- A registration number as it is compared: capitals, "34,927" → "34927",
-- every run of other characters → one "-", "Reg. No." and the "CIR" in front
-- left out. "CIR-12345/2019-Mancozeb (WP)" and "cir 12345 / 2019 mancozeb wp"
-- both become "12345-2019-MANCOZEB-WP".
-- (Used by stored columns below: if it ever changes, run
-- "update public.official_products set name = name" to recompute them.)
create or replace function public.kr_reg_core(p text) returns text
language sql immutable parallel safe set search_path = public as $$
  select nullif(
    regexp_replace(
      regexp_replace(
        trim(both '-' from regexp_replace(regexp_replace(upper(coalesce(p, '')), '([0-9]),([0-9])', '\1\2', 'g'), '[^A-Z0-9]+', '-', 'g')),
        '^(REGISTRATION|REGN|REG)(-(NUMBER|NO|NR))?-', ''),
      '^CIR-?(?=[0-9])', ''),
    '')
$$;

-- The number and year of a CIB&RC registration ("12345-2019"), which stay the
-- same however the rest of it is printed on the label.
create or replace function public.kr_reg_num(p text) returns text
language sql immutable parallel safe set search_path = public as $$
  select substring(public.kr_reg_core(p) from '^([0-9]+-(?:19|20)[0-9]{2})(?:-|$)')
$$;

-- Words for the name search: small letters and numbers only ("Lambda-cyhalothrin
-- 5% EC" → "lambda cyhalothrin 5 ec").
create or replace function public.kr_words(p text) returns text
language sql immutable parallel safe set search_path = public as $$
  select trim(regexp_replace(lower(coalesce(p, '')), '[^a-z0-9]+', ' ', 'g'))
$$;

create table if not exists public.official_products (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('pesticide', 'fertiliser', 'seed', 'other')),
  name            text not null check (char_length(trim(name)) between 2 and 300),
  registration_no text check (registration_no is null or char_length(registration_no) between 1 and 200),
  registrant      text check (registrant is null or char_length(registrant) <= 200),
  details         jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  source          text not null check (char_length(trim(source)) between 2 and 200),
  source_url      text not null check (source_url ~ '^https?://' and char_length(source_url) <= 500),
  imported_at     timestamptz not null default now(),
  imported_by     uuid default auth.uid() references auth.users (id) on delete set null
);
-- For the search (kept by the database itself, never sent to anyone).
alter table public.official_products add column if not exists reg_core text generated always as (public.kr_reg_core(registration_no)) stored;
alter table public.official_products add column if not exists reg_num text generated always as (public.kr_reg_num(registration_no)) stored;
alter table public.official_products add column if not exists search_words tsvector generated always as (
  to_tsvector('simple'::regconfig, public.kr_words(name || ' ' || coalesce(registrant, '') || ' ' || coalesce(details ->> 'brand', '') || ' ' || coalesce(details ->> 'formulation', '')))
) stored;

-- One row per product in a list: importing the same file again adds nothing twice.
create unique index if not exists official_products_one on public.official_products
  (kind, source, (coalesce(reg_core, '')), (lower(name)), (lower(coalesce(registrant, ''))));
create index if not exists official_products_reg_core on public.official_products (reg_core text_pattern_ops);
create index if not exists official_products_reg_num on public.official_products (reg_num) where reg_num is not null;
create index if not exists official_products_words on public.official_products using gin (search_words);
create index if not exists official_products_source on public.official_products (source, kind);

alter table public.official_products enable row level security;

-- Everyone reads the lists — but not which admin imported them.
revoke all on public.official_products from anon, authenticated;
grant select (id, kind, name, registration_no, registrant, details, source, source_url, imported_at) on public.official_products to anon, authenticated;
grant insert, update, delete on public.official_products to authenticated;

drop policy if exists official_products_read on public.official_products;
create policy official_products_read on public.official_products for select to anon, authenticated using (true);
drop policy if exists official_products_admin on public.official_products;
create policy official_products_admin on public.official_products for all to authenticated
  using (public.kr_has_role('ADMIN')) with check (public.kr_has_role('ADMIN'));

-- ── Admin: import a list, in batches ──
-- p_rows: [{name, registration_no, registrant, details}]. Rows already in this
-- list are kept and marked as seen in this import (imported_at). Returns how
-- many rows were new.
create or replace function public.kr_registry_import(p_rows jsonb, p_kind text, p_source text, p_source_url text)
returns integer
language plpgsql security definer set search_path = public as $$
declare added integer;
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can import an official list'; end if;
  if p_kind is null or p_kind not in ('pesticide', 'fertiliser', 'seed', 'other') then raise exception 'Choose what the list is: pesticides, fertilisers, seeds or other'; end if;
  if char_length(trim(coalesce(p_source, ''))) not between 2 and 200 then raise exception 'Write the name of the list (where it comes from)'; end if;
  if coalesce(p_source_url, '') !~ '^https?://' or char_length(p_source_url) > 500 then raise exception 'Add the link to the list (starting with https://)'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'Nothing to import'; end if;
  if jsonb_array_length(p_rows) > 2000 then raise exception 'Import at most 2,000 rows at a time'; end if;
  with rows as (
    select left(regexp_replace(trim(r ->> 'name'), '\s+', ' ', 'g'), 300) as name,
           nullif(left(regexp_replace(trim(coalesce(r ->> 'registration_no', '')), '\s+', ' ', 'g'), 200), '') as registration_no,
           nullif(left(regexp_replace(trim(coalesce(r ->> 'registrant', '')), '\s+', ' ', 'g'), 200), '') as registrant,
           case when jsonb_typeof(r -> 'details') = 'object' and pg_column_size(r -> 'details') <= 4000 then r -> 'details' else '{}'::jsonb end as details
      from jsonb_array_elements(p_rows) r
     where jsonb_typeof(r) = 'object' and char_length(trim(coalesce(r ->> 'name', ''))) between 2 and 300
  ), ins as (
    insert into public.official_products (kind, name, registration_no, registrant, details, source, source_url, imported_at, imported_by)
    select distinct on (coalesce(public.kr_reg_core(registration_no), ''), lower(name), lower(coalesce(registrant, '')))
           p_kind, name, registration_no, registrant, details, trim(p_source), p_source_url, now(), auth.uid()
      from rows
    on conflict (kind, source, (coalesce(reg_core, '')), (lower(name)), (lower(coalesce(registrant, ''))))
      do update set imported_at = excluded.imported_at, details = excluded.details, source_url = excluded.source_url
    returning (xmax = 0) as is_new
  )
  select count(*) filter (where is_new) into added from ins;
  return added;
end $$;
revoke execute on function public.kr_registry_import(jsonb, text, text, text) from public, anon;
grant execute on function public.kr_registry_import(jsonb, text, text, text) to authenticated;

-- Admin: remove a whole list (by its name; one kind or all). Returns how many rows went.
create or replace function public.kr_registry_remove(p_source text, p_kind text default null)
returns integer
language plpgsql security definer set search_path = public as $$
declare removed integer;
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can remove an official list'; end if;
  delete from public.official_products where source = p_source and (p_kind is null or kind = p_kind);
  get diagnostics removed = row_count;
  return removed;
end $$;
revoke execute on function public.kr_registry_remove(text, text) from public, anon;
grant execute on function public.kr_registry_remove(text, text) to authenticated;

-- ── Everyone: search ──
-- What is printed on the label: a registration number (exact, or the same
-- number written another way) first, then products whose name has every word
-- typed. At most 20 rows.
create or replace function public.kr_registry_search(p_text text)
returns table (kind text, name text, registration_no text, registrant text, details jsonb, source text, source_url text, imported_at timestamptz, matched text)
language plpgsql stable security definer set search_path = public as $$
declare
  q text := left(trim(coalesce(p_text, '')), 200);
  core text := public.kr_reg_core(q);
  num text := public.kr_reg_num(q);
  parts text[] := string_to_array(public.kr_reg_core(q), '-');
  heads text[];
  words text[];
  tsq tsquery;
begin
  if char_length(q) < 2 then return; end if;
  -- The beginnings of what was typed ("12345-2019-MANCOZEB-WP-4" also tries
  -- "12345-2019-MANCOZEB-WP"), so a number printed with more after it still matches.
  if coalesce(array_length(parts, 1), 0) >= 2 then
    select array_agg(array_to_string(parts[1:i], '-')) into heads from generate_series(2, array_length(parts, 1)) i;
  end if;
  select array_agg(w) into words from (select w from unnest(string_to_array(public.kr_words(q), ' ')) w where w <> '' limit 8) s;
  if words is not null then
    tsq := to_tsquery('simple', array_to_string(array(select w || ':*' from unnest(words) w), ' & '));
  end if;
  return query
  with reg as (
    select o.id, case when o.reg_core = core then 0 else 1 end as rank
      from public.official_products o
     where core is not null
       and (o.reg_core = core
            or (num is not null and o.reg_num = num)
            or o.reg_core = any(heads)
            or (char_length(core) >= 6 and o.reg_core like core || '-%'))
     order by 2, o.imported_at desc
     limit 20
  ), nm as (
    select o.id,
           case when lower(o.name) = lower(q) then 2
                when public.kr_words(o.name) like public.kr_words(q) || '%' then 3
                else 4 end as rank
      from public.official_products o
     where tsq is not null and o.search_words @@ tsq and o.id not in (select reg.id from reg)
     order by 2, char_length(o.name), o.name
     limit 20
  ), hits as (
    select * from reg union all select * from nm
  )
  select o.kind, o.name, o.registration_no, o.registrant, o.details, o.source, o.source_url, o.imported_at,
         case when h.rank <= 1 then 'registration' else 'name' end
    from hits h join public.official_products o on o.id = h.id
   order by h.rank, char_length(o.name), o.name, o.imported_at desc
   limit 20;
end $$;
revoke all on function public.kr_registry_search(text) from public;
grant execute on function public.kr_registry_search(text) to anon, authenticated;

-- Everyone: what the lists hold — rows per kind, the last import, and each
-- list with its source, link and date. {"total": 0, …} before any import.
create or replace function public.kr_registry_stats() returns jsonb
language sql stable security definer set search_path = public as $$
  with l as (
    select kind, source, max(source_url) as url, count(*) as n, max(imported_at) as last
      from public.official_products group by kind, source
  )
  select jsonb_build_object(
    'total', coalesce((select sum(n) from l), 0),
    'last_import', (select max(last) from l),
    'kinds', coalesce((
      select jsonb_object_agg(kind, jsonb_build_object('count', n, 'last_import', last))
        from (select kind, sum(n) as n, max(last) as last from l group by kind) k
    ), '{}'::jsonb),
    'lists', coalesce((
      select jsonb_agg(jsonb_build_object('kind', kind, 'source', source, 'source_url', url, 'count', n, 'imported_at', last) order by last desc) from l
    ), '[]'::jsonb)
  )
$$;
revoke all on function public.kr_registry_stats() from public;
grant execute on function public.kr_registry_stats() to anon, authenticated;

-- ════════ 20261030000000_cold_store_photos.sql ════════
-- KashRoot: real photos of a cold store, added by its owner, so a farmer sees
-- the store as it is beside the drawing, the 3D view and the walk inside.
--   rental_listings.photos  up to 8 photos: [{src, note}], src a JPEG / PNG /
--                           WebP data URL made smaller on the phone (at most
--                           about 450 KB each), note a few words ("Main door",
--                           "Chamber 2, bins") of at most 80 letters.
-- Read only when a farmer opens the store (never with the list of stores).
-- The owner changes them like the rest of the store ("Owners edit listings");
-- anyone who can see the store sees them ("Anyone browses active listings").
-- Run after 20261029000000_official_registry.sql. Safe to run again.

alter table public.rental_listings add column if not exists photos jsonb;

create or replace function public.kr_store_photos_ok(p jsonb) returns boolean
language sql immutable set search_path = public as $$
  select p is null or (
    jsonb_typeof(p) = 'array'
    and jsonb_array_length(p) <= 8
    and not exists (
      select 1 from jsonb_array_elements(p) x
      where jsonb_typeof(x) <> 'object'
         or jsonb_typeof(x -> 'src') is distinct from 'string'
         or (x ->> 'src') !~ '^data:image/(jpeg|png|webp);base64,'
         or char_length(x ->> 'src') > 460000
         or (x ? 'note' and jsonb_typeof(x -> 'note') not in ('string', 'null'))
         or char_length(coalesce(x ->> 'note', '')) > 80
    )
  )
$$;

alter table public.rental_listings drop constraint if exists rental_listings_photos_check;
alter table public.rental_listings add constraint rental_listings_photos_check check (public.kr_store_photos_ok(photos));

notify pgrst, 'reload schema';

-- ════════ 20261031000000_setup_check.sql ════════
-- KashRoot: Setup check — which parts of the database setup have been run.
-- One row per migration file: its step, the part of KashRoot it serves, the
-- file name, and "yes" or "NO". Each row looks for the newest thing that file
-- makes (a table, column, function or a function's new shape), so a file that
-- stopped half way shows "NO".
--   Admin portal → Setup check calls it; RUN_THIS_ONCE.sql ends with the same rows.
-- It only reads the database's own catalogue (names of tables, columns and
-- functions): no people, bookings or money. Admins only from the website.
-- Every new migration adds its row here (and to RUN_THIS_ONCE.sql).
-- Run after 20261030000000_cold_store_photos.sql. Safe to run again.

create or replace function public.kr_setup_has_column(p_table text, p_column text) returns boolean
language sql stable set search_path = public as $$
  select exists (
    select 1 from pg_attribute
     where attrelid = to_regclass('public.' || p_table) and attname = p_column and attnum > 0 and not attisdropped
  )
$$;

-- A public function by name; with p_text, one whose result type or body mentions it.
create or replace function public.kr_setup_has_function(p_name text, p_text text default null) returns boolean
language sql stable set search_path = public as $$
  select exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname = p_name
       and (p_text is null or pg_get_function_result(p.oid) ilike '%' || p_text || '%' or p.prosrc ilike '%' || p_text || '%')
  )
$$;
revoke all on function public.kr_setup_has_column(text, text) from public, anon, authenticated;
revoke all on function public.kr_setup_has_function(text, text) from public, anon, authenticated;

-- The rows themselves, for the SQL Editor (RUN_THIS_ONCE.sql) and for kr_setup_status.
create or replace function public.kr_setup_rows() returns table (step int, part text, file text, done text)
language sql stable security definer set search_path = public as $$
  select s.step, s.part, s.file, case when s.ok then 'yes' else 'NO' end
  from (values
    (1,  'TrueScan batches',            '20261010000000_fertilizer_batches.sql',         to_regclass('public.fertilizer_batches') is not null),
    (2,  'Core: portals, rentals, shop', '20261011000000_kashroot_core.sql',              public.kr_setup_has_function('kr_admin_stats')),
    (3,  'Mandi rates',                 '20261012000000_mandi_rates.sql',                to_regclass('public.mandi_rates') is not null),
    (4,  'Contributors and pay',        '20261013000000_contributors.sql',               public.kr_setup_has_function('kr_mark_paid')),
    (5,  'Trust and security (KYC)',    '20261014000000_trust_and_security.sql',         public.kr_setup_has_column('batch_reports', 'phone')),
    (6,  'Admin team',                  '20261015000000_admin_team.sql',                 public.kr_setup_has_function('kr_admin_team')),
    (7,  'Admin: accounts',             '20261016000000_admin_accounts.sql',             public.kr_setup_has_function('kr_admin_accounts')),
    (8,  'Security log',                '20261017000000_security_log.sql',               public.kr_setup_has_function('kr_log_admin_sign_in')),
    (9,  'Admin: last active',          '20261018000000_accounts_last_active.sql',       public.kr_setup_has_function('kr_admin_accounts', 'last_active_at')),
    (10, 'Cold store: map',             '20261020000000_cold_store_map.sql',             to_regclass('public.cold_slot_bookings') is not null),
    (11, 'Cold store: chamber size',    '20261021000000_cold_chamber_size.sql',          public.kr_setup_has_column('cold_chambers', 'size')),
    (12, 'Cold store: shared places',   '20261022000000_cold_shared_places.sql',         public.kr_setup_has_column('cold_slot_bookings', 'boxes')),
    (13, 'Cold store: directory',       '20261023000000_cold_store_directory.sql',       public.kr_setup_has_function('kr_directory_import')),
    (14, 'Cold store: suggestions',     '20261024000000_cold_store_suggestions.sql',     public.kr_setup_has_column('cold_store_directory', 'status')),
    (15, 'Cold store: owner wizard',    '20261025000000_cold_store_details.sql',         public.kr_setup_has_function('kr_save_cold_chambers') and public.kr_setup_has_column('cold_chambers', 'rate') and public.kr_setup_has_column('rental_listings', 'building')),
    (16, 'Cold store: pay and receipt', '20261025100000_cold_booking_pay.sql',           public.kr_setup_has_function('kr_cold_receipt')),
    (17, 'Shop orders',                 '20261026000000_shop_orders.sql',                public.kr_setup_has_function('kr_order_driver_ping')),
    (18, 'PAN and sign-in',             '20261027000000_pan_and_signin.sql',             public.kr_setup_has_function('kr_admin_accounts', 'pan_last4')),
    (19, 'Buyer shop: verified sellers', '20261028000000_buyer_shop_verified_sellers.sql', public.kr_setup_has_function('kr_verified_sellers', 'identity_checks')),
    (20, 'TrueScan official lists',     '20261029000000_official_registry.sql',          public.kr_setup_has_function('kr_registry_stats')),
    (21, 'Cold store: photos',          '20261030000000_cold_store_photos.sql',          public.kr_setup_has_function('kr_store_photos_ok')),
    (22, 'Setup check',                 '20261031000000_setup_check.sql',                public.kr_setup_has_function('kr_setup_status')),
    (23, 'Last good copy of sources',   '20261101000000_source_cache.sql',               public.kr_setup_has_function('kr_cache_get')),
    (24, 'Assistant answer bank',       '20261102000000_assistant_answers.sql',          public.kr_setup_has_function('kr_answer_match')),
    (25, 'Shared rate limits',          '20261103000000_rate_limits.sql',                public.kr_setup_has_function('kr_rate_hit')),
    (26, 'Admin code kept with bcrypt', '20261104000000_admin_code_bcrypt.sql',          public.kr_setup_has_function('kr_code_matches')),
    (27, 'Help & support desk',         '20261105000000_support_desk.sql',               public.kr_setup_has_function('kr_support_open')),
    (28, 'Security hardening',          '20261106000000_security_hardening.sql',         public.kr_setup_has_function('kr_log_event')),
    (29, 'Phones only when signed in',  '20261107000000_private_phones.sql',             public.kr_setup_has_function('kr_hide_from_anon') and not has_column_privilege('anon', 'public.market_listings', 'phone', 'select')),
    (30, 'Emails from support',         '20261108000000_email_outbox.sql',               public.kr_setup_has_function('kr_email_claim')),
    (31, 'Help requests: follow-up',    '20261109000000_support_tracking.sql',           public.kr_setup_has_function('kr_support_feedback')),
    (32, 'Sign-in lock notices',        '20261110000000_signin_lockout.sql',             public.kr_setup_has_function('kr_email_enqueue_email')),
    (33, 'Admin two-step sign-in',      '20261111000000_admin_mfa.sql',                  public.kr_setup_has_function('kr_has_mfa')),
    (34, 'Security gate',               '20261112000000_security_gate.sql',              exists (select 1 from pg_constraint c where c.conname = 'security_events_kind_check' and pg_get_constraintdef(c.oid) like '%gate_passed%')),
    (35, 'Super Admin and audit log',   '20261113000000_super_admin.sql',                public.kr_setup_has_function('kr_super_overview')),
    (36, 'Gate: ask everyone to tap',   '20261114000000_gate_tap.sql',                   public.kr_setup_has_function('kr_gate_settings')),
    (37, 'Business Owner consoles',     '20261115000000_business_consoles.sql',          public.kr_setup_has_function('kr_org_create')),
    (38, 'Businesses run cold stores',  '20261116000000_business_listings.sql',         public.kr_setup_has_function('kr_org_attach_listing')),
    (39, 'KashRoot team access',        '20261117000000_kashroot_team.sql',               public.kr_setup_has_function('kr_team_can')),
    (40, 'Businesses run shop orders',  '20261118000000_business_orders.sql',             public.kr_setup_has_function('kr_order_assign_driver')),
    (41, 'Two-step to change payouts',  '20261119000000_payout_two_step.sql',             exists (select 1 from pg_policies where tablename = 'payout_accounts' and policyname = 'Two-step before changing payout details')),
    (42, 'Tracking: trips that cannot be stopped', '20261120000000_trip_lock.sql',  public.kr_setup_has_function('kr_driver_start')),
    (43, 'Shop: packing layers & live capture',    '20261121000000_listing_packing_layers.sql',     public.kr_setup_has_column('market_listings', 'packing_layers')),
    (44, 'Orders: live GPS & escrow',              '20261122000000_order_live_gps_escrow.sql',      public.kr_setup_has_column('market_orders', 'escrow_status')),
    (45, 'Ecosystem: trips, photo audit, universal prices', '20261112000001_kashroot_ecosystem_phases.sql', to_regclass('public.shipment_tracking_trips') is not null),
    (46, 'Master upgrade: GPS fleet, photo audit v2, prices v2', '20261112000002_kashroot_master_upgrade.sql', public.kr_setup_has_column('shipment_tracking_trips', 'route_history') and to_regclass('public.authorized_fleet') is not null),
    (47, 'Orders: hub pickup workflow', '20261123000000_hub_pickup_workflow.sql', public.kr_setup_has_column('market_orders', 'pickup_stage')),
    (48, 'Admin: hub desk (pickup stages in the order list)', '20261124000000_admin_pickup_view.sql', exists (select 1 from pg_proc p where p.proname = 'kr_admin_orders' and p.pronamespace = 'public'::regnamespace and pg_get_functiondef(p.oid) like '%pickup_stage%')),
    (49, 'TrueScan: official lists kept up to date', '20261125000000_official_feeds.sql', to_regclass('public.official_feeds') is not null),
    (50, 'No invented defaults (trip route, PIN 1234, district)', '20261126000000_no_fake_defaults.sql', not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'gps_shipments' and column_name = 'buyer_access_pin' and column_default is not null)),
    (51, 'Hub: Orders is a section the Super Admin ticks (order list fixed)', '20261127000000_hub_orders_section.sql', exists (select 1 from pg_constraint c join pg_class t on t.oid = c.conrelid join pg_namespace n on n.oid = t.relnamespace where n.nspname = 'public' and t.relname = 'team_sections' and c.conname = 'team_sections_section_check' and pg_get_constraintdef(c.oid) like '%''orders''%')),
    (52, 'Soil and lab tests: labs, bookings, reports, expert advice', '20261128000000_soil_lab_tests.sql', to_regclass('public.lab_bookings') is not null and to_regclass('public.lab_reports') is not null),
    (53, 'Order emails: new order, pickup vehicle, hub, on the road, delivered', '20261129000000_order_notifications.sql', exists (select 1 from pg_trigger where tgname = 'market_orders_email_new' and not tgisinternal)),
    (54, 'Hub alerts: the KashRoot hub is told when an order comes and when boxes are packed', '20261130000000_hub_order_alerts.sql', exists (select 1 from pg_trigger where tgname = 'market_orders_email_hub_new' and not tgisinternal)),
    (55, 'Closed tables: tracking, cold-store and business tables are server-only; payout accounts are not readable', '20261201000000_close_open_tables.sql', public.kr_setup_has_function('kr_close_table') and not exists (select 1 from information_schema.role_table_grants g where g.grantee = 'anon' and g.table_schema = 'public' and g.table_name = 'drivers' and g.privilege_type = 'SELECT') and not exists (select 1 from information_schema.column_privileges c where c.grantee = 'anon' and c.table_schema = 'public' and c.table_name = 'market_listings' and c.column_name = 'bank_account_no' and c.privilege_type = 'SELECT')),
    (56, 'Cold store: sharing a bin needs the first farmer''s yes', '20261202000000_cold_share_consent.sql', to_regclass('public.cold_share_requests') is not null and public.kr_setup_has_function('kr_cold_share_decide')),
    (57, 'Saved on the server: people, sign-ins, dealer stock and licences, planner, cart, unfinished setups', '20261203000000_saved_on_server.sql', to_regclass('public.profiles') is not null and to_regclass('public.saved_state') is not null and public.kr_setup_has_function('kr_note_signin') and exists (select 1 from pg_trigger where tgname = 'kr_profile_sync' and not tgisinternal)),
    (58, 'Lab reports and dealer licences can be Rich Text (.rtf) files, checked for safety', '20261212000000_rich_text_files.sql', public.kr_setup_has_function('kr_doc_file_ok'))
  ) as s(step, part, file, ok)
  order by s.step
$$;
revoke all on function public.kr_setup_rows() from public, anon, authenticated;

-- Admin portal → Setup check. Admins only (kr_has_role from 20261011000000_kashroot_core.sql).
create or replace function public.kr_setup_status() returns table (step int, part text, file text, done text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only KashRoot admins can see this'; end if;
  return query select * from public.kr_setup_rows();
end $$;
revoke all on function public.kr_setup_status() from public, anon;
grant execute on function public.kr_setup_status() to authenticated;

notify pgrst, 'reload schema';

-- ════════ 20261101000000_source_cache.sql ════════
-- KashRoot: the last good answer from each outside source (weather from
-- Open-Meteo, mandi prices from Agmarknet / data.gov.in, the NHB and
-- OpenStreetMap cold store lists), kept with the time it was read. When a
-- source is down, the site shows this copy with "last updated …" instead of
-- an error. Shared by every server instance and kept across deployments.
--   source_cache  key (e.g. "mandi:Jammu And Kashmir|Apple"), body, fetched_at
-- Only the KashRoot server writes or reads it: both functions need the
-- server's secret (KYC_DB_SECRET in Vercel, made by kr_kyc_secret() in
-- 20261014000000_trust_and_security.sql). No table access for anyone.
-- Public data only; weather is kept by place rounded to about 1 km, never a
-- person's exact position. Rows unused for 30 days go; at most 5,000 rows.
-- Run after 20261031000000_setup_check.sql. Safe to run again.

create table if not exists public.source_cache (
  key        text primary key check (char_length(key) between 1 and 200),
  body       jsonb not null,
  fetched_at timestamptz not null,
  saved_at   timestamptz not null default now()
);
create index if not exists source_cache_saved_at on public.source_cache (saved_at);
alter table public.source_cache enable row level security;
revoke all on public.source_cache from anon, authenticated;

create or replace function public.kr_cache_put(p_secret text, p_key text, p_body jsonb, p_fetched_at timestamptz) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  s text;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then return false; end if;
  if p_key is null or char_length(p_key) not between 1 and 200 or p_body is null then return false; end if;
  -- About 2 MB at most (a whole state's mandi reports fit easily).
  if pg_column_size(p_body) > 2000000 then return false; end if;
  insert into public.source_cache (key, body, fetched_at, saved_at)
  values (p_key, p_body, least(coalesce(p_fetched_at, now()), now()), now())
  on conflict (key) do update set body = excluded.body, fetched_at = excluded.fetched_at, saved_at = now();
  delete from public.source_cache where saved_at < now() - interval '30 days';
  delete from public.source_cache where key in (
    select key from public.source_cache order by saved_at desc offset 5000
  );
  return true;
end $$;
revoke all on function public.kr_cache_put(text, text, jsonb, timestamptz) from public;
grant execute on function public.kr_cache_put(text, text, jsonb, timestamptz) to anon, authenticated;

-- {"body": …, "fetched_at": "…"} or null (no copy, or not the server).
create or replace function public.kr_cache_get(p_secret text, p_key text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s text;
  r jsonb;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then return null; end if;
  select jsonb_build_object('body', body, 'fetched_at', fetched_at) into r from public.source_cache where key = p_key;
  return r;
end $$;
revoke all on function public.kr_cache_get(text, text) from public;
grant execute on function public.kr_cache_get(text, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- ════════ 20261102000000_assistant_answers.sql ════════
-- KashRoot assistant: its own answer bank, written or approved by KashRoot's
-- experts. The assistant answers from here first (fast, free, and it works
-- when the AI is down); the AI answers only questions the bank cannot.
--   assistant_answers      an answer in one language (en, hi, ur, ks) with the
--                          ways people ask it, and the expert who wrote or
--                          approved it ("Answer from KashRoot expert …")
--   assistant_suggestions  questions the AI answered, waiting for an expert:
--                          edit and approve into the bank, or discard. No
--                          account is kept with them, and long digit runs
--                          (phone or Aadhaar numbers) are removed first.
-- Experts (staff role EXPERT) and admins manage both in Advisory → Answer
-- bank. Everyone else reaches the bank only through kr_answer_match, which
-- gives the one best approved answer for a question.
-- Run after 20261101000000_source_cache.sql. Safe to run again.

create schema if not exists extensions;
create extension if not exists pg_trgm with schema extensions;

create or replace function public.kr_is_editor() returns boolean
language sql stable security definer set search_path = public as $$
  select public.kr_has_role('EXPERT') or public.kr_has_role('ADMIN')
$$;
revoke all on function public.kr_is_editor() from public, anon;
grant execute on function public.kr_is_editor() to authenticated;

-- The same question written another way still matches: lower case, no punctuation, single spaces.
create or replace function public.kr_question_norm(p text) returns text
language sql immutable set search_path = public as $$
  select btrim(regexp_replace(regexp_replace(lower(coalesce(p, '')), '[^[:alnum:][:space:]]+', ' ', 'g'), '\s+', ' ', 'g'))
$$;

create table if not exists public.assistant_answers (
  id          uuid primary key default gen_random_uuid(),
  lang        text not null check (lang in ('en', 'hi', 'ur', 'ks')),
  questions   text[] not null check (cardinality(questions) between 1 and 20),
  answer      text not null check (char_length(answer) between 2 and 2000),
  topic       text check (char_length(topic) <= 60),
  origin      text not null default 'expert' check (origin in ('expert', 'ai_reviewed')),
  author_id   uuid references auth.users (id) on delete set null,
  author_name text check (char_length(author_name) <= 80),
  status      text not null default 'approved' check (status in ('approved', 'hidden')),
  uses        integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
alter table public.assistant_answers enable row level security;
revoke all on public.assistant_answers from anon;
grant select, insert, update, delete on public.assistant_answers to authenticated;

drop policy if exists "Experts read the answer bank" on public.assistant_answers;
create policy "Experts read the answer bank" on public.assistant_answers for select to authenticated using (public.kr_is_editor());
drop policy if exists "Experts add answers" on public.assistant_answers;
create policy "Experts add answers" on public.assistant_answers for insert to authenticated with check (public.kr_is_editor());
drop policy if exists "Experts change answers" on public.assistant_answers;
create policy "Experts change answers" on public.assistant_answers for update to authenticated using (public.kr_is_editor()) with check (public.kr_is_editor());
drop policy if exists "Experts remove answers" on public.assistant_answers;
create policy "Experts remove answers" on public.assistant_answers for delete to authenticated using (public.kr_is_editor());

-- Who wrote it is the database's word, never the browser's; each phrasing is kept short and tidy.
create or replace function public.kr_answer_before() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  q text[];
begin
  -- kr_answer_match counting a use: nothing else changes, and it is not an edit.
  if tg_op = 'UPDATE' and new.uses = old.uses + 1
     and (new.answer, new.questions, new.status, new.lang, coalesce(new.topic, '')) is not distinct from (old.answer, old.questions, old.status, old.lang, coalesce(old.topic, '')) then
    new.updated_at := old.updated_at;
    return new;
  end if;
  select coalesce(array_agg(x), '{}') into q
    from (select distinct left(btrim(t), 300) as x from unnest(new.questions) t where btrim(coalesce(t, '')) <> '') s;
  if cardinality(q) = 0 then raise exception 'Write at least one way people ask this question.'; end if;
  new.questions := q;
  new.answer := btrim(new.answer);
  new.updated_at := now();
  if tg_op = 'INSERT' then
    new.author_id := auth.uid();
    new.author_name := left(coalesce(
      (select nullif(btrim(u.raw_user_meta_data ->> 'full_name'), '') from auth.users u where u.id = auth.uid()),
      'KashRoot expert'), 80);
    new.uses := 0;
    new.created_at := now();
  else
    new.author_id := old.author_id;
    new.author_name := old.author_name;
    new.created_at := old.created_at;
    new.uses := old.uses;
  end if;
  return new;
end $$;
drop trigger if exists kr_answer_before on public.assistant_answers;
create trigger kr_answer_before before insert or update on public.assistant_answers for each row execute function public.kr_answer_before();

create table if not exists public.assistant_suggestions (
  id         bigserial primary key,
  lang       text not null check (lang in ('en', 'hi', 'ur', 'ks')),
  question   text not null check (char_length(question) between 2 and 600),
  reply      text not null check (char_length(reply) between 1 and 4000),
  asked      integer not null default 1,
  status     text not null default 'pending' check (status in ('pending', 'approved', 'discarded')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists assistant_suggestions_pending on public.assistant_suggestions (status, updated_at desc);
alter table public.assistant_suggestions enable row level security;
revoke all on public.assistant_suggestions from anon;
grant select, update on public.assistant_suggestions to authenticated;
drop policy if exists "Experts read suggestions" on public.assistant_suggestions;
create policy "Experts read suggestions" on public.assistant_suggestions for select to authenticated using (public.kr_is_editor());
drop policy if exists "Experts close suggestions" on public.assistant_suggestions;
create policy "Experts close suggestions" on public.assistant_suggestions for update to authenticated using (public.kr_is_editor()) with check (public.kr_is_editor());

-- The KashRoot server (KYC_DB_SECRET) adds a question the AI answered. The same
-- question asked again counts up instead of adding a row. At most 2,000 wait.
create or replace function public.kr_suggest_answer(p_secret text, p_lang text, p_question text, p_reply text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  s text;
  q text := btrim(regexp_replace(left(coalesce(p_question, ''), 600), '\d{7,}', '…', 'g'));
  r text := btrim(regexp_replace(left(coalesce(p_reply, ''), 4000), '\d{10,}', '…', 'g'));
  n text;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then return false; end if;
  if p_lang not in ('en', 'hi', 'ur', 'ks') or char_length(q) < 2 or char_length(r) < 1 then return false; end if;
  n := public.kr_question_norm(q);
  update public.assistant_suggestions
     set asked = asked + 1, reply = r, updated_at = now()
   where status = 'pending' and lang = p_lang and public.kr_question_norm(question) = n;
  if not found then
    insert into public.assistant_suggestions (lang, question, reply) values (p_lang, q, r);
    delete from public.assistant_suggestions where id in (
      select id from public.assistant_suggestions where status = 'pending' order by updated_at desc offset 2000
    );
  end if;
  return true;
end $$;
revoke all on function public.kr_suggest_answer(text, text, text, text) from public;
grant execute on function public.kr_suggest_answer(text, text, text, text) to anon, authenticated;

-- The assistant: the best approved answer for a question, in this language
-- or else in English (to be translated), when it is close enough. Counts a use.
create or replace function public.kr_answer_match(p_query text, p_lang text)
returns table (id uuid, lang text, answer text, author_name text, origin text, score real)
language plpgsql security definer set search_path = public, extensions as $$
declare
  q text := public.kr_question_norm(left(p_query, 600));
  best record;
begin
  if char_length(q) < 3 then return; end if;
  select s.* into best
    from (
      select a.id, a.lang, a.answer, a.author_name, a.origin,
             (select max(extensions.similarity(public.kr_question_norm(x), q)) from unnest(a.questions) x)::real as score
        from public.assistant_answers a
       where a.status = 'approved' and a.lang in (p_lang, 'en')
    ) s
   where s.score >= 0.6
   order by (s.lang = p_lang) desc, s.score desc
   limit 1;
  if best.id is null then return; end if;
  update public.assistant_answers a set uses = a.uses + 1 where a.id = best.id;
  id := best.id; lang := best.lang; answer := best.answer; author_name := best.author_name; origin := best.origin; score := best.score;
  return next;
end $$;
revoke all on function public.kr_answer_match(text, text) from public;
grant execute on function public.kr_answer_match(text, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- ════════ 20261103000000_rate_limits.sql ════════
-- KashRoot: rate limits shared by every server instance (lib/server/sharedLimit).
-- Each Vercel instance used to count only its own requests, so a burst spread
-- over instances got several times the limit. Now the count is kept here:
--   rate_buckets  key (e.g. "otp-send:phone:98…" or "photo-day:all"), the
--                 window it counts in, and how many so far.
-- kr_rate_hit counts one request and says whether the limit is passed. Only
-- the KashRoot server calls it (KYC_DB_SECRET in Vercel); nobody can read or
-- change the table. Keys are hashed by the server, so no phone number or
-- email is kept here. Old windows are cleared as it goes.
-- Run after 20261102000000_assistant_answers.sql. Safe to run again.

create table if not exists public.rate_buckets (
  key        text primary key check (char_length(key) between 1 and 200),
  started_at timestamptz not null,
  hits       integer not null default 0
);
create index if not exists rate_buckets_started on public.rate_buckets (started_at);
alter table public.rate_buckets enable row level security;
revoke all on public.rate_buckets from anon, authenticated;

-- True when this request is over `p_max` in the window of `p_window` seconds.
create or replace function public.kr_rate_hit(p_secret text, p_key text, p_max integer, p_window integer) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  s text;
  n integer;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  -- Without the server's secret nothing is counted (and nothing is refused).
  if s is null or p_secret is null or p_secret <> s then return false; end if;
  if p_key is null or char_length(p_key) not between 1 and 200 or p_max < 1 or p_window not between 1 and 86400 then return false; end if;
  insert into public.rate_buckets as b (key, started_at, hits) values (p_key, now(), 1)
  on conflict (key) do update
    set hits = case when b.started_at < now() - make_interval(secs => p_window) then 1 else b.hits + 1 end,
        started_at = case when b.started_at < now() - make_interval(secs => p_window) then now() else b.started_at end
  returning hits into n;
  -- Now and then: windows that ended over a day ago.
  if random() < 0.02 then delete from public.rate_buckets where started_at < now() - interval '1 day 1 hour'; end if;
  return n > p_max;
end $$;
revoke all on function public.kr_rate_hit(text, text, integer, integer) from public;
grant execute on function public.kr_rate_hit(text, text, integer, integer) to anon, authenticated;

notify pgrst, 'reload schema';

-- ════════ 20261104000000_admin_code_bcrypt.sql ════════
-- KashRoot: the admin's own code (Admin portal lock) kept with bcrypt.
-- It was a salted hash of 5,000 rounds of SHA-256: not plain text, and the
-- table is closed to everyone, but SHA-256 is fast to guess offline if the
-- database ever leaked. bcrypt (pgcrypto, cost 11) is built to be slow.
-- (argon2 is not available inside Postgres; the code is checked here.)
--   new and changed codes: bcrypt
--   an existing code: still accepted, and saved again with bcrypt the next
--   time its admin unlocks with it — nobody has to reset their code.
-- The 5-wrong-tries lockout and 12-hour unlock stay as they were.
-- Run after 20261103000000_rate_limits.sql. Safe to run again.

create extension if not exists pgcrypto with schema extensions;

-- Does this code match what is kept? (bcrypt, or the older SHA-256 rounds.)
create or replace function public.kr_code_matches(p_lock public.admin_lock, p_code text) returns boolean
language plpgsql stable set search_path = public, extensions as $$
begin
  if p_code is null or p_lock.code_hash is null then return false; end if;
  if p_lock.code_hash like '$2%' then return crypt(p_code, p_lock.code_hash) = p_lock.code_hash; end if;
  return public.kr_hash_code(p_lock.salt, p_code) = p_lock.code_hash;
end $$;
revoke all on function public.kr_code_matches(public.admin_lock, text) from public, anon, authenticated;

create or replace function public.kr_code_bcrypt(p_code text) returns text
language sql volatile set search_path = public, extensions as $$
  select crypt(p_code, gen_salt('bf', 11))
$$;
revoke all on function public.kr_code_bcrypt(text) from public, anon, authenticated;

-- First time: set the code. Later: change it (needs the current code too).
create or replace function public.kr_admin_set_code(p_new text, p_old text default null) returns void
language plpgsql security definer set search_path = public as $$
declare l public.admin_lock;
begin
  if not public.kr_is_admin_account() then raise exception 'Only an admin can do this'; end if;
  if public.kr_session_id() is null then raise exception 'Sign in again'; end if;
  if p_new is null or char_length(p_new) < 6 or char_length(p_new) > 32 or p_new !~ '^[A-Za-z0-9@#$%&*!?._-]+$' then
    raise exception 'The admin code must be 6 to 32 letters, numbers or symbols';
  end if;
  select * into l from public.admin_lock where user_id = auth.uid();
  if found then
    if not public.kr_admin_unlocked() or not public.kr_code_matches(l, p_old) then
      raise exception 'Enter your current admin code to change it';
    end if;
  end if;
  insert into public.admin_lock (user_id, salt, code_hash, failed, locked_until, updated_at)
  values (auth.uid(), 'bcrypt', public.kr_code_bcrypt(p_new), 0, null, now())
  on conflict (user_id) do update set salt = excluded.salt, code_hash = excluded.code_hash, failed = 0, locked_until = null, updated_at = now();
  insert into public.admin_unlocks (session_id, user_id, expires_at) values (public.kr_session_id(), auth.uid(), now() + interval '12 hours')
  on conflict (session_id) do update set user_id = excluded.user_id, expires_at = excluded.expires_at;
end $$;

-- Enter the code for this sign-in (lasts 12 hours). 'unlocked' | 'wrong' | 'blocked' | 'no_code'
create or replace function public.kr_admin_unlock(p_code text) returns text
language plpgsql security definer set search_path = public as $$
declare l public.admin_lock;
begin
  if not public.kr_is_admin_account() then raise exception 'Only an admin can do this'; end if;
  if public.kr_session_id() is null then raise exception 'Sign in again'; end if;
  select * into l from public.admin_lock where user_id = auth.uid() for update;
  if not found then return 'no_code'; end if;
  if l.locked_until is not null and l.locked_until > now() then return 'blocked'; end if;
  if not public.kr_code_matches(l, p_code) then
    update public.admin_lock
       set failed = case when failed + 1 >= 5 then 0 else failed + 1 end,
           locked_until = case when failed + 1 >= 5 then now() + interval '15 minutes' else locked_until end
     where user_id = auth.uid();
    return case when l.failed + 1 >= 5 then 'blocked' else 'wrong' end;
  end if;
  -- The right code: an older SHA-256 one is kept with bcrypt from now on.
  update public.admin_lock
     set failed = 0, locked_until = null,
         salt = case when code_hash like '$2%' then salt else 'bcrypt' end,
         code_hash = case when code_hash like '$2%' then code_hash else public.kr_code_bcrypt(p_code) end
   where user_id = auth.uid();
  delete from public.admin_unlocks where expires_at < now();
  insert into public.admin_unlocks (session_id, user_id, expires_at) values (public.kr_session_id(), auth.uid(), now() + interval '12 hours')
  on conflict (session_id) do update set user_id = excluded.user_id, expires_at = excluded.expires_at;
  return 'unlocked';
end $$;

notify pgrst, 'reload schema';

-- ════════ 20261105000000_support_desk.sql ════════
-- KashRoot: Help & Support for every customer — also for someone who cannot
-- sign in (app/support, app/api/support).
--   support_requests  one request: who (name, phone to call back, the account
--                     when signed in), the topic (sign-in, payment, order…),
--                     their words, and its status (open → answered → closed).
--                     Its code (e.g. H-3F9A2C1B) is what they quote on the phone.
--   support_messages  the conversation: the customer's notes and KashRoot's replies.
-- Opening a request, checking one by code + phone, and adding a note go only
-- through the KashRoot server (KYC_DB_SECRET in Vercel), which limits how
-- often; a signed-in person reads their own requests; admins read all and
-- reply (kr_support_reply). Nobody writes the tables directly.
-- Run after 20261104000000_admin_code_bcrypt.sql. Safe to run again.

create table if not exists public.support_requests (
  id         uuid primary key default gen_random_uuid(),
  code       text not null unique,
  user_id    uuid references auth.users (id) on delete set null,
  name       text not null check (char_length(name) between 1 and 80),
  phone      text not null check (phone ~ '^[6-9][0-9]{9}$'),
  email      text check (email is null or char_length(email) <= 120),
  topic      text not null check (topic in ('login', 'payment', 'order', 'cold_storage', 'selling', 'other')),
  portal     text check (portal is null or char_length(portal) <= 30),
  lang       text not null default 'en' check (lang in ('en', 'hi', 'ur', 'ks')),
  message    text not null check (char_length(message) between 5 and 2000),
  status     text not null default 'open' check (status in ('open', 'answered', 'closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists support_requests_status on public.support_requests (status, updated_at desc);
create index if not exists support_requests_user on public.support_requests (user_id);

create table if not exists public.support_messages (
  id          bigint generated always as identity primary key,
  request_id  uuid not null references public.support_requests (id) on delete cascade,
  author      text not null check (author in ('customer', 'kashroot')),
  author_name text check (author_name is null or char_length(author_name) <= 80),
  body        text not null check (char_length(body) between 1 and 2000),
  created_at  timestamptz not null default now()
);
create index if not exists support_messages_request on public.support_messages (request_id, created_at);

alter table public.support_requests enable row level security;
alter table public.support_messages enable row level security;
revoke all on public.support_requests from anon, authenticated;
revoke all on public.support_messages from anon, authenticated;
grant select on public.support_requests to authenticated;
grant select on public.support_messages to authenticated;

drop policy if exists "Own requests, admins see all" on public.support_requests;
create policy "Own requests, admins see all" on public.support_requests for select to authenticated
  using (user_id = auth.uid() or public.kr_has_role('ADMIN'));
drop policy if exists "Messages of own requests, admins see all" on public.support_messages;
create policy "Messages of own requests, admins see all" on public.support_messages for select to authenticated
  using (public.kr_has_role('ADMIN') or exists (select 1 from public.support_requests r where r.id = request_id and r.user_id = auth.uid()));

-- Open a request (the KashRoot server only). The account is the caller's when signed in. Returns its code.
create or replace function public.kr_support_open(p_secret text, p_name text, p_phone text, p_email text, p_topic text, p_portal text, p_lang text, p_message text) returns text
language plpgsql security definer set search_path = public as $$
declare
  s text;
  c text;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then raise exception 'not allowed' using errcode = '42501'; end if;
  loop
    c := 'H-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    exit when not exists (select 1 from public.support_requests where code = c);
  end loop;
  insert into public.support_requests (code, user_id, name, phone, email, topic, portal, lang, message)
  values (c, auth.uid(), btrim(p_name), p_phone, nullif(btrim(coalesce(p_email, '')), ''), p_topic, nullif(btrim(coalesce(p_portal, '')), ''),
          coalesce(nullif(p_lang, ''), 'en'), btrim(p_message));
  return c;
end $$;
revoke all on function public.kr_support_open(text, text, text, text, text, text, text, text) from public;
grant execute on function public.kr_support_open(text, text, text, text, text, text, text, text) to anon, authenticated;

-- A request by its code and the phone it was opened with (the KashRoot server only): status and the conversation.
create or replace function public.kr_support_status(p_secret text, p_code text, p_phone text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s text;
  r public.support_requests;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then raise exception 'not allowed' using errcode = '42501'; end if;
  select * into r from public.support_requests where code = upper(btrim(p_code)) and phone = p_phone;
  if not found then return null; end if;
  return jsonb_build_object(
    'code', r.code, 'topic', r.topic, 'status', r.status, 'created_at', r.created_at, 'message', r.message,
    'messages', coalesce((select jsonb_agg(jsonb_build_object('author', m.author, 'author_name', m.author_name, 'body', m.body, 'created_at', m.created_at) order by m.created_at)
                          from public.support_messages m where m.request_id = r.id), '[]'::jsonb));
end $$;
revoke all on function public.kr_support_status(text, text, text) from public;
grant execute on function public.kr_support_status(text, text, text) to anon, authenticated;

-- The customer adds a note (the KashRoot server only): the request opens again.
create or replace function public.kr_support_add(p_secret text, p_code text, p_phone text, p_body text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  s text;
  rid uuid;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then raise exception 'not allowed' using errcode = '42501'; end if;
  select id into rid from public.support_requests where code = upper(btrim(p_code)) and phone = p_phone;
  if rid is null then return false; end if;
  insert into public.support_messages (request_id, author, body) values (rid, 'customer', btrim(p_body));
  update public.support_requests set status = 'open', updated_at = now() where id = rid;
  return true;
end $$;
revoke all on function public.kr_support_add(text, text, text, text) from public;
grant execute on function public.kr_support_add(text, text, text, text) to anon, authenticated;

-- KashRoot replies (admins only); `p_close` closes the request, else it is answered.
create or replace function public.kr_support_reply(p_id uuid, p_body text, p_close boolean) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only KashRoot admins can reply.' using errcode = '42501'; end if;
  if not exists (select 1 from public.support_requests where id = p_id) then return false; end if;
  if char_length(btrim(coalesce(p_body, ''))) > 0 then
    insert into public.support_messages (request_id, author, author_name, body) values (p_id, 'kashroot', 'KashRoot support', btrim(p_body));
  end if;
  update public.support_requests set status = case when p_close then 'closed' else 'answered' end, updated_at = now() where id = p_id;
  return true;
end $$;
revoke all on function public.kr_support_reply(uuid, text, boolean) from public;
grant execute on function public.kr_support_reply(uuid, text, boolean) to authenticated;

notify pgrst, 'reload schema';

-- ════════ 20261106000000_security_hardening.sql ════════
-- KashRoot: security hardening.
--   1. kr_rate_peek: read a shared rate-limit count without adding to it, so
--      wrong passwords can be counted across every server instance
--      (lib/server/sharedLimit, app/api/supabase proxy).
--   2. security_events: what the server saw — sign-ins (right and wrong),
--      sign-ups, reset emails, requests refused for going too fast, API errors —
--      with the network and account only as hashes (never an IP address, email
--      or phone). Written only by the KashRoot server (KYC_DB_SECRET); read only
--      by admins (Admin → Security). Kept 30 days.
--   3. kr_image_ok: an uploaded photo must really be a JPEG, PNG or WebP
--      image (its first bytes are checked, not just its name), so no SVG or
--      other file with script can be stored as a "photo". Used by every photo
--      column; rows already saved are not re-checked until they are changed.
-- Run after 20261105000000_support_desk.sql. Safe to run again.

-- ── 1. Read a shared count ──
create or replace function public.kr_rate_peek(p_secret text, p_key text, p_window integer) returns integer
language plpgsql security definer set search_path = public as $$
declare
  s text;
  n integer;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then return 0; end if;
  select case when started_at < now() - make_interval(secs => p_window) then 0 else hits end into n
    from public.rate_buckets where key = p_key;
  return coalesce(n, 0);
end $$;
revoke all on function public.kr_rate_peek(text, text, integer) from public;
grant execute on function public.kr_rate_peek(text, text, integer) to anon, authenticated;

-- A count back to nothing (a right password clears the wrong ones before it).
create or replace function public.kr_rate_clear(p_secret text, p_key text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  s text;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then return false; end if;
  delete from public.rate_buckets where key = p_key;
  return true;
end $$;
revoke all on function public.kr_rate_clear(text, text) from public;
grant execute on function public.kr_rate_clear(text, text) to anon, authenticated;

-- ── 2. Security events ──
create table if not exists public.security_events (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  kind       text not null check (kind in ('signin_ok', 'signin_fail', 'signin_paused', 'signup', 'signup_paused', 'reset_email', 'email_paused', 'rate_limited', 'api_error', 'bot_check_failed', 'forbidden')),
  ip_hash    text check (ip_hash is null or char_length(ip_hash) <= 40),
  actor_hash text check (actor_hash is null or char_length(actor_hash) <= 40),
  path       text check (path is null or char_length(path) <= 120),
  status     integer,
  detail     text check (detail is null or char_length(detail) <= 300)
);
create index if not exists security_events_at on public.security_events (at desc);
create index if not exists security_events_kind on public.security_events (kind, at desc);
alter table public.security_events enable row level security;
revoke all on public.security_events from anon, authenticated;
grant select on public.security_events to authenticated;
drop policy if exists "Admins read security events" on public.security_events;
create policy "Admins read security events" on public.security_events for select to authenticated using (public.kr_has_role('ADMIN'));

create or replace function public.kr_log_event(p_secret text, p_kind text, p_ip text, p_actor text, p_path text, p_status integer, p_detail text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  s text;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then return false; end if;
  insert into public.security_events (kind, ip_hash, actor_hash, path, status, detail)
  values (p_kind, left(p_ip, 40), left(p_actor, 40), left(p_path, 120), p_status, left(p_detail, 300));
  -- Now and then: older than 30 days goes.
  if random() < 0.01 then delete from public.security_events where at < now() - interval '30 days'; end if;
  return true;
exception when check_violation then
  return false;
end $$;
revoke all on function public.kr_log_event(text, text, text, text, text, integer, text) from public;
grant execute on function public.kr_log_event(text, text, text, text, text, integer, text) to anon, authenticated;

-- Admin → Security: the last `p_hours` at a glance — how many of each kind, and
-- the networks (hashed) refused or failing most, to spot a bot or a guessing attack.
create or replace function public.kr_security_summary(p_hours integer default 24)
returns table (kind text, events bigint, networks bigint, top_network text, top_count bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only KashRoot admins can see this.' using errcode = '42501'; end if;
  return query
    with recent as (select * from public.security_events e where e.at > now() - make_interval(hours => least(greatest(p_hours, 1), 720))),
    per as (select r.kind, r.ip_hash, count(*) as n from recent r group by r.kind, r.ip_hash),
    top as (select distinct on (p.kind) p.kind, p.ip_hash, p.n from per p order by p.kind, p.n desc)
    select r.kind, count(*)::bigint, count(distinct r.ip_hash)::bigint, t.ip_hash, t.n::bigint
      from recent r left join top t on t.kind = r.kind
     group by r.kind, t.ip_hash, t.n
     order by count(*) desc;
end $$;
revoke all on function public.kr_security_summary(integer) from public, anon;
grant execute on function public.kr_security_summary(integer) to authenticated;

-- ── 3. Photos must be real images ──
create or replace function public.kr_image_ok(p text, p_max integer default 600000) returns boolean
language plpgsql immutable set search_path = public as $$
declare
  head bytea;
begin
  if p is null then return true; end if;
  if char_length(p) > p_max or p !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]{16}' then return false; end if;
  begin
    head := decode(substr(p, position(',' in p) + 1, 16), 'base64');
  exception when others then
    return false;
  end;
  return substring(head from 1 for 3) = '\xffd8ff'::bytea                                                  -- JPEG
      or substring(head from 1 for 8) = '\x89504e470d0a1a0a'::bytea                                        -- PNG
      or (substring(head from 1 for 4) = '\x52494646'::bytea and substring(head from 9 for 4) = '\x57454250'::bytea); -- WebP
end $$;

create or replace function public.kr_photos_ok(p text[]) returns boolean
language sql immutable set search_path = public as $$
  select p is null or (
    cardinality(p) <= 3
    and not exists (select 1 from unnest(p) x where x is null or not public.kr_image_ok(x, 600000))
  )
$$;

create or replace function public.kr_store_photos_ok(p jsonb) returns boolean
language sql immutable set search_path = public as $$
  select p is null or (
    jsonb_typeof(p) = 'array'
    and jsonb_array_length(p) <= 8
    and not exists (
      select 1 from jsonb_array_elements(p) x
      where jsonb_typeof(x) <> 'object'
         or jsonb_typeof(x -> 'src') is distinct from 'string'
         or not public.kr_image_ok(x ->> 'src', 460000)
         or (x ? 'note' and jsonb_typeof(x -> 'note') not in ('string', 'null'))
         or char_length(coalesce(x ->> 'note', '')) > 80
    )
  )
$$;

-- The single-photo columns: checked for every new or changed photo (not valid = old rows are not re-read now).
alter table public.advisory_requests drop constraint if exists advisory_requests_photo_image;
alter table public.advisory_requests add constraint advisory_requests_photo_image check (public.kr_image_ok(photo)) not valid;
alter table public.market_listings drop constraint if exists market_listings_photo_image;
alter table public.market_listings add constraint market_listings_photo_image check (public.kr_image_ok(photo)) not valid;
alter table public.role_requests drop constraint if exists role_requests_id_photo_image;
alter table public.role_requests add constraint role_requests_id_photo_image check (public.kr_image_ok(id_photo)) not valid;

notify pgrst, 'reload schema';

-- ════════ 20261107000000_private_phones.sql ════════
-- KashRoot: phone numbers only for signed-in people.
-- Sellers', cold-store owners' and managers', Mandi Helpers' and the cold-store
-- directory's phone numbers could be read by anyone, signed in or not — and so
-- collected by scrapers. Now a signed-out visitor (the anon role) can read
-- every column of these tables EXCEPT the phone columns; a signed-in person
-- reads them as before (row-level security still decides which rows). The
-- website shows "Sign in to call" to signed-out visitors (lib/db/phones).
--   kr_hide_from_anon(table, columns)  gives anon SELECT on every other column
--   of the table. A later migration that adds a column to one of these tables
--   must call it again (or anon cannot read the new column) — this file does
--   it at the end for all four, so re-running RUN_THIS_ONCE.sql keeps it right.
-- Run after 20261106000000_security_hardening.sql. Safe to run again.

create or replace function public.kr_hide_from_anon(p_table text, p_hidden text[]) returns void
language plpgsql security definer set search_path = public as $$
declare
  cols text;
begin
  select string_agg(format('%I', c.column_name), ', ' order by c.ordinal_position) into cols
    from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = p_table and c.column_name <> all (p_hidden);
  if cols is null then raise exception 'No table public.%', p_table; end if;
  execute format('revoke select on public.%I from anon', p_table);
  execute format('grant select (%s) on public.%I to anon', cols, p_table);
end $$;
revoke all on function public.kr_hide_from_anon(text, text[]) from public, anon, authenticated;

select public.kr_hide_from_anon('market_listings', array['phone']);
select public.kr_hide_from_anon('rental_listings', array['phone', 'manager_phone']);
select public.kr_hide_from_anon('mandi_rates', array['phone']);
select public.kr_hide_from_anon('cold_store_directory', array['phone']);

notify pgrst, 'reload schema';

-- ════════ 20261108000000_email_outbox.sql ════════
-- KashRoot: emails from the support address (kashrootsupport@gmail.com),
-- sent by the KashRoot server (lib/server/mail) and queued here first, so a
-- failed send is tried again and the whole site stays under Gmail's daily
-- limit (about 500): at most 450 are sent in any 24 hours.
--   email_outbox  one email to send: what kind, to whom (the support inbox, an
--                 account, or the address a help request gave), and its
--                 progress (pending → sent, or failed after 5 tries).
-- What queues one:
--   * a new help request             → the support inbox (trigger)
--   * KashRoot replies in Help desk  → the customer, when they gave an email (trigger)
--   * payout (bank / UPI) details saved or changed → the account (trigger)
--   * password, email or phone changed, a sign-in on a new device → the
--     account (the server, kr_email_enqueue)
-- No email body is kept: only the kind, a reference (a request's code) and a
-- short note (e.g. "Chrome on Android"). Never a password, code, Aadhaar or
-- bank number. Only the KashRoot server queues, takes and marks emails
-- (KYC_DB_SECRET); admins see the counts (Admin → Setup check). Nobody reads
-- or writes the table directly. Sent rows go after 30 days.
-- Also: security_events accepts "email_sent" and "email_failed".
-- Run after 20261107000000_private_phones.sql. Safe to run again.

create table if not exists public.email_outbox (
  id          bigint generated always as identity primary key,
  kind        text not null check (kind in ('help_new', 'help_reply', 'payout_changed', 'password_changed', 'email_changed', 'phone_changed', 'new_signin')),
  user_id     uuid references auth.users (id) on delete cascade,
  to_email    text check (to_email is null or char_length(to_email) <= 120),
  ref         text check (ref is null or char_length(ref) <= 40),
  detail      text check (detail is null or char_length(detail) <= 80),
  status      text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  attempts    integer not null default 0,
  next_try_at timestamptz not null default now(),
  last_error  text check (last_error is null or char_length(last_error) <= 120),
  created_at  timestamptz not null default now(),
  sent_at     timestamptz
);
create index if not exists email_outbox_due on public.email_outbox (status, next_try_at);
create index if not exists email_outbox_sent on public.email_outbox (sent_at) where status = 'sent';
alter table public.email_outbox enable row level security;
revoke all on public.email_outbox from anon, authenticated;

-- ── What queues an email ──
create or replace function public.kr_email_on_help() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.email_outbox (kind, ref) values ('help_new', new.code);
  return new;
end $$;
drop trigger if exists support_requests_email on public.support_requests;
create trigger support_requests_email after insert on public.support_requests for each row execute function public.kr_email_on_help();

create or replace function public.kr_email_on_reply() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  r public.support_requests;
begin
  if new.author <> 'kashroot' then return new; end if;
  select * into r from public.support_requests where id = new.request_id;
  if r.email is null then return new; end if;
  -- Several replies before the email goes out: one email.
  if exists (select 1 from public.email_outbox where kind = 'help_reply' and ref = r.code and status = 'pending') then return new; end if;
  insert into public.email_outbox (kind, to_email, ref) values ('help_reply', r.email, r.code);
  return new;
end $$;
drop trigger if exists support_messages_email on public.support_messages;
create trigger support_messages_email after insert on public.support_messages for each row execute function public.kr_email_on_reply();

create or replace function public.kr_email_on_payout() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.upi_id is not distinct from old.upi_id and new.account_number is not distinct from old.account_number
     and new.ifsc is not distinct from old.ifsc and new.account_name is not distinct from old.account_name then
    return new;
  end if;
  insert into public.email_outbox (kind, user_id) values ('payout_changed', new.user_id);
  return new;
end $$;
drop trigger if exists payout_accounts_email on public.payout_accounts;
create trigger payout_accounts_email after insert or update on public.payout_accounts for each row execute function public.kr_email_on_payout();

-- ── The KashRoot server ──
-- A security notice for an account (the server saw the change go through Supabase).
create or replace function public.kr_email_enqueue(p_secret text, p_kind text, p_user uuid, p_detail text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  s text;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_kind not in ('password_changed', 'email_changed', 'phone_changed', 'new_signin') then raise exception 'unknown kind'; end if;
  if not exists (select 1 from auth.users where id = p_user) then return false; end if;
  insert into public.email_outbox (kind, user_id, detail) values (p_kind, p_user, left(p_detail, 80));
  return true;
end $$;
revoke all on function public.kr_email_enqueue(text, text, uuid, text) from public;
grant execute on function public.kr_email_enqueue(text, text, uuid, text) to anon, authenticated;

-- Take up to p_limit emails that are due, with their addresses; each is
-- held for 10 minutes (tried again then if it was never marked). Within the
-- daily allowance only. A help request's details come with "help_new".
create or replace function public.kr_email_claim(p_secret text, p_limit integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s text;
  allowance integer;
  out jsonb;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then raise exception 'not allowed' using errcode = '42501'; end if;
  if random() < 0.05 then delete from public.email_outbox where status in ('sent', 'failed') and created_at < now() - interval '30 days'; end if;
  allowance := greatest(0, 450 - (select count(*) from public.email_outbox where status = 'sent' and sent_at > now() - interval '24 hours')::integer);
  with due as (
    select o.id from public.email_outbox o
    where o.status = 'pending' and o.next_try_at <= now()
    order by o.id
    limit least(greatest(coalesce(p_limit, 0), 0), 20, allowance)
    for update skip locked
  ), held as (
    update public.email_outbox o set attempts = o.attempts + 1, next_try_at = now() + interval '10 minutes'
    from due where o.id = due.id
    returning o.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', h.id, 'kind', h.kind, 'ref', h.ref, 'detail', h.detail, 'attempts', h.attempts, 'created_at', h.created_at,
    'to', case when h.kind = 'help_new' then null when h.user_id is not null then u.email else h.to_email end,
    'help', case when h.kind = 'help_new' then (
      select jsonb_build_object('name', r.name, 'phone', r.phone, 'email', r.email, 'topic', r.topic, 'portal', r.portal, 'lang', r.lang, 'message', r.message, 'signed_in', r.user_id is not null)
      from public.support_requests r where r.code = h.ref) end
  ) order by h.id), '[]'::jsonb)
  into out
  from held h left join auth.users u on u.id = h.user_id;
  return out;
end $$;
revoke all on function public.kr_email_claim(text, integer) from public;
grant execute on function public.kr_email_claim(text, integer) to anon, authenticated;

-- Mark one sent, or failed this time (tried again later; given up after 5 tries).
create or replace function public.kr_email_done(p_secret text, p_id bigint, p_ok boolean, p_error text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  s text;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_ok then
    update public.email_outbox set status = 'sent', sent_at = now(), last_error = null where id = p_id;
  else
    update public.email_outbox
       set status = case when attempts >= 5 then 'failed' else 'pending' end,
           next_try_at = now() + make_interval(mins => 2 * attempts * attempts),
           last_error = left(p_error, 120)
     where id = p_id;
  end if;
  return found;
end $$;
revoke all on function public.kr_email_done(text, bigint, boolean, text) from public;
grant execute on function public.kr_email_done(text, bigint, boolean, text) to anon, authenticated;

-- Admin → Setup check: how the queue stands (counts only).
create or replace function public.kr_email_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only KashRoot admins can see this' using errcode = '42501'; end if;
  return jsonb_build_object(
    'waiting', (select count(*) from public.email_outbox where status = 'pending'),
    'failed_24h', (select count(*) from public.email_outbox where status = 'failed' and created_at > now() - interval '24 hours'),
    'sent_24h', (select count(*) from public.email_outbox where status = 'sent' and sent_at > now() - interval '24 hours'),
    'last_error', (select last_error from public.email_outbox where last_error is not null order by id desc limit 1));
end $$;
revoke all on function public.kr_email_status() from public, anon;
grant execute on function public.kr_email_status() to authenticated;

-- ── The security log takes the email outcomes too ──
alter table public.security_events drop constraint if exists security_events_kind_check;
-- The one complete list (the same in every migration that sets it, newest: 20261112000000_security_gate.sql),
-- so RUN_THIS_ONCE.sql can be run again on a database that already holds every kind.
alter table public.security_events add constraint security_events_kind_check check (kind in (
  'signin_ok', 'signin_fail', 'signin_paused', 'signup', 'signup_paused', 'reset_email', 'email_paused',
  'rate_limited', 'api_error', 'bot_check_failed', 'forbidden', 'email_sent', 'email_failed', 'gate_passed'));

notify pgrst, 'reload schema';

-- ════════ 20261109000000_support_tracking.sql ════════
-- KashRoot: following a help request from start to end (app/support, Admin → Help desk).
--   Status: Received (open) → Being looked at (in_progress) → Answered → Resolved (closed).
--   Staff can set the status, reply, and add internal notes the customer never sees
--   (support_messages.author = 'internal').
--   The customer finds a request by its code and the mobile number OR the email
--   they gave, and can say "This solved my problem" (Resolved) or "Still need
--   help" (back to Received) — by code + contact through the server, or as
--   the signed-in owner.
--   Emails (20261108000000_email_outbox.sql): the person now also gets "We got
--   your request" (help_ack) and "Your request is resolved" (help_resolved, not
--   when they marked it solved themselves); the reply email now carries the
--   reply's words. Internal notes never email anyone.
-- Run after 20261108000000_email_outbox.sql. Safe to run again.

-- ── Statuses and internal notes ──
alter table public.support_requests drop constraint if exists support_requests_status_check;
alter table public.support_requests add constraint support_requests_status_check check (status in ('open', 'in_progress', 'answered', 'closed'));
alter table public.support_messages drop constraint if exists support_messages_author_check;
alter table public.support_messages add constraint support_messages_author_check check (author in ('customer', 'kashroot', 'internal'));

-- The customer reads their own requests' messages, never internal notes; admins read all.
drop policy if exists "Messages of own requests, admins see all" on public.support_messages;
create policy "Messages of own requests, admins see all" on public.support_messages for select to authenticated
  using (public.kr_has_role('ADMIN') or (author <> 'internal' and exists (select 1 from public.support_requests r where r.id = request_id and r.user_id = auth.uid())));

/** A request by its code and the mobile number or email it was given with; null when they do not match. */
create or replace function public.kr_support_find(p_code text, p_contact text) returns public.support_requests
language sql stable security definer set search_path = public as $$
  select * from public.support_requests
  where code = upper(btrim(p_code))
    and (phone = btrim(coalesce(p_contact, '')) or (email is not null and lower(email) = lower(btrim(coalesce(p_contact, '')))))
  limit 1
$$;
revoke all on function public.kr_support_find(text, text) from public, anon, authenticated;

-- Status and the conversation (the KashRoot server only), by code + mobile or email. No internal notes.
create or replace function public.kr_support_status(p_secret text, p_code text, p_phone text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s text;
  r public.support_requests;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then raise exception 'not allowed' using errcode = '42501'; end if;
  r := public.kr_support_find(p_code, p_phone);
  if r.id is null then return null; end if;
  return jsonb_build_object(
    'code', r.code, 'topic', r.topic, 'status', r.status, 'created_at', r.created_at, 'updated_at', r.updated_at, 'message', r.message,
    'messages', coalesce((select jsonb_agg(jsonb_build_object('author', m.author, 'author_name', m.author_name, 'body', m.body, 'created_at', m.created_at) order by m.created_at)
                          from public.support_messages m where m.request_id = r.id and m.author <> 'internal'), '[]'::jsonb));
end $$;
revoke all on function public.kr_support_status(text, text, text) from public;
grant execute on function public.kr_support_status(text, text, text) to anon, authenticated;

-- The customer adds a note (the KashRoot server only), by code + mobile or email: the request opens again.
create or replace function public.kr_support_add(p_secret text, p_code text, p_phone text, p_body text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  s text;
  r public.support_requests;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then raise exception 'not allowed' using errcode = '42501'; end if;
  r := public.kr_support_find(p_code, p_phone);
  if r.id is null then return false; end if;
  insert into public.support_messages (request_id, author, body) values (r.id, 'customer', btrim(p_body));
  update public.support_requests set status = 'open', updated_at = now() where id = r.id;
  return true;
end $$;
revoke all on function public.kr_support_add(text, text, text, text) from public;
grant execute on function public.kr_support_add(text, text, text, text) to anon, authenticated;

-- "This solved my problem" (Resolved) or "Still need help" (Received again), as a note in the conversation.
create or replace function public.kr_support_settle(p_id uuid, p_solved boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  -- Marked by the customer: no "resolved" email back to them.
  perform set_config('kr.support_by_customer', '1', true);
  insert into public.support_messages (request_id, author, body)
  values (p_id, 'customer', case when p_solved then 'This solved my problem.' else 'I still need help.' end);
  update public.support_requests set status = case when p_solved then 'closed' else 'open' end, updated_at = now() where id = p_id;
  perform set_config('kr.support_by_customer', '', true);
end $$;
revoke all on function public.kr_support_settle(uuid, boolean) from public, anon, authenticated;

-- … by code + mobile or email (the KashRoot server only).
create or replace function public.kr_support_feedback(p_secret text, p_code text, p_contact text, p_solved boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  s text;
  r public.support_requests;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then raise exception 'not allowed' using errcode = '42501'; end if;
  r := public.kr_support_find(p_code, p_contact);
  if r.id is null then return false; end if;
  perform public.kr_support_settle(r.id, coalesce(p_solved, false));
  return true;
end $$;
revoke all on function public.kr_support_feedback(text, text, text, boolean) from public;
grant execute on function public.kr_support_feedback(text, text, text, boolean) to anon, authenticated;

-- … by the signed-in owner of the request.
create or replace function public.kr_support_feedback_mine(p_code text, p_solved boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  rid uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  select id into rid from public.support_requests where code = upper(btrim(p_code)) and user_id = auth.uid();
  if rid is null then return false; end if;
  perform public.kr_support_settle(rid, coalesce(p_solved, false));
  return true;
end $$;
revoke all on function public.kr_support_feedback_mine(text, boolean) from public, anon;
grant execute on function public.kr_support_feedback_mine(text, boolean) to authenticated;

-- Staff: set the status (admins only).
create or replace function public.kr_support_set_status(p_id uuid, p_status text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only KashRoot admins can do this.' using errcode = '42501'; end if;
  if p_status not in ('open', 'in_progress', 'answered', 'closed') then raise exception 'Unknown status.'; end if;
  update public.support_requests set status = p_status, updated_at = now() where id = p_id;
  return found;
end $$;
revoke all on function public.kr_support_set_status(uuid, text) from public, anon;
grant execute on function public.kr_support_set_status(uuid, text) to authenticated;

-- Staff: an internal note (admins only) — never shown to the customer, never emailed.
create or replace function public.kr_support_note(p_id uuid, p_body text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only KashRoot admins can do this.' using errcode = '42501'; end if;
  if char_length(btrim(coalesce(p_body, ''))) = 0 then return false; end if;
  if not exists (select 1 from public.support_requests where id = p_id) then return false; end if;
  insert into public.support_messages (request_id, author, author_name, body) values (p_id, 'internal', 'KashRoot staff', btrim(p_body));
  return true;
end $$;
revoke all on function public.kr_support_note(uuid, text) from public, anon;
grant execute on function public.kr_support_note(uuid, text) to authenticated;

-- ── Emails ──
alter table public.email_outbox drop constraint if exists email_outbox_kind_check;
-- The one complete list (the same in every migration that sets it, newest: 20261120000000_trip_lock.sql),
-- so RUN_THIS_ONCE.sql can be run again on a database that already holds every kind.
alter table public.email_outbox add constraint email_outbox_kind_check check (kind in (
  'help_new', 'help_ack', 'help_reply', 'help_resolved', 'payout_changed', 'password_changed', 'email_changed', 'phone_changed', 'new_signin', 'signin_locked', 'team_changed', 'trip_lost')) not valid;

-- A new request: to the support inbox, and "We got your request" to the person when they gave an email.
create or replace function public.kr_email_on_help() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into public.email_outbox (kind, ref) values ('help_new', new.code);
  if new.email is not null then insert into public.email_outbox (kind, to_email, ref) values ('help_ack', new.email, new.code); end if;
  return new;
end $$;

-- Resolved by KashRoot: "Your request is resolved" to the person (not when they marked it solved themselves).
create or replace function public.kr_email_on_resolved() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'closed' and old.status <> 'closed' and new.email is not null and coalesce(current_setting('kr.support_by_customer', true), '') <> '1' then
    insert into public.email_outbox (kind, to_email, ref) values ('help_resolved', new.email, new.code);
  end if;
  return new;
end $$;
drop trigger if exists support_requests_resolved_email on public.support_requests;
create trigger support_requests_resolved_email after update of status on public.support_requests for each row execute function public.kr_email_on_resolved();

-- The emails now also carry: a reply's words (help_reply), and the request's topic (help_ack, help_resolved).
create or replace function public.kr_email_claim(p_secret text, p_limit integer) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  s text;
  allowance integer;
  out jsonb;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then raise exception 'not allowed' using errcode = '42501'; end if;
  if random() < 0.05 then delete from public.email_outbox where status in ('sent', 'failed') and created_at < now() - interval '30 days'; end if;
  allowance := greatest(0, 450 - (select count(*) from public.email_outbox where status = 'sent' and sent_at > now() - interval '24 hours')::integer);
  with due as (
    select o.id from public.email_outbox o
    where o.status = 'pending' and o.next_try_at <= now()
    order by o.id
    limit least(greatest(coalesce(p_limit, 0), 0), 20, allowance)
    for update skip locked
  ), held as (
    update public.email_outbox o set attempts = o.attempts + 1, next_try_at = now() + interval '10 minutes'
    from due where o.id = due.id
    returning o.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', h.id, 'kind', h.kind, 'ref', h.ref, 'detail', h.detail, 'attempts', h.attempts, 'created_at', h.created_at,
    'to', case when h.kind = 'help_new' then null when h.user_id is not null then u.email else h.to_email end,
    'help', case when h.kind in ('help_new', 'help_ack', 'help_resolved', 'help_reply') then (
      select jsonb_build_object('name', r.name, 'phone', r.phone, 'email', r.email, 'topic', r.topic, 'portal', r.portal, 'lang', r.lang, 'message', r.message, 'signed_in', r.user_id is not null)
      from public.support_requests r where r.code = h.ref) end,
    'reply', case when h.kind = 'help_reply' then (
      select m.body from public.support_messages m join public.support_requests r on r.id = m.request_id
      where r.code = h.ref and m.author = 'kashroot' order by m.created_at desc limit 1) end
  ) order by h.id), '[]'::jsonb)
  into out
  from held h left join auth.users u on u.id = h.user_id;
  return out;
end $$;
revoke all on function public.kr_email_claim(text, integer) from public;
grant execute on function public.kr_email_claim(text, integer) to anon, authenticated;

notify pgrst, 'reload schema';

-- ════════ 20261110000000_signin_lockout.sql ════════
-- KashRoot: an email notice when sign-in to an account is paused or locked
-- for wrong passwords (app/api/supabase proxy: 8 wrong in 15 min → paused
-- 15 min; 15 wrong in 24 h → locked 1 hour). The KashRoot server queues it
-- by the email that was typed (kr_email_enqueue_email); when no account has
-- that email nothing is queued, and the answer is the same either way, so
-- the lock cannot be used to find out which emails have accounts.
-- Run after 20261109000000_support_tracking.sql. Safe to run again.

alter table public.email_outbox drop constraint if exists email_outbox_kind_check;
alter table public.email_outbox add constraint email_outbox_kind_check check (kind in (
  'help_new', 'help_ack', 'help_reply', 'help_resolved', 'payout_changed', 'password_changed', 'email_changed', 'phone_changed', 'new_signin', 'signin_locked', 'team_changed', 'trip_lost')) not valid;

create or replace function public.kr_email_enqueue_email(p_secret text, p_kind text, p_email text, p_detail text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  s text;
  uid uuid;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then raise exception 'not allowed' using errcode = '42501'; end if;
  if p_kind not in ('signin_locked') then raise exception 'unknown kind'; end if;
  select id into uid from auth.users where lower(email) = lower(btrim(coalesce(p_email, ''))) limit 1;
  if uid is not null then
    insert into public.email_outbox (kind, user_id, detail) values (p_kind, uid, left(p_detail, 80));
  end if;
  -- The same answer whether or not there is such an account.
  return true;
end $$;
revoke all on function public.kr_email_enqueue_email(text, text, text, text) from public;
grant execute on function public.kr_email_enqueue_email(text, text, text, text) to anon, authenticated;

notify pgrst, 'reload schema';

-- ════════ 20261111000000_admin_mfa.sql ════════
-- KashRoot: two-step sign-in (an authenticator app — Google Authenticator,
-- Microsoft Authenticator, Authy — Supabase Auth MFA, TOTP) REQUIRED for
-- admins, in the database itself:
--   * kr_has_role('ADMIN') — every admin check and admin-only row policy in
--     KashRoot goes through it — now also needs this session to have passed
--     the authenticator (the sign-in token says aal2). A stolen password, or
--     a stolen session that never passed it, opens nothing.
--   * kr_admin_status() says 'mfa_setup' (no authenticator yet) or
--     'mfa_verify' (has one; this session has not used it) before the access
--     code, so the Admin portal leads the admin through it — setting one up
--     needs only a normal sign-in, so no admin is locked out.
--   * kr_admin_unlock (the access code) also needs aal2.
-- SMS is never a second factor for admins. Lost phone: until the Super Admin
-- console exists, the owner removes the factor in Supabase (Authentication →
-- Users → the user → Multi-factor) or with SQL.
-- Run after 20261110000000_signin_lockout.sql. Safe to run again.

-- This session passed two-step sign-in.
create or replace function public.kr_aal2() returns boolean
language sql stable set search_path = public as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
$$;
grant execute on function public.kr_aal2() to anon, authenticated;

-- The signed-in account has a verified authenticator.
create or replace function public.kr_has_mfa() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status = 'verified')
$$;
revoke all on function public.kr_has_mfa() from public, anon;
grant execute on function public.kr_has_mfa() to authenticated;

-- Every admin check in KashRoot goes through here: admin role, the access code, and now two-step sign-in.
create or replace function public.kr_has_role(wanted text) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.staff_roles where user_id = auth.uid() and role = wanted)
     and (wanted <> 'ADMIN' or (public.kr_aal2() and public.kr_admin_unlocked()))
$$;

-- 'not_admin' | 'mfa_setup' | 'mfa_verify' | 'no_code' | 'blocked' | 'locked' | 'unlocked'
create or replace function public.kr_admin_status() returns text
language plpgsql stable security definer set search_path = public as $$
declare l public.admin_lock;
begin
  if not public.kr_is_admin_account() then return 'not_admin'; end if;
  if not public.kr_has_mfa() then return 'mfa_setup'; end if;
  if not public.kr_aal2() then return 'mfa_verify'; end if;
  select * into l from public.admin_lock where user_id = auth.uid();
  if not found then return 'no_code'; end if;
  if l.locked_until is not null and l.locked_until > now() then return 'blocked'; end if;
  if public.kr_admin_unlocked() then return 'unlocked'; end if;
  return 'locked';
end $$;

-- The access code is entered only in a session that passed two-step sign-in
-- (20261104000000_admin_code_bcrypt.sql's kr_admin_unlock, with that one check added).
create or replace function public.kr_admin_unlock(p_code text) returns text
language plpgsql security definer set search_path = public as $$
declare l public.admin_lock;
begin
  if not public.kr_is_admin_account() then raise exception 'Only an admin can do this'; end if;
  if not public.kr_aal2() then raise exception 'Use your authenticator app first (two-step sign-in).' using errcode = '42501'; end if;
  if public.kr_session_id() is null then raise exception 'Sign in again'; end if;
  select * into l from public.admin_lock where user_id = auth.uid() for update;
  if not found then return 'no_code'; end if;
  if l.locked_until is not null and l.locked_until > now() then return 'blocked'; end if;
  if not public.kr_code_matches(l, p_code) then
    update public.admin_lock
       set failed = case when failed + 1 >= 5 then 0 else failed + 1 end,
           locked_until = case when failed + 1 >= 5 then now() + interval '15 minutes' else locked_until end
     where user_id = auth.uid();
    return case when l.failed + 1 >= 5 then 'blocked' else 'wrong' end;
  end if;
  -- The right code: an older SHA-256 one is kept with bcrypt from now on.
  update public.admin_lock
     set failed = 0, locked_until = null,
         salt = case when code_hash like '$2%' then salt else 'bcrypt' end,
         code_hash = case when code_hash like '$2%' then code_hash else public.kr_code_bcrypt(p_code) end
   where user_id = auth.uid();
  delete from public.admin_unlocks where expires_at < now();
  insert into public.admin_unlocks (session_id, user_id, expires_at) values (public.kr_session_id(), auth.uid(), now() + interval '12 hours')
  on conflict (session_id) do update set user_id = excluded.user_id, expires_at = excluded.expires_at;
  return 'unlocked';
end $$;

notify pgrst, 'reload schema';

-- ════════ 20261112000000_security_gate.sql ════════
-- KashRoot: the security gate (lib/server/gate, components/security/SecurityGate) —
-- every sign-in, sign-up, reset and help form shows only after the "I am human"
-- check. Each pass is logged as "gate_passed" (with where), so Admin → Security
-- counts passes and failures per portal. Nothing else changes in the database.
-- Run after 20261111000000_admin_mfa.sql. Safe to run again.

alter table public.security_events drop constraint if exists security_events_kind_check;
alter table public.security_events add constraint security_events_kind_check check (kind in (
  'signin_ok', 'signin_fail', 'signin_paused', 'signup', 'signup_paused', 'reset_email', 'email_paused',
  'rate_limited', 'api_error', 'bot_check_failed', 'forbidden', 'email_sent', 'email_failed', 'gate_passed'));


notify pgrst, 'reload schema';

-- ════════ 20261113000000_super_admin.sql ════════
-- KashRoot: one Super Admin (the owner), an audit log nobody can change, and
-- the Super Admin's first powers. Stage 1 of the Super Admin console.
--
-- Who is the Super Admin — all of these at once, checked in the database:
--   * the account's app metadata says kr_role = super_admin (people cannot
--     edit their own app metadata; only SQL can),
--   * its email is the one kept in kr_settings.super_admin_email,
--   * it is an admin in a session that passed two-step sign-in and the
--     access code (kr_has_role('ADMIN')).
-- Set ONLY by SQL in the Supabase SQL Editor:
--     select public.kr_set_super_admin('kashroot08@gmail.com');
-- It clears anyone else first. No page, API or database function anyone can
-- call from the site can make a Super Admin (the setter is revoked from them).
--
-- audit_log: who, what, when, before and after, why. Append-only: the
-- database refuses to change or delete a row, even for the Super Admin; only
-- the Super Admin reads it. Every Super Admin action writes one.
--
-- Powers (each audited): an overview of everything; the people list (roles,
-- two-step sign-in, identity check status — never an Aadhaar number —, last
-- sign-in, suspension); suspend / re-enable an account with a reason (a
-- Supabase ban: signing in and refreshing stop at once, and its sessions are
-- ended); give or take Admin; note an export.
-- Also: only the Super Admin (or, before one is set, the owner) can give
-- Admin — no admin can make another admin any more.
-- Run after 20261112000000_security_gate.sql. Safe to run again.

alter table public.kr_settings add column if not exists super_admin_email text;

-- ── Who ──
create or replace function public.kr_is_super_admin() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select public.kr_has_role('ADMIN')
     and exists (
       select 1 from auth.users u, public.kr_settings s
        where u.id = auth.uid() and s.id = 1
          and s.super_admin_email is not null
          and lower(u.email) = lower(s.super_admin_email)
          and coalesce(u.raw_app_meta_data ->> 'kr_role', '') = 'super_admin'
     )
$$;
grant execute on function public.kr_is_super_admin() to authenticated;

-- The owner: the Super Admin once one is set; before that, the first admin (as before).
create or replace function public.kr_is_owner() returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from public.kr_settings where id = 1 and super_admin_email is not null) then public.kr_is_super_admin()
    else public.kr_has_role('ADMIN') and exists (select 1 from public.staff_roles where user_id = auth.uid() and role = 'ADMIN' and granted_by is null)
  end
$$;

-- ── The audit log ──
create table if not exists public.audit_log (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor       uuid,
  actor_email text,
  action      text not null check (char_length(action) between 1 and 60),
  target      text check (target is null or char_length(target) <= 200),
  before      jsonb,
  after       jsonb,
  reason      text check (reason is null or char_length(reason) <= 500)
);
create index if not exists audit_log_at on public.audit_log (at desc);
alter table public.audit_log enable row level security;
revoke all on public.audit_log from anon, authenticated;
grant select on public.audit_log to authenticated;
drop policy if exists "Super Admin reads the audit log" on public.audit_log;
create policy "Super Admin reads the audit log" on public.audit_log for select to authenticated using (public.kr_is_super_admin());

-- Append-only: no change and no delete, by anyone.
create or replace function public.kr_audit_log_frozen() returns trigger
language plpgsql as $$
begin
  raise exception 'The audit log cannot be changed or deleted.' using errcode = '42501';
end $$;
drop trigger if exists audit_log_frozen on public.audit_log;
create trigger audit_log_frozen before update or delete on public.audit_log for each row execute function public.kr_audit_log_frozen();
drop trigger if exists audit_log_no_truncate on public.audit_log;
create trigger audit_log_no_truncate before truncate on public.audit_log for each statement execute function public.kr_audit_log_frozen();

-- Write one entry (inside KashRoot's own functions only).
create or replace function public.kr_audit(p_action text, p_target text, p_before jsonb, p_after jsonb, p_reason text) returns void
language sql security definer set search_path = public, auth as $$
  insert into public.audit_log (actor, actor_email, action, target, before, after, reason)
  values (auth.uid(), (select email from auth.users where id = auth.uid()), left(p_action, 60), left(p_target, 200), p_before, p_after, left(p_reason, 500))
$$;
revoke all on function public.kr_audit(text, text, jsonb, jsonb, text) from public, anon, authenticated;

-- ── Set the Super Admin (SQL Editor only) ──
create or replace function public.kr_set_super_admin(p_email text) returns text
language plpgsql security definer set search_path = public, auth as $$
declare uid uuid;
begin
  select id into uid from auth.users where lower(email) = lower(btrim(p_email));
  if uid is null then return 'No account with that email: create it on the website first, then run this again.'; end if;
  -- Exactly one: everyone else loses it.
  update auth.users set raw_app_meta_data = raw_app_meta_data - 'kr_role'
   where raw_app_meta_data ->> 'kr_role' = 'super_admin' and id <> uid;
  update auth.users set raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb) || '{"kr_role":"super_admin"}'::jsonb where id = uid;
  insert into public.kr_settings (id) values (1) on conflict (id) do nothing;
  update public.kr_settings set super_admin_email = lower(btrim(p_email)), updated_at = now() where id = 1;
  -- An admin, and the owner (an admin nobody granted).
  insert into public.staff_roles (user_id, role) values (uid, 'ADMIN') on conflict do nothing;
  update public.staff_roles set granted_by = null where user_id = uid and role = 'ADMIN';
  insert into public.audit_log (actor, actor_email, action, target, after, reason)
  values (null, 'SQL Editor', 'set_super_admin', lower(btrim(p_email)), jsonb_build_object('super_admin', lower(btrim(p_email))), 'set by SQL');
  return 'Done: ' || lower(btrim(p_email)) || ' is the only Super Admin. Sign out and in again on the site.';
end $$;
revoke all on function public.kr_set_super_admin(text) from public, anon, authenticated;

-- ── Only the owner gives Admin (no admin makes another admin any more) ──
create or replace function public.kr_grant_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_has_role('ADMIN') then raise exception 'Only an admin can do this'; end if;
  if p_role not in ('ADMIN', 'EXPERT', 'DEALER', 'REPORTER') then raise exception 'Unknown role'; end if;
  if p_role = 'ADMIN' and not public.kr_is_owner() then raise exception 'Only the Super Admin can give Admin access' using errcode = '42501'; end if;
  insert into public.staff_roles (user_id, role, granted_by) values (p_user, p_role, auth.uid())
  on conflict do nothing;
  update public.role_requests set status = 'approved', decided_by = auth.uid(), decided_at = now()
  where user_id = p_user and role = p_role;
  if public.kr_is_super_admin() then perform public.kr_audit('grant_role', p_user::text, null, jsonb_build_object('role', p_role), null); end if;
end $$;

-- ── Super Admin: the overview ──
create or replace function public.kr_super_overview() returns jsonb
language plpgsql stable security definer set search_path = public, auth as $$
declare
  out jsonb;
  n bigint;
  t text;
begin
  if not public.kr_is_super_admin() then raise exception 'Only the Super Admin can see this.' using errcode = '42501'; end if;
  out := jsonb_build_object(
    'accounts', (select count(*) from auth.users),
    'accounts_7d', (select count(*) from auth.users where created_at > now() - interval '7 days'),
    'signed_in_7d', (select count(*) from auth.users where last_sign_in_at > now() - interval '7 days'),
    'suspended', (select count(*) from auth.users where banned_until > now()),
    'admins', (select count(distinct user_id) from public.staff_roles where role = 'ADMIN'),
    'two_step', (select count(distinct user_id) from auth.mfa_factors where status = 'verified'),
    'help_open', (select count(*) from public.support_requests where status in ('open', 'in_progress')));
  -- Every other table that exists here, by its row count.
  foreach t in array array['market_listings', 'market_orders', 'rental_listings', 'rental_bookings', 'cold_slot_bookings', 'identity_checks', 'consignments', 'advisory_requests'] loop
    if to_regclass('public.' || t) is not null then
      execute format('select count(*) from public.%I', t) into n;
      out := out || jsonb_build_object(t, n);
    end if;
  end loop;
  return out;
end $$;
revoke all on function public.kr_super_overview() from public, anon;
grant execute on function public.kr_super_overview() to authenticated;

-- ── Super Admin: the people ──
create or replace function public.kr_super_people(p_search text, p_limit integer) returns table (
  id uuid, email text, phone text, created_at timestamptz, last_sign_in_at timestamptz,
  portals jsonb, staff text[], two_step boolean, identity text, suspended boolean, suspended_reason text
)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.kr_is_super_admin() then raise exception 'Only the Super Admin can see this.' using errcode = '42501'; end if;
  return query
  select u.id, u.email::text, u.phone::text, u.created_at, u.last_sign_in_at,
         coalesce(u.raw_user_meta_data -> 'portals', u.raw_user_meta_data -> 'roles', '[]'::jsonb),
         coalesce((select array_agg(r.role order by r.role) from public.staff_roles r where r.user_id = u.id), '{}'),
         exists (select 1 from auth.mfa_factors f where f.user_id = u.id and f.status = 'verified'),
         -- The identity check's state only — never a number.
         case when to_regclass('public.identity_checks') is null then null
              else (select 'checked' where exists (select 1 from public.identity_checks c where c.user_id = u.id)) end,
         coalesce(u.banned_until > now(), false),
         (select s.reason from public.account_suspensions s where s.user_id = u.id and s.lifted_at is null order by s.at desc limit 1)
    from auth.users u
   where coalesce(btrim(p_search), '') = ''
      or u.email ilike '%' || btrim(p_search) || '%'
      or u.phone ilike '%' || btrim(p_search) || '%'
   order by u.created_at desc
   limit least(greatest(coalesce(p_limit, 50), 1), 500);
end $$;
revoke all on function public.kr_super_people(text, integer) from public, anon;
grant execute on function public.kr_super_people(text, integer) to authenticated;

-- ── Super Admin: suspend / re-enable ──
create table if not exists public.account_suspensions (
  id        bigint generated always as identity primary key,
  user_id   uuid not null references auth.users (id) on delete cascade,
  reason    text not null check (char_length(reason) between 3 and 500),
  by_user   uuid,
  at        timestamptz not null default now(),
  lifted_at timestamptz,
  lifted_by uuid
);
create index if not exists account_suspensions_user on public.account_suspensions (user_id, at desc);
alter table public.account_suspensions enable row level security;
revoke all on public.account_suspensions from anon, authenticated;
grant select on public.account_suspensions to authenticated;
drop policy if exists "Own suspensions, Super Admin all" on public.account_suspensions;
create policy "Own suspensions, Super Admin all" on public.account_suspensions for select to authenticated
  using (user_id = auth.uid() or public.kr_is_super_admin());

create or replace function public.kr_super_suspend(p_user uuid, p_reason text) returns text
language plpgsql security definer set search_path = public, auth as $$
declare before_ban timestamptz;
begin
  if not public.kr_is_super_admin() then raise exception 'Only the Super Admin can do this.' using errcode = '42501'; end if;
  if p_user = auth.uid() then raise exception 'You cannot suspend yourself.'; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Write the reason (the account owner sees it).'; end if;
  select banned_until into before_ban from auth.users where id = p_user;
  if not found then return 'No such account.'; end if;
  update auth.users set banned_until = 'infinity' where id = p_user;
  delete from auth.sessions where user_id = p_user;
  delete from auth.refresh_tokens where user_id = p_user::text;
  insert into public.account_suspensions (user_id, reason, by_user) values (p_user, btrim(p_reason), auth.uid());
  perform public.kr_audit('suspend', p_user::text, jsonb_build_object('banned_until', before_ban), jsonb_build_object('banned_until', 'infinity'), btrim(p_reason));
  return 'suspended';
end $$;
revoke all on function public.kr_super_suspend(uuid, text) from public, anon;
grant execute on function public.kr_super_suspend(uuid, text) to authenticated;

create or replace function public.kr_super_reenable(p_user uuid, p_reason text) returns text
language plpgsql security definer set search_path = public, auth as $$
declare before_ban timestamptz;
begin
  if not public.kr_is_super_admin() then raise exception 'Only the Super Admin can do this.' using errcode = '42501'; end if;
  select banned_until into before_ban from auth.users where id = p_user;
  if not found then return 'No such account.'; end if;
  update auth.users set banned_until = null where id = p_user;
  update public.account_suspensions set lifted_at = now(), lifted_by = auth.uid() where user_id = p_user and lifted_at is null;
  perform public.kr_audit('reenable', p_user::text, jsonb_build_object('banned_until', before_ban), jsonb_build_object('banned_until', null), nullif(btrim(coalesce(p_reason, '')), ''));
  return 're-enabled';
end $$;
revoke all on function public.kr_super_reenable(uuid, text) from public, anon;
grant execute on function public.kr_super_reenable(uuid, text) to authenticated;

-- ── Super Admin: give / take Admin ──
create or replace function public.kr_super_set_admin(p_user uuid, p_admin boolean, p_reason text) returns text
language plpgsql security definer set search_path = public, auth as $$
begin
  if not public.kr_is_super_admin() then raise exception 'Only the Super Admin can do this.' using errcode = '42501'; end if;
  if p_user = auth.uid() and not p_admin then raise exception 'You cannot remove your own Admin access.'; end if;
  if p_admin then
    insert into public.staff_roles (user_id, role, granted_by) values (p_user, 'ADMIN', auth.uid()) on conflict do nothing;
  else
    delete from public.staff_roles where user_id = p_user and role = 'ADMIN';
  end if;
  perform public.kr_audit(case when p_admin then 'give_admin' else 'take_admin' end, p_user::text, jsonb_build_object('admin', not p_admin), jsonb_build_object('admin', p_admin), nullif(btrim(coalesce(p_reason, '')), ''));
  return case when p_admin then 'admin' else 'not admin' end;
end $$;
revoke all on function public.kr_super_set_admin(uuid, boolean, text) from public, anon;
grant execute on function public.kr_super_set_admin(uuid, boolean, text) to authenticated;

-- ── Super Admin: an export is noted (the file itself is made in the browser) ──
create or replace function public.kr_super_note_export(p_what text, p_rows integer) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_is_super_admin() then raise exception 'Only the Super Admin can do this.' using errcode = '42501'; end if;
  perform public.kr_audit('export', left(p_what, 200), null, jsonb_build_object('rows', p_rows), null);
end $$;
revoke all on function public.kr_super_note_export(text, integer) from public, anon;
grant execute on function public.kr_super_note_export(text, integer) to authenticated;

notify pgrst, 'reload schema';

-- ════════ 20261114000000_gate_tap.sql ════════
-- KashRoot: the Super Admin's switch "Ask everyone to tap the box" for the
-- security gate (components/security/SecurityGate). Off (the default):
-- Cloudflare's Managed check decides — most people pass without a tap. On:
-- everyone also presses "Tap to confirm you're human" before the gate's token
-- is sent. It is a step people notice, not a stronger proof (Cloudflare's
-- token, checked on the server, is the proof); it costs a moment for farmers
-- on small screens and slow phones.
--   kr_gate_settings()          → { tap } — anyone (the gate reads it)
--   kr_super_set_gate_tap(on)   — the Super Admin only, audited
-- Run after 20261113000000_super_admin.sql. Safe to run again.

alter table public.kr_settings add column if not exists gate_tap boolean not null default false;

create or replace function public.kr_gate_settings() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('tap', coalesce((select gate_tap from public.kr_settings where id = 1), false))
$$;
grant execute on function public.kr_gate_settings() to anon, authenticated;

create or replace function public.kr_super_set_gate_tap(p_on boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare was boolean;
begin
  if not public.kr_is_super_admin() then raise exception 'Only the Super Admin can do this.' using errcode = '42501'; end if;
  insert into public.kr_settings (id) values (1) on conflict (id) do nothing;
  select gate_tap into was from public.kr_settings where id = 1;
  update public.kr_settings set gate_tap = coalesce(p_on, false), updated_at = now() where id = 1;
  perform public.kr_audit('set_gate_tap', 'security gate', jsonb_build_object('tap', was), jsonb_build_object('tap', coalesce(p_on, false)), null);
  return coalesce(p_on, false);
end $$;
revoke all on function public.kr_super_set_gate_tap(boolean) from public, anon;
grant execute on function public.kr_super_set_gate_tap(boolean) to authenticated;

notify pgrst, 'reload schema';

-- ════════ 20261115000000_business_consoles.sql ════════
-- KashRoot: Business Owner consoles, stage 1 — businesses, their people, and their payout details.
--   organisations       a business on KashRoot: a cold store, an agro-dealer, a shop, a mandi helper
--   org_members         who works there: owner, manager or staff (one role per person per business)
--   org_invites         an invitation by email or phone, for 7 days; only that email / phone can accept
--   org_payout_accounts where the business is paid (UPI / bank) — KashRoot never holds the money
-- Rules, in the database:
--   * a business, its people, invites and payout details are seen only by its own members — and by
--     the Super Admin;
--   * the owner adds / removes managers and staff; a manager adds staff; the last owner stays;
--   * payout details: changed only by an OWNER in a session that passed two-step sign-in (aal2);
--     staff never see the account number;
--   * the Super Admin suspends / re-enables a business with a reason its owner sees; a suspended
--     business changes nothing; every Super Admin action is in the audit log.
-- Nobody writes these tables directly: only these functions.
-- Run after 20261114000000_gate_tap.sql. Safe to run again.

create table if not exists public.organisations (
  id               uuid primary key default gen_random_uuid(),
  name             text not null check (char_length(btrim(name)) between 2 and 120),
  kind             text not null check (kind in ('cold_store', 'dealer', 'shop', 'helper')),
  created_by       uuid references auth.users (id) on delete set null,
  created_at       timestamptz not null default now(),
  suspended_at     timestamptz,
  suspended_reason text check (suspended_reason is null or char_length(suspended_reason) <= 500)
);

create table if not exists public.org_members (
  org_id   uuid not null references public.organisations (id) on delete cascade,
  user_id  uuid not null references auth.users (id) on delete cascade,
  role     text not null check (role in ('owner', 'manager', 'staff')),
  added_by uuid,
  added_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index if not exists org_members_user on public.org_members (user_id);

create table if not exists public.org_invites (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organisations (id) on delete cascade,
  contact     text not null check (char_length(contact) between 5 and 120),
  role        text not null check (role in ('manager', 'staff')),
  invited_by  uuid,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null default now() + interval '7 days',
  accepted_by uuid,
  accepted_at timestamptz
);
create index if not exists org_invites_contact on public.org_invites (lower(contact));

create table if not exists public.org_payout_accounts (
  org_id         uuid primary key references public.organisations (id) on delete cascade,
  account_name   text not null check (char_length(account_name) between 2 and 80),
  upi_id         text check (upi_id is null or upi_id ~ '^[A-Za-z0-9._-]{2,64}@[A-Za-z]{2,64}$'),
  account_number text check (account_number is null or account_number ~ '^[0-9]{6,20}$'),
  ifsc           text check (ifsc is null or ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  bank_name      text check (bank_name is null or char_length(bank_name) <= 80),
  updated_by     uuid,
  updated_at     timestamptz not null default now(),
  check (upi_id is not null or (account_number is not null and ifsc is not null))
);

alter table public.organisations enable row level security;
alter table public.org_members enable row level security;
alter table public.org_invites enable row level security;
alter table public.org_payout_accounts enable row level security;
revoke all on public.organisations, public.org_members, public.org_invites, public.org_payout_accounts from anon, authenticated;
grant select on public.organisations, public.org_members, public.org_invites to authenticated;

-- The caller's role in a business ('owner' | 'manager' | 'staff'), or null.
create or replace function public.kr_org_role(p_org uuid) returns text
language sql stable security definer set search_path = public as $$
  select role from public.org_members where org_id = p_org and user_id = auth.uid()
$$;
grant execute on function public.kr_org_role(uuid) to authenticated;

drop policy if exists "Members see their business; Super Admin all" on public.organisations;
create policy "Members see their business; Super Admin all" on public.organisations for select to authenticated
  using (public.kr_org_role(id) is not null or public.kr_is_super_admin());
drop policy if exists "Members see their colleagues; Super Admin all" on public.org_members;
create policy "Members see their colleagues; Super Admin all" on public.org_members for select to authenticated
  using (public.kr_org_role(org_id) is not null or public.kr_is_super_admin());
drop policy if exists "Owners and managers see invites; Super Admin all" on public.org_invites;
create policy "Owners and managers see invites; Super Admin all" on public.org_invites for select to authenticated
  using (public.kr_org_role(org_id) in ('owner', 'manager') or public.kr_is_super_admin());

-- A business that is suspended changes nothing.
create or replace function public.kr_org_writable(p_org uuid) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if exists (select 1 from public.organisations where id = p_org and suspended_at is not null) then
    raise exception 'This business is suspended by KashRoot: %', coalesce((select suspended_reason from public.organisations where id = p_org), 'see Help & support') using errcode = '42501';
  end if;
end $$;
revoke all on function public.kr_org_writable(uuid) from public, anon, authenticated;

-- Start a business: the caller becomes its owner.
create or replace function public.kr_org_create(p_name text, p_kind text) returns uuid
language plpgsql security definer set search_path = public as $$
declare oid uuid;
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  insert into public.organisations (name, kind, created_by) values (btrim(p_name), p_kind, auth.uid()) returning id into oid;
  insert into public.org_members (org_id, user_id, role, added_by) values (oid, auth.uid(), 'owner', auth.uid());
  return oid;
end $$;
revoke all on function public.kr_org_create(text, text) from public, anon;
grant execute on function public.kr_org_create(text, text) to authenticated;

-- Invite by email or phone: the owner invites managers or staff; a manager invites staff.
create or replace function public.kr_org_invite(p_org uuid, p_contact text, p_role text) returns uuid
language plpgsql security definer set search_path = public as $$
declare me text := public.kr_org_role(p_org); iid uuid;
begin
  perform public.kr_org_writable(p_org);
  if me is null or me = 'staff' then raise exception 'Only the owner or a manager can invite.' using errcode = '42501'; end if;
  if p_role not in ('manager', 'staff') then raise exception 'Invite as manager or staff.'; end if;
  if me = 'manager' and p_role <> 'staff' then raise exception 'A manager can invite staff only.' using errcode = '42501'; end if;
  insert into public.org_invites (org_id, contact, role, invited_by) values (p_org, lower(btrim(p_contact)), p_role, auth.uid()) returning id into iid;
  return iid;
end $$;
revoke all on function public.kr_org_invite(uuid, text, text) from public, anon;
grant execute on function public.kr_org_invite(uuid, text, text) to authenticated;

-- Accept an invitation: only the account with that email or phone, before it runs out, once.
create or replace function public.kr_org_accept(p_invite uuid) returns uuid
language plpgsql security definer set search_path = public, auth as $$
declare i public.org_invites; me_email text; me_phone text;
begin
  select lower(coalesce(email, '')), regexp_replace(coalesce(phone, ''), '\D', '', 'g') into me_email, me_phone from auth.users where id = auth.uid();
  select * into i from public.org_invites where id = p_invite for update;
  if not found or i.accepted_at is not null or i.expires_at < now() then raise exception 'This invitation is not valid any more.'; end if;
  if not (i.contact = me_email or right(regexp_replace(i.contact, '\D', '', 'g'), 10) = right(me_phone, 10) and length(me_phone) >= 10) then
    raise exception 'This invitation is for another email or phone.' using errcode = '42501';
  end if;
  perform public.kr_org_writable(i.org_id);
  insert into public.org_members (org_id, user_id, role, added_by) values (i.org_id, auth.uid(), i.role, i.invited_by)
  on conflict (org_id, user_id) do nothing;
  update public.org_invites set accepted_by = auth.uid(), accepted_at = now() where id = p_invite;
  return i.org_id;
end $$;
revoke all on function public.kr_org_accept(uuid) from public, anon;
grant execute on function public.kr_org_accept(uuid) to authenticated;

-- Invitations waiting for the signed-in person (their email or phone).
create or replace function public.kr_org_my_invites() returns table (id uuid, org_id uuid, org_name text, kind text, role text, expires_at timestamptz)
language sql stable security definer set search_path = public, auth as $$
  select i.id, o.id, o.name, o.kind, i.role, i.expires_at
    from public.org_invites i join public.organisations o on o.id = i.org_id, auth.users u
   where u.id = auth.uid() and i.accepted_at is null and i.expires_at > now()
     and (i.contact = lower(coalesce(u.email, ''))
          or (length(regexp_replace(coalesce(u.phone, ''), '\D', '', 'g')) >= 10
              and right(regexp_replace(i.contact, '\D', '', 'g'), 10) = right(regexp_replace(u.phone, '\D', '', 'g'), 10)))
$$;
revoke all on function public.kr_org_my_invites() from public, anon;
grant execute on function public.kr_org_my_invites() to authenticated;

-- The people in a business, for its console: owners and managers see emails and phones in full (to
-- reach their team); staff see them hidden but for the start. Members of other businesses: nothing.
create or replace function public.kr_org_members(p_org uuid) returns table (user_id uuid, role text, label text, added_at timestamptz, is_me boolean)
language plpgsql stable security definer set search_path = public, auth as $$
declare me text := public.kr_org_role(p_org);
begin
  if me is null and not public.kr_is_super_admin() then raise exception 'Not your business.' using errcode = '42501'; end if;
  return query
  select m.user_id, m.role,
         case when me in ('owner', 'manager') or public.kr_is_super_admin() or m.user_id = auth.uid()
              then coalesce(u.email::text, u.phone::text, 'account')
              else left(coalesce(u.email::text, u.phone::text, 'account'), 2) || '•••' end,
         m.added_at, m.user_id = auth.uid()
    from public.org_members m join auth.users u on u.id = m.user_id
   where m.org_id = p_org
   order by case m.role when 'owner' then 0 when 'manager' then 1 else 2 end, m.added_at;
end $$;
revoke all on function public.kr_org_members(uuid) from public, anon;
grant execute on function public.kr_org_members(uuid) to authenticated;

-- Change someone's role, or remove them (role null). The owner does both; a manager only removes staff.
create or replace function public.kr_org_set_member(p_org uuid, p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
declare me text := public.kr_org_role(p_org); them text;
begin
  perform public.kr_org_writable(p_org);
  select role into them from public.org_members where org_id = p_org and user_id = p_user;
  if them is null then raise exception 'Not a member of this business.'; end if;
  if me = 'owner' then
    null;
  elsif me = 'manager' and them = 'staff' and p_role is null then
    null;
  else
    raise exception 'You cannot change this person.' using errcode = '42501';
  end if;
  if p_role is not null and p_role not in ('owner', 'manager', 'staff') then raise exception 'Unknown role.'; end if;
  -- The last owner stays.
  if them = 'owner' and coalesce(p_role, '') <> 'owner'
     and (select count(*) from public.org_members where org_id = p_org and role = 'owner') <= 1 then
    raise exception 'A business needs at least one owner: make someone else owner first.';
  end if;
  if p_role is null then
    delete from public.org_members where org_id = p_org and user_id = p_user;
  else
    update public.org_members set role = p_role where org_id = p_org and user_id = p_user;
  end if;
end $$;
revoke all on function public.kr_org_set_member(uuid, uuid, text) from public, anon;
grant execute on function public.kr_org_set_member(uuid, uuid, text) to authenticated;

-- Payout details: the owner, after two-step sign-in, sets them; owners and managers read them in full;
-- staff read only the name, the UPI ID and the last 4 digits of the account.
create or replace function public.kr_org_set_payout(p_org uuid, p_name text, p_upi text, p_account text, p_ifsc text, p_bank text) returns void
language plpgsql security definer set search_path = public as $$
declare before jsonb;
begin
  perform public.kr_org_writable(p_org);
  if public.kr_org_role(p_org) is distinct from 'owner' then raise exception 'Only the owner can change where the business is paid.' using errcode = '42501'; end if;
  if not public.kr_aal2() then raise exception 'Use your authenticator app first (two-step sign-in) to change bank or UPI details.' using errcode = '42501'; end if;
  select to_jsonb(a) - 'account_number' || jsonb_build_object('account_end', right(a.account_number, 4)) into before from public.org_payout_accounts a where org_id = p_org;
  insert into public.org_payout_accounts (org_id, account_name, upi_id, account_number, ifsc, bank_name, updated_by, updated_at)
  values (p_org, btrim(p_name), nullif(btrim(coalesce(p_upi, '')), ''), nullif(regexp_replace(coalesce(p_account, ''), '\s', '', 'g'), ''), nullif(upper(btrim(coalesce(p_ifsc, ''))), ''), nullif(btrim(coalesce(p_bank, '')), ''), auth.uid(), now())
  on conflict (org_id) do update set account_name = excluded.account_name, upi_id = excluded.upi_id, account_number = excluded.account_number,
    ifsc = excluded.ifsc, bank_name = excluded.bank_name, updated_by = excluded.updated_by, updated_at = now();
  -- The owners hear about it (20261108000000_email_outbox.sql), as with personal payout details.
  insert into public.email_outbox (kind, user_id, detail)
  select 'payout_changed', m.user_id, 'business: ' || left((select name from public.organisations where id = p_org), 60)
    from public.org_members m where m.org_id = p_org and m.role = 'owner';
end $$;
revoke all on function public.kr_org_set_payout(uuid, text, text, text, text, text) from public, anon;
grant execute on function public.kr_org_set_payout(uuid, text, text, text, text, text) to authenticated;

create or replace function public.kr_org_payout(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare me text := public.kr_org_role(p_org); a public.org_payout_accounts;
begin
  if me is null and not public.kr_is_super_admin() then raise exception 'Not your business.' using errcode = '42501'; end if;
  select * into a from public.org_payout_accounts where org_id = p_org;
  if not found then return null; end if;
  return jsonb_build_object('account_name', a.account_name, 'upi_id', a.upi_id, 'ifsc', a.ifsc, 'bank_name', a.bank_name, 'updated_at', a.updated_at,
    'account_end', right(a.account_number, 4),
    -- The full account number: owners and managers only.
    'account_number', case when me in ('owner', 'manager') then a.account_number end);
end $$;
revoke all on function public.kr_org_payout(uuid) from public, anon;
grant execute on function public.kr_org_payout(uuid) to authenticated;

-- ── Super Admin ──
create or replace function public.kr_super_suspend_org(p_org uuid, p_reason text, p_suspend boolean) returns text
language plpgsql security definer set search_path = public as $$
declare before jsonb;
begin
  if not public.kr_is_super_admin() then raise exception 'Only the Super Admin can do this.' using errcode = '42501'; end if;
  if p_suspend and char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'Write the reason (the owner sees it).'; end if;
  select jsonb_build_object('suspended_at', suspended_at, 'reason', suspended_reason) into before from public.organisations where id = p_org;
  if before is null then return 'No such business.'; end if;
  update public.organisations
     set suspended_at = case when p_suspend then now() end,
         suspended_reason = case when p_suspend then btrim(p_reason) end
   where id = p_org;
  perform public.kr_audit(case when p_suspend then 'suspend_business' else 'reenable_business' end, p_org::text, before,
    jsonb_build_object('suspended', p_suspend), nullif(btrim(coalesce(p_reason, '')), ''));
  return case when p_suspend then 'suspended' else 're-enabled' end;
end $$;
revoke all on function public.kr_super_suspend_org(uuid, text, boolean) from public, anon;
grant execute on function public.kr_super_suspend_org(uuid, text, boolean) to authenticated;

-- Every business with its people count (the Super Admin's list).
create or replace function public.kr_super_orgs() returns table (id uuid, name text, kind text, created_at timestamptz, members bigint, owners text[], suspended boolean, suspended_reason text, has_payout boolean)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.kr_is_super_admin() then raise exception 'Only the Super Admin can see this.' using errcode = '42501'; end if;
  return query
  select o.id, o.name, o.kind, o.created_at,
         (select count(*) from public.org_members m where m.org_id = o.id),
         coalesce((select array_agg(u.email::text) from public.org_members m join auth.users u on u.id = m.user_id where m.org_id = o.id and m.role = 'owner'), '{}'),
         o.suspended_at is not null, o.suspended_reason,
         exists (select 1 from public.org_payout_accounts p where p.org_id = o.id)
    from public.organisations o order by o.created_at desc;
end $$;
revoke all on function public.kr_super_orgs() from public, anon;
grant execute on function public.kr_super_orgs() to authenticated;

notify pgrst, 'reload schema';

-- KashRoot: Business Owner consoles, stage 2 — a cold store or machine for hire run by a business
-- (20261115000000_business_consoles.sql). The person who listed it, when they own the business too,
-- puts it in the business; then everyone in the business (owner, managers, staff) sees its bookings
-- and receipts, and confirms, declines or completes them — each booking keeps who did. Farmers pay the
-- business's bank / UPI details once the owner has set them (otherwise the lister's own, as before).
-- Changing the store itself (rates, chambers) stays with the person who listed it. While KashRoot has
-- paused a business, its team can do nothing with its stores; the lister still can.
-- Run after 20261115000000_business_consoles.sql. Safe to run again.

alter table public.rental_listings add column if not exists org_id uuid references public.organisations (id) on delete set null;
create index if not exists rental_listings_org on public.rental_listings (org_id) where org_id is not null;
alter table public.rental_bookings add column if not exists handled_by uuid references auth.users (id) on delete set null;

-- The signed-in person's role in the business a store belongs to (null: none, or the business is paused).
create or replace function public.kr_listing_team(p_listing uuid) returns text
language sql stable security definer set search_path = public as $$
  select m.role
    from public.rental_listings l
    join public.organisations o on o.id = l.org_id and o.suspended_at is null
    join public.org_members m on m.org_id = o.id and m.user_id = auth.uid()
   where l.id = p_listing
$$;
revoke all on function public.kr_listing_team(uuid) from public, anon;
grant execute on function public.kr_listing_team(uuid) to authenticated;

-- A store goes into a business only by someone who listed it AND owns that business; nobody moves
-- a store to another person. (The listing's own edit policy lets its lister write the row, so this
-- guard is what stops a lister naming a business they do not own.)
create or replace function public.kr_listing_org_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if; -- SQL Editor / migrations
  if tg_op = 'UPDATE' and new.owner_id is distinct from old.owner_id then
    raise exception 'A listing stays with the person who listed it.' using errcode = '42501';
  end if;
  if new.org_id is not null and (tg_op = 'INSERT' or new.org_id is distinct from old.org_id) then
    if new.owner_id is distinct from auth.uid() or public.kr_org_role(new.org_id) is distinct from 'owner' then
      raise exception 'Only the owner of the business can put their own store in it.' using errcode = '42501';
    end if;
    perform public.kr_org_writable(new.org_id);
  end if;
  return new;
end $$;
revoke execute on function public.kr_listing_org_guard() from public, anon, authenticated;
drop trigger if exists rental_listings_org_guard on public.rental_listings;
create trigger rental_listings_org_guard before insert or update on public.rental_listings
  for each row execute function public.kr_listing_org_guard();

-- Put a store in a business, or take it out (p_org null).
create or replace function public.kr_org_attach_listing(p_listing uuid, p_org uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.rental_listings where id = p_listing and owner_id = auth.uid()) then
    raise exception 'This is not your listing.' using errcode = '42501';
  end if;
  update public.rental_listings set org_id = p_org where id = p_listing; -- the guard above checks the rest
end $$;
revoke all on function public.kr_org_attach_listing(uuid, uuid) from public, anon;
grant execute on function public.kr_org_attach_listing(uuid, uuid) to authenticated;

-- Where a farmer pays for a booking: the business's details when the store is in a business that
-- has set them and is not paused, otherwise the lister's own (payout_accounts).
create or replace function public.kr_booking_payee(p_listing uuid, p_owner uuid)
returns table (account_name text, upi_id text, account_number text, ifsc text, bank_name text)
language sql stable security definer set search_path = public as $$
  select x.account_name, x.upi_id, x.account_number, x.ifsc, x.bank_name from (
    select p.account_name, p.upi_id, p.account_number, p.ifsc, p.bank_name, 0 as pick
      from public.rental_listings l
      join public.organisations o on o.id = l.org_id and o.suspended_at is null
      join public.org_payout_accounts p on p.org_id = o.id
     where l.id = p_listing
    union all
    select a.account_name, a.upi_id, a.account_number, a.ifsc, a.bank_name, 1
      from public.payout_accounts a where a.user_id = p_owner
  ) x order by x.pick limit 1
$$;
revoke execute on function public.kr_booking_payee(uuid, uuid) from public, anon, authenticated;

-- The business sees its stores (even hidden ones), their bookings and the places booked.
drop policy if exists "Business sees its listings" on public.rental_listings;
create policy "Business sees its listings" on public.rental_listings for select to authenticated
  using (org_id is not null and public.kr_listing_team(id) is not null);
drop policy if exists "Business sees its bookings" on public.rental_bookings;
create policy "Business sees its bookings" on public.rental_bookings for select to authenticated
  using (public.kr_listing_team(listing_id) is not null);
drop policy if exists cold_slot_bookings_team on public.cold_slot_bookings;
create policy cold_slot_bookings_team on public.cold_slot_bookings for select to authenticated
  using (exists (select 1 from public.rental_bookings b where b.id = booking_id and public.kr_listing_team(b.listing_id) is not null));

-- From 20261022000000_cold_shared_places.sql; now the store's team too, and who did it.
create or replace function public.kr_booking_action(p_booking uuid, p_action text, p_ref text default null, p_note text default null)
returns public.rental_bookings language plpgsql security definer set search_path = public as $$
declare b public.rental_bookings; l public.rental_listings; by_place boolean; clash text; team boolean;
begin
  select * into b from public.rental_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  select * into l from public.rental_listings where id = b.listing_id for update;
  -- The owner, or anyone in the business the store belongs to (not while KashRoot has paused it).
  team := b.owner_id = auth.uid() or public.kr_listing_team(l.id) is not null;
  by_place := exists (select 1 from public.cold_slot_bookings where booking_id = b.id);
  if by_place then perform pg_advisory_xact_lock(hashtext('cold:' || l.id::text)); end if;
  if p_action = 'pay' then
    if b.renter_id <> auth.uid() then raise exception 'Not your booking'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking can no longer be paid'; end if;
    if p_ref is null or p_ref !~ '^[A-Za-z0-9]{6,30}$' then raise exception 'Enter the 12-digit UPI reference (UTR) from your payment app'; end if;
    if by_place and b.status = 'requested' and b.created_at <= now() - interval '24 hours' then
      clash := public.kr_cold_clash(b.id);
      if clash is not null then
        raise exception 'Your 24-hour hold ended and % has been booked by someone else. Cancel this booking and choose another place. (If you already paid, ask the owner for the money back.)', clash;
      end if;
    end if;
    update public.rental_bookings set status = 'paid', payment_ref = p_ref where id = p_booking returning * into b;
  elsif p_action = 'cancel' then
    if b.renter_id <> auth.uid() then raise exception 'Not your booking'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'Only bookings not yet confirmed can be cancelled'; end if;
    update public.rental_bookings set status = 'cancelled' where id = p_booking returning * into b;
  elsif p_action = 'confirm' then
    if not team then raise exception 'Only the owner or their team can confirm'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking is already %', b.status; end if;
    if by_place then
      -- Other farmers' paid or confirmed boxes on the same places and months.
      clash := public.kr_cold_over(b.id, true);
      if clash is not null then raise exception '% is already booked for those months. Decline this booking.', clash; end if;
    else
      if l.available < b.units then raise exception 'Not enough space left: % available', l.available; end if;
      update public.rental_listings set available = available - b.units where id = l.id;
    end if;
    update public.rental_bookings set status = 'confirmed', owner_note = left(p_note, 300), handled_by = auth.uid() where id = p_booking returning * into b;
  elsif p_action = 'reject' then
    if not team then raise exception 'Only the owner or their team can reject'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking is already %', b.status; end if;
    update public.rental_bookings set status = 'rejected', owner_note = left(p_note, 300), handled_by = auth.uid() where id = p_booking returning * into b;
  elsif p_action = 'complete' then
    if not team then raise exception 'Only the owner or their team can close a booking'; end if;
    if b.status <> 'confirmed' then raise exception 'Only confirmed bookings can be completed'; end if;
    if not by_place then update public.rental_listings set available = least(capacity, available + b.units) where id = l.id; end if;
    update public.rental_bookings set status = 'completed', handled_by = auth.uid() where id = p_booking returning * into b;
  else
    raise exception 'Unknown action';
  end if;
  if by_place then perform public.kr_cold_recount(l.id); end if;
  return b;
end $$;

-- From 20261025100000_cold_booking_pay.sql; "paid to" now the business's details when it has them.
create or replace function public.kr_booking_stamps() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.handled_by := null;
    new.paid_at := null;
    new.confirmed_at := null;
    new.paid_to := null;
  else
    new.paid_at := old.paid_at;
    new.confirmed_at := old.confirmed_at;
    new.paid_to := old.paid_to;
  end if;
  if new.status = 'paid' and new.payment_ref is not null
     and (tg_op = 'INSERT' or old.status is distinct from 'paid' or old.payment_ref is distinct from new.payment_ref) then
    new.paid_at := now();
    new.paid_to := (
      select jsonb_build_object('name', a.account_name, 'upi', a.upi_id, 'account_end', right(a.account_number, 4), 'ifsc', a.ifsc, 'bank', a.bank_name)
        from public.kr_booking_payee(new.listing_id, new.owner_id) a
    );
  end if;
  if new.status = 'confirmed' and (tg_op = 'INSERT' or old.status is distinct from 'confirmed') then
    new.confirmed_at := now();
  end if;
  return new;
end $$;

-- From 20261025100000_cold_booking_pay.sql; the store's team sees the receipt as the owner does.
create or replace function public.kr_cold_receipt(p_booking uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  b public.rental_bookings;
  l public.rental_listings;
  viewer text;
begin
  if auth.uid() is null or p_booking is null then return null; end if;
  select * into b from public.rental_bookings where id = p_booking;
  if not found then return null; end if;
  viewer := case when b.renter_id = auth.uid() then 'farmer'
                 when b.owner_id = auth.uid() or public.kr_listing_team(b.listing_id) is not null then 'owner' end;
  if viewer is null then return null; end if;
  select * into l from public.rental_listings where id = b.listing_id;
  return jsonb_build_object(
    'viewer', viewer,
    'booking', jsonb_build_object(
      'id', b.id, 'status', b.status, 'units', b.units, 'months', b.duration, 'start', b.start_date, 'amount', b.amount,
      'payment_ref', b.payment_ref, 'created_at', b.created_at, 'paid_at', b.paid_at, 'confirmed_at', b.confirmed_at,
      'paid_to', b.paid_to, 'farmer_name', b.renter_name, 'farmer_phone', b.renter_phone, 'owner_note', b.owner_note),
    'store', jsonb_build_object(
      'title', l.title, 'owner_name', l.owner_name, 'phone', l.phone, 'manager_name', l.manager_name, 'manager_phone', l.manager_phone,
      'address', l.address, 'area', l.area, 'district', l.district, 'state', l.state, 'rate', l.rate, 'unit', l.unit),
    'places', coalesce((
      select jsonb_agg(jsonb_build_object(
               'chamber_id', c.id, 'name', c.name, 'chamber_no', c.chamber_no, 'floor', c.floor, 'position', c.position,
               'storage', c.storage, 'boxes_per_slot', c.boxes_per_slot, 'slot', s.slot,
               'boxes', coalesce(s.boxes, c.boxes_per_slot), 'rate', coalesce(s.rate, c.rate, l.rate), 'rate_kept', s.rate is not null)
             order by c.position, c.name, s.slot)
        from public.cold_slot_bookings s
        join public.cold_chambers c on c.id = s.chamber_id
       where s.booking_id = b.id), '[]'::jsonb)
  );
end $$;

-- From 20261011000000_kashroot_core.sql; a booking is paid to the business when it has details.
create or replace function public.kr_payment_details(p_kind text, p_id uuid)
returns table (account_name text, upi_id text, account_number text, ifsc text, bank_name text)
language plpgsql stable security definer set search_path = public as $$
declare payee uuid; listing uuid;
begin
  if p_kind = 'booking' then
    select owner_id, listing_id into payee, listing from public.rental_bookings where id = p_id and renter_id = auth.uid() and status in ('requested', 'paid', 'confirmed');
  elsif p_kind = 'order' then
    select seller_id into payee from public.market_orders where id = p_id and buyer_id = auth.uid() and status in ('accepted', 'shipped', 'delivered', 'paid');
  end if;
  if payee is null then return; end if;
  if listing is not null then
    return query select a.account_name, a.upi_id, a.account_number, a.ifsc, a.bank_name from public.kr_booking_payee(listing, payee) a;
    return;
  end if;
  return query select a.account_name, a.upi_id, a.account_number, a.ifsc, a.bank_name from public.payout_accounts a where a.user_id = payee;
end $$;

-- KashRoot: the Super Admin and the KashRoot team — nobody else reaches Admin.
--   Super Admin: one account, set by SQL (20261113000000_super_admin.sql). Sees everything.
--   KashRoot team: people the Super Admin adds in Super Admin → Team (an ADMIN staff role, given
--     ONLY by kr_super_team_add). Each sees only the sections the Super Admin ticks for them —
--     none by default — and only after two-step sign-in and their admin code (kr_has_role('ADMIN')).
--   Everyone else — dealers, business owners / managers / staff, farmers, buyers, store owners —
--     never reaches an Admin page, function or table; their access is their own portal and the
--     Business console of a business they belong to (20261115000000_business_consoles.sql).
-- Before this, any ADMIN saw every Admin tab, and ADMIN could be given from three places
-- (Admin → Security → Admin team, Super Admin → People "Give Admin", approvals). Now every Admin
-- function and row rule checks its own section (kr_team_can), ADMIN is given only by
-- kr_super_team_add, and every team change is in the frozen audit log and emailed to the
-- support inbox. Existing ADMINs keep the role with NO sections ticked until the Super Admin
-- ticks them (or removes them). Run after 20261116000000_business_listings.sql. Safe to run again.

create table if not exists public.team_sections (
  user_id    uuid not null references auth.users (id) on delete cascade,
  section    text not null check (section in ('approvals', 'accounts', 'problems', 'help', 'contributors', 'coldstores', 'registry', 'numbers', 'security', 'setup', 'businesses', 'team', 'settings')),
  granted_by uuid references auth.users (id) on delete set null,
  granted_at timestamptz not null default now(),
  primary key (user_id, section)
);
alter table public.team_sections enable row level security;
revoke all on public.team_sections from anon, authenticated;
grant select on public.team_sections to authenticated;
drop policy if exists team_sections_read on public.team_sections;
create policy team_sections_read on public.team_sections for select to authenticated
  using (user_id = auth.uid() or public.kr_is_super_admin());

-- May the signed-in person use this Admin section now? The Super Admin: always. A team member:
-- when it is ticked for them AND they passed two-step sign-in and entered their admin code.
create or replace function public.kr_team_can(p_section text) returns boolean
language sql stable security definer set search_path = public as $$
  select public.kr_is_super_admin()
      or (public.kr_has_role('ADMIN')
          and exists (select 1 from public.team_sections where user_id = auth.uid() and section = p_section))
$$;
revoke all on function public.kr_team_can(text) from public, anon;
grant execute on function public.kr_team_can(text) to authenticated;

-- The sections open to the signed-in person now: {'*'} for the Super Admin, the ticked ones for a
-- team member who passed two-step and the code, {} for everyone else.
create or replace function public.kr_team_sections() returns text[]
language sql stable security definer set search_path = public as $$
  select case
    when public.kr_is_super_admin() then array['*']
    when public.kr_has_role('ADMIN') then coalesce((select array_agg(section order by section) from public.team_sections where user_id = auth.uid()), '{}')
    else '{}'::text[]
  end
$$;
revoke all on function public.kr_team_sections() from public, anon;
grant execute on function public.kr_team_sections() to authenticated;

-- Is the signed-in person the Super Admin or a team member with something ticked? (Before two-step:
-- only to decide whether to SHOW the Admin card; it opens nothing.)
create or replace function public.kr_team_member() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select public.kr_is_admin_account() and (
    exists (select 1 from public.team_sections where user_id = auth.uid())
    or exists (
      select 1 from auth.users u, public.kr_settings s
       where u.id = auth.uid() and s.id = 1 and s.super_admin_email is not null
         and lower(u.email) = lower(s.super_admin_email)
         and coalesce(u.raw_app_meta_data ->> 'kr_role', '') = 'super_admin'))
$$;
revoke all on function public.kr_team_member() from public, anon;
grant execute on function public.kr_team_member() to authenticated;

-- ════════ Every Admin function and row rule: its own section ════════
-- kr_admin_accounts (from 20261027000000_pan_and_signin.sql): admins → the "accounts" section.
create or replace function public.kr_admin_accounts()
returns table (
  user_id uuid, email text, full_name text, phone text, roles text[], portals text[], staff text[],
  district text, joined_at timestamptz, last_sign_in_at timestamptz, email_confirmed boolean,
  aadhaar_verified boolean, pan_verified boolean, last_active_at timestamptz,
  aadhaar_last4 text, pan_last4 text
)
language plpgsql stable security definer set search_path = public, auth as $$
declare
  seen jsonb := '{}'::jsonb;
begin
  if not public.kr_team_can('accounts') then raise exception 'Only KashRoot admins can see this'; end if;
  -- Newest token renewal per person. If this Supabase version keeps them
  -- differently, the list still loads and uses the last sign-in instead.
  begin
    select coalesce(jsonb_object_agg(t.user_id, t.at), '{}'::jsonb) into seen
      from (select r.user_id::text as user_id, max(greatest(r.created_at, r.updated_at)) as at
              from auth.refresh_tokens r where r.user_id is not null group by r.user_id) t;
  exception when others then
    seen := '{}'::jsonb;
  end;
  return query
    select
      a.id, a.email, a.full_name, a.phone, a.roles, a.portals, a.staff, a.district, a.joined_at,
      a.last_sign_in_at, a.email_confirmed,
      a.aadhaar_at is not null,
      -- A PAN counts only with the last four characters of its number.
      a.pan_at is not null and a.pan4 is not null,
      greatest(a.last_sign_in_at, a.renewed),
      case when a.aadhaar_at is not null then a.aadhaar4 end,
      case when a.pan_at is not null then a.pan4 end
    from (
      select
        u.id,
        u.email::text as email,
        coalesce(u.raw_user_meta_data ->> 'full_name', '')::text as full_name,
        coalesce(nullif(u.raw_user_meta_data ->> 'phone', ''), nullif(u.phone::text, ''), '')::text as phone,
        -- The kind of account chosen at sign-up (FARMER, BUYER, SELLER, PROVIDER…).
        coalesce((select array_agg(distinct r) from jsonb_array_elements_text(
          case when jsonb_typeof(u.raw_user_meta_data -> 'roles') = 'array' then u.raw_user_meta_data -> 'roles'
               else jsonb_build_array(coalesce(u.raw_user_meta_data ->> 'role', 'FARMER')) end) r), '{}')::text[] as roles,
        -- Portals where they filled in "My details" (profile_farmer, profile_seller…).
        coalesce((select array_agg(substr(k, 9) order by k) from jsonb_object_keys(coalesce(u.raw_user_meta_data, '{}'::jsonb)) k where k like 'profile\_%'), '{}')::text[] as portals,
        coalesce((select array_agg(s.role order by s.role) from public.staff_roles s where s.user_id = u.id), '{}')::text[] as staff,
        coalesce((select v ->> 'district' from jsonb_each(coalesce(u.raw_user_meta_data, '{}'::jsonb)) e(k, v)
                   where k like 'profile\_%' and jsonb_typeof(v) = 'object' and coalesce(v ->> 'district', '') <> '' limit 1), '')::text as district,
        u.created_at as joined_at,
        u.last_sign_in_at,
        u.email_confirmed_at is not null as email_confirmed,
        k.aadhaar_verified_at as aadhaar_at,
        k.aadhaar_last4::text as aadhaar4,
        k.pan_verified_at as pan_at,
        k.pan_last4::text as pan4,
        (seen ->> u.id::text)::timestamptz as renewed
      from auth.users u
      left join public.identity_checks k on k.user_id = u.id
    ) a
    -- Every account (no cap): Admin → Accounts reads them page by page. The
    -- id keeps the order the same between pages.
    order by coalesce(greatest(a.last_sign_in_at, a.renewed), a.joined_at) desc, a.id;
end $$;

-- kr_admin_stats (from 20261011000000_kashroot_core.sql): admins → the "numbers" section.
create or replace function public.kr_admin_stats() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.kr_team_can('numbers') then raise exception 'Only KashRoot admins can see this'; end if;
  return jsonb_build_object(
    'accounts', (select count(*) from auth.users),
    'accounts_7d', (select count(*) from auth.users where created_at > now() - interval '7 days'),
    'portals', coalesce((
      select jsonb_object_agg(r, n) from (
        select r, count(*) as n
        from auth.users u,
          jsonb_array_elements_text(case when jsonb_typeof(u.raw_user_meta_data -> 'roles') = 'array'
            then u.raw_user_meta_data -> 'roles'
            else jsonb_build_array(coalesce(u.raw_user_meta_data ->> 'role', 'FARMER')) end) as r
        group by r) x), '{}'::jsonb),
    'products_on_sale', (select count(*) from public.market_listings where active and quantity > 0),
    'orders', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) as n from public.market_orders group by status) x), '{}'::jsonb),
    'orders_paid_value', (select coalesce(sum(amount), 0) from public.market_orders where status = 'completed'),
    'cold_stores', (select count(*) from public.rental_listings where kind = 'cold_store' and active),
    'machinery', (select count(*) from public.rental_listings where kind = 'machinery' and active),
    'bookings', coalesce((select jsonb_object_agg(status, n) from (select status, count(*) as n from public.rental_bookings group by status) x), '{}'::jsonb),
    'advisory_total', (select count(*) from public.advisory_requests),
    'advisory_waiting', (select count(*) from public.advisory_requests where status in ('open', 'accepted')),
    'consignments', (select count(*) from public.consignments),
    'consignments_live', (select count(*) from public.consignments where status = 'in_transit'),
    'batches', (select count(*) from public.fertilizer_batches),
    'batch_reports', (select count(*) from public.batch_reports),
    'orchard_blocks', (select count(*) from public.orchard_blocks),
    'spray_logs', (select count(*) from public.spray_logs)
  );
end $$;

-- kr_admin_team (from 20261015000000_admin_team.sql): admins → the "team" section.
create or replace function public.kr_admin_team()
returns table (user_id uuid, email text, full_name text, granted_at timestamptz, has_code boolean, is_me boolean, is_owner boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.kr_team_can('team') then raise exception 'Only an admin can do this'; end if;
  return query
    select s.user_id, u.email::text, coalesce(u.raw_user_meta_data ->> 'full_name', '')::text, s.granted_at,
           exists (select 1 from public.admin_lock l where l.user_id = s.user_id),
           s.user_id = auth.uid(),
           s.granted_by is null
      from public.staff_roles s join auth.users u on u.id = s.user_id
     where s.role = 'ADMIN'
     order by s.granted_at;
end $$;

-- kr_advisory_set (from 20261011000000_kashroot_core.sql): admins → the "help" section.
create or replace function public.kr_advisory_set(p_request uuid, p_action text, p_name text default null) returns void
language plpgsql security definer set search_path = public as $$
declare r public.advisory_requests;
begin
  select * into r from public.advisory_requests where id = p_request for update;
  if not found then raise exception 'Request not found'; end if;
  if p_action = 'accept' then
    if not (public.kr_has_role('EXPERT') or public.kr_team_can('help')) then raise exception 'Only an approved expert can accept'; end if;
    if r.status = 'closed' then raise exception 'This request is closed'; end if;
    update public.advisory_requests set status = 'accepted', expert_id = auth.uid(), expert_name = coalesce(nullif(trim(p_name), ''), expert_name) where id = p_request;
  elsif p_action = 'close' then
    if not (r.farmer_id = auth.uid() or r.expert_id = auth.uid() or public.kr_team_can('help')) then raise exception 'Not allowed'; end if;
    update public.advisory_requests set status = 'closed' where id = p_request;
  elsif p_action = 'reopen' then
    if r.farmer_id <> auth.uid() then raise exception 'Not allowed'; end if;
    update public.advisory_requests set status = 'open' where id = p_request;
  else
    raise exception 'Unknown action';
  end if;
end $$;

-- kr_can_see_request (from 20261011000000_kashroot_core.sql): admins → the "help" section.
create or replace function public.kr_can_see_request(p_request uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.advisory_requests r
    where r.id = p_request
      and (r.farmer_id = auth.uid() or public.kr_has_role('EXPERT') or public.kr_team_can('help'))
  )
$$;

-- kr_cold_suggestion_before (from 20261024000000_cold_store_suggestions.sql): admins → the "coldstores" section.
create or replace function public.kr_cold_suggestion_before() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'pending' and not public.kr_team_can('coldstores') then
    if (select count(*) from public.cold_store_directory
         where added_by = auth.uid() and status = 'pending' and created_at > now() - interval '1 day') >= 20 then
      raise exception 'Thank you — that is enough suggestions for today. Please send more tomorrow.';
    end if;
    new.source := 'Suggested by a KashRoot user';
    new.source_url := null;
    new.lat := null;
    new.lon := null;
  end if;
  return new;
end $$;

-- kr_contributors (from 20261013000000_contributors.sql): admins → the "contributors" section.
create or replace function public.kr_contributors()
returns table (
  user_id uuid, name text, email text, phone text, roles text[],
  accepted bigint, pending bigint, rejected bigint, unpaid bigint, due numeric, paid numeric,
  upi_id text, account_number text, ifsc text, last_at timestamptz
)
language plpgsql stable security definer set search_path = public as $$
#variable_conflict use_column
begin
  if not public.kr_team_can('contributors') then raise exception 'Only an admin can do this'; end if;
  return query
  select c.user_id,
         coalesce(nullif(u.raw_user_meta_data ->> 'full_name', ''), split_part(u.email::text, '@', 1)),
         u.email::text,
         coalesce(nullif(u.raw_user_meta_data ->> 'phone', ''),
                  (select rr.phone from public.role_requests rr where rr.user_id = c.user_id and rr.phone is not null order by rr.created_at desc limit 1)),
         (select array_agg(s.role order by s.role) from public.staff_roles s where s.user_id = c.user_id),
         count(*) filter (where c.status = 'accepted'),
         count(*) filter (where c.status = 'pending'),
         count(*) filter (where c.status = 'rejected'),
         count(*) filter (where c.status = 'accepted' and c.paid_at is null),
         coalesce(sum(p.amount) filter (where c.status = 'accepted' and c.paid_at is null), 0),
         coalesce(sum(c.paid_amount), 0),
         pa.upi_id, pa.account_number, pa.ifsc,
         max(c.created_at)
    from public.contributions c
    join auth.users u on u.id = c.user_id
    left join public.pay_rates p on p.kind = c.kind
    left join public.payout_accounts pa on pa.user_id = c.user_id
   group by c.user_id, u.raw_user_meta_data, u.email, pa.upi_id, pa.account_number, pa.ifsc
   order by max(c.created_at) desc;
end $$;

-- kr_decide_rate (from 20261013000000_contributors.sql): admins → the "contributors" section.
create or replace function public.kr_decide_rate(p_rate uuid, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  if not public.kr_team_can('contributors') then raise exception 'Only an admin can do this'; end if;
  perform set_config('kr.trusted', 'on', true);
  update public.mandi_rates
     set status = case when p_ok then 'verified' else 'wrong' end, final = true, checked_by = auth.uid(), checked_at = now()
   where id = p_rate;
  get diagnostics n = row_count;
  perform set_config('kr.trusted', 'off', true);
  if n = 0 then raise exception 'Rate not found'; end if;
end $$;

-- kr_decide_work (from 20261013000000_contributors.sql): admins → the "contributors" section.
create or replace function public.kr_decide_work(p_id bigint, p_ok boolean) returns void
language plpgsql security definer set search_path = public as $$
declare c public.contributions;
begin
  if not public.kr_team_can('contributors') then raise exception 'Only an admin can do this'; end if;
  select * into c from public.contributions where id = p_id;
  if not found then raise exception 'Not found'; end if;
  if c.paid_at is not null then raise exception 'Already paid'; end if;
  if c.kind = 'mandi_rate' then
    perform public.kr_decide_rate(c.ref_id::uuid, p_ok);
  else
    update public.contributions set status = case when p_ok then 'accepted' else 'rejected' end, final = true, decided_at = now() where id = p_id;
  end if;
end $$;

-- kr_directory_import (from 20261023000000_cold_store_directory.sql): admins → the "coldstores" section.
create or replace function public.kr_directory_import(p_rows jsonb, p_source text, p_source_url text default null)
returns integer
language plpgsql security definer set search_path = public as $$
declare added integer;
begin
  if not public.kr_team_can('coldstores') then raise exception 'Only an admin can import cold stores'; end if;
  if jsonb_typeof(p_rows) <> 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'Nothing to import'; end if;
  if jsonb_array_length(p_rows) > 5000 then raise exception 'Import at most 5,000 cold stores at a time'; end if;
  if char_length(trim(coalesce(p_source, ''))) < 2 then raise exception 'Say where the list comes from'; end if;
  with rows as (
    select left(trim(r ->> 'name'), 120) as name,
           nullif(left(trim(r ->> 'district'), 60), '') as district,
           nullif(left(trim(r ->> 'place'), 160), '') as place,
           coalesce(nullif(left(trim(r ->> 'state'), 60), ''), 'Jammu & Kashmir') as state,
           case when (r ->> 'capacity_mt') ~ '^[0-9]{1,7}$' and (r ->> 'capacity_mt')::int between 1 and 1000000 then (r ->> 'capacity_mt')::int end as capacity_mt,
           case when r ->> 'kind' in ('ca', 'cold', 'multi') then r ->> 'kind' end as kind,
           case when char_length(regexp_replace(coalesce(r ->> 'phone', ''), '\s', '', 'g')) between 6 and 20 then regexp_replace(r ->> 'phone', '\s', '', 'g') end as phone,
           case when (r ->> 'lat') ~ '^-?[0-9]+(\.[0-9]+)?$' and (r ->> 'lat')::float8 between -90 and 90 then (r ->> 'lat')::float8 end as lat,
           case when (r ->> 'lon') ~ '^-?[0-9]+(\.[0-9]+)?$' and (r ->> 'lon')::float8 between -180 and 180 then (r ->> 'lon')::float8 end as lon
      from jsonb_array_elements(p_rows) r
     where char_length(trim(coalesce(r ->> 'name', ''))) between 2 and 120
  ), ins as (
    insert into public.cold_store_directory (name, district, place, state, capacity_mt, kind, phone, lat, lon, source, source_url)
    select distinct on (lower(name), lower(coalesce(district, ''))) name, district, place, state, capacity_mt, kind, phone, lat, lon,
           left(trim(p_source), 200), case when p_source_url ~ '^https?://' then left(p_source_url, 500) end
      from rows
    on conflict do nothing
    returning 1
  )
  select count(*) into added from ins;
  return added;
end $$;

-- kr_email_status (from 20261108000000_email_outbox.sql): admins → the "setup" section.
create or replace function public.kr_email_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.kr_team_can('setup') then raise exception 'Only KashRoot admins can see this' using errcode = '42501'; end if;
  return jsonb_build_object(
    'waiting', (select count(*) from public.email_outbox where status = 'pending'),
    'failed_24h', (select count(*) from public.email_outbox where status = 'failed' and created_at > now() - interval '24 hours'),
    'sent_24h', (select count(*) from public.email_outbox where status = 'sent' and sent_at > now() - interval '24 hours'),
    'last_error', (select last_error from public.email_outbox where last_error is not null order by id desc limit 1));
end $$;

-- kr_is_editor (from 20261102000000_assistant_answers.sql): admins → the "help" section.
create or replace function public.kr_is_editor() returns boolean
language sql stable security definer set search_path = public as $$
  select public.kr_has_role('EXPERT') or public.kr_team_can('help')
$$;

-- kr_mark_paid (from 20261013000000_contributors.sql): admins → the "contributors" section.
create or replace function public.kr_mark_paid(p_user uuid, p_ref text) returns numeric
language plpgsql security definer set search_path = public as $$
declare total numeric;
begin
  if not public.kr_team_can('contributors') then raise exception 'Only an admin can do this'; end if;
  with paid as (
    update public.contributions c
       set paid_at = now(), paid_ref = left(nullif(trim(p_ref), ''), 80),
           paid_amount = coalesce((select p.amount from public.pay_rates p where p.kind = c.kind), 0)
     where c.user_id = p_user and c.status = 'accepted' and c.paid_at is null
    returning c.paid_amount
  )
  select coalesce(sum(paid_amount), 0) into total from paid;
  return total;
end $$;

-- kr_registry_import (from 20261029000000_official_registry.sql): admins → the "registry" section.
create or replace function public.kr_registry_import(p_rows jsonb, p_kind text, p_source text, p_source_url text)
returns integer
language plpgsql security definer set search_path = public as $$
declare added integer;
begin
  if not public.kr_team_can('registry') then raise exception 'Only an admin can import an official list'; end if;
  if p_kind is null or p_kind not in ('pesticide', 'fertiliser', 'seed', 'other') then raise exception 'Choose what the list is: pesticides, fertilisers, seeds or other'; end if;
  if char_length(trim(coalesce(p_source, ''))) not between 2 and 200 then raise exception 'Write the name of the list (where it comes from)'; end if;
  if coalesce(p_source_url, '') !~ '^https?://' or char_length(p_source_url) > 500 then raise exception 'Add the link to the list (starting with https://)'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then raise exception 'Nothing to import'; end if;
  if jsonb_array_length(p_rows) > 2000 then raise exception 'Import at most 2,000 rows at a time'; end if;
  with rows as (
    select left(regexp_replace(trim(r ->> 'name'), '\s+', ' ', 'g'), 300) as name,
           nullif(left(regexp_replace(trim(coalesce(r ->> 'registration_no', '')), '\s+', ' ', 'g'), 200), '') as registration_no,
           nullif(left(regexp_replace(trim(coalesce(r ->> 'registrant', '')), '\s+', ' ', 'g'), 200), '') as registrant,
           case when jsonb_typeof(r -> 'details') = 'object' and pg_column_size(r -> 'details') <= 4000 then r -> 'details' else '{}'::jsonb end as details
      from jsonb_array_elements(p_rows) r
     where jsonb_typeof(r) = 'object' and char_length(trim(coalesce(r ->> 'name', ''))) between 2 and 300
  ), ins as (
    insert into public.official_products (kind, name, registration_no, registrant, details, source, source_url, imported_at, imported_by)
    select distinct on (coalesce(public.kr_reg_core(registration_no), ''), lower(name), lower(coalesce(registrant, '')))
           p_kind, name, registration_no, registrant, details, trim(p_source), p_source_url, now(), auth.uid()
      from rows
    on conflict (kind, source, (coalesce(reg_core, '')), (lower(name)), (lower(coalesce(registrant, ''))))
      do update set imported_at = excluded.imported_at, details = excluded.details, source_url = excluded.source_url
    returning (xmax = 0) as is_new
  )
  select count(*) filter (where is_new) into added from ins;
  return added;
end $$;

-- kr_registry_remove (from 20261029000000_official_registry.sql): admins → the "registry" section.
create or replace function public.kr_registry_remove(p_source text, p_kind text default null)
returns integer
language plpgsql security definer set search_path = public as $$
declare removed integer;
begin
  if not public.kr_team_can('registry') then raise exception 'Only an admin can remove an official list'; end if;
  delete from public.official_products where source = p_source and (p_kind is null or kind = p_kind);
  get diagnostics removed = row_count;
  return removed;
end $$;

-- kr_reject_role (from 20261011000000_kashroot_core.sql): admins → the "approvals" section.
create or replace function public.kr_reject_role(p_request uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_team_can('approvals') then raise exception 'Only an admin can do this'; end if;
  update public.role_requests set status = 'rejected', decided_by = auth.uid(), decided_at = now()
  where id = p_request and status = 'pending';
end $$;

-- kr_security_summary (from 20261106000000_security_hardening.sql): admins → the "security" section.
create or replace function public.kr_security_summary(p_hours integer default 24)
returns table (kind text, events bigint, networks bigint, top_network text, top_count bigint)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.kr_team_can('security') then raise exception 'Only KashRoot admins can see this.' using errcode = '42501'; end if;
  return query
    with recent as (select * from public.security_events e where e.at > now() - make_interval(hours => least(greatest(p_hours, 1), 720))),
    per as (select r.kind, r.ip_hash, count(*) as n from recent r group by r.kind, r.ip_hash),
    top as (select distinct on (p.kind) p.kind, p.ip_hash, p.n from per p order by p.kind, p.n desc)
    select r.kind, count(*)::bigint, count(distinct r.ip_hash)::bigint, t.ip_hash, t.n::bigint
      from recent r left join top t on t.kind = r.kind
     group by r.kind, t.ip_hash, t.n
     order by count(*) desc;
end $$;

-- kr_set_kyc_rules (from 20261014000000_trust_and_security.sql): admins → the "approvals" section.
create or replace function public.kr_set_kyc_rules(p_required boolean, p_pan boolean) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_team_can('approvals') then raise exception 'Only an admin can do this'; end if;
  if p_required and (select kyc_secret is null from public.kr_settings where id = 1) then
    raise exception 'Set up KYC recording first (KYC_DB_SECRET), or nobody could pass the check';
  end if;
  update public.kr_settings set kyc_required = p_required, pan_required = p_pan, updated_at = now() where id = 1;
end $$;

-- kr_setup_status (from 20261031000000_setup_check.sql): admins → the "setup" section.
create or replace function public.kr_setup_status() returns table (step int, part text, file text, done text)
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.kr_team_can('setup') then raise exception 'Only KashRoot admins can see this'; end if;
  return query select * from public.kr_setup_rows();
end $$;

-- kr_support_note (from 20261109000000_support_tracking.sql): admins → the "help" section.
create or replace function public.kr_support_note(p_id uuid, p_body text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_team_can('help') then raise exception 'Only KashRoot admins can do this.' using errcode = '42501'; end if;
  if char_length(btrim(coalesce(p_body, ''))) = 0 then return false; end if;
  if not exists (select 1 from public.support_requests where id = p_id) then return false; end if;
  insert into public.support_messages (request_id, author, author_name, body) values (p_id, 'internal', 'KashRoot staff', btrim(p_body));
  return true;
end $$;

-- kr_support_reply (from 20261105000000_support_desk.sql): admins → the "help" section.
create or replace function public.kr_support_reply(p_id uuid, p_body text, p_close boolean) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_team_can('help') then raise exception 'Only KashRoot admins can reply.' using errcode = '42501'; end if;
  if not exists (select 1 from public.support_requests where id = p_id) then return false; end if;
  if char_length(btrim(coalesce(p_body, ''))) > 0 then
    insert into public.support_messages (request_id, author, author_name, body) values (p_id, 'kashroot', 'KashRoot support', btrim(p_body));
  end if;
  update public.support_requests set status = case when p_close then 'closed' else 'answered' end, updated_at = now() where id = p_id;
  return true;
end $$;

-- kr_support_set_status (from 20261109000000_support_tracking.sql): admins → the "help" section.
create or replace function public.kr_support_set_status(p_id uuid, p_status text) returns boolean
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_team_can('help') then raise exception 'Only KashRoot admins can do this.' using errcode = '42501'; end if;
  if p_status not in ('open', 'in_progress', 'answered', 'closed') then raise exception 'Unknown status.'; end if;
  update public.support_requests set status = p_status, updated_at = now() where id = p_id;
  return found;
end $$;

-- advisory_messages "Participants write messages" (from 20261011000000_kashroot_core.sql): admins → the "help" section.
drop policy if exists "Participants write messages" on public.advisory_messages;
create policy "Participants write messages" on public.advisory_messages for insert to authenticated
  with check (
    sender_id = auth.uid() and (
      (sender_role in ('farmer', 'ai') and exists (select 1 from public.advisory_requests r where r.id = request_id and r.farmer_id = auth.uid()))
      or (sender_role = 'expert' and (public.kr_has_role('EXPERT') or public.kr_team_can('help')))
    )
  );

-- advisory_requests "Farmers see theirs, experts see all" (from 20261011000000_kashroot_core.sql): admins → the "help" section.
drop policy if exists "Farmers see theirs, experts see all" on public.advisory_requests;
create policy "Farmers see theirs, experts see all" on public.advisory_requests for select to authenticated
  using (farmer_id = auth.uid() or public.kr_has_role('EXPERT') or public.kr_team_can('help'));

-- batch_reports "Own reports, admins see all" (from 20261011000000_kashroot_core.sql): admins → the "approvals" section.
drop policy if exists "Own reports, admins see all" on public.batch_reports;
create policy "Own reports, admins see all" on public.batch_reports for select to authenticated
  using (reporter_id = auth.uid() or public.kr_team_can('approvals'));

-- cold_store_directory cold_store_directory_admin (from 20261023000000_cold_store_directory.sql): admins → the "coldstores" section.
drop policy if exists cold_store_directory_admin on public.cold_store_directory;
create policy cold_store_directory_admin on public.cold_store_directory for all to authenticated
  using (public.kr_team_can('coldstores')) with check (public.kr_team_can('coldstores'));

-- cold_store_directory cold_store_directory_read (from 20261024000000_cold_store_suggestions.sql): admins → the "coldstores" section.
drop policy if exists cold_store_directory_read on public.cold_store_directory;
create policy cold_store_directory_read on public.cold_store_directory for select to anon, authenticated
  using (status = 'approved' or added_by = auth.uid() or public.kr_team_can('coldstores'));

-- contributions "Own contributions, admins all" (from 20261013000000_contributors.sql): admins → the "contributors" section.
drop policy if exists "Own contributions, admins all" on public.contributions;
create policy "Own contributions, admins all" on public.contributions for select to authenticated
  using (user_id = auth.uid() or public.kr_team_can('contributors'));

-- identity_checks "Own KYC, admins all" (from 20261014000000_trust_and_security.sql): admins → the "approvals" section.
drop policy if exists "Own KYC, admins all" on public.identity_checks;
create policy "Own KYC, admins all" on public.identity_checks for select to authenticated
  using (user_id = auth.uid() or public.kr_team_can('approvals'));

-- mandi_rate_checks "Own checks, checks on own rates, admins all" (from 20261013000000_contributors.sql): admins → the "contributors" section.
drop policy if exists "Own checks, checks on own rates, admins all" on public.mandi_rate_checks;
create policy "Own checks, checks on own rates, admins all" on public.mandi_rate_checks for select to authenticated
  using (
    user_id = auth.uid() or public.kr_team_can('contributors')
    or exists (select 1 from public.mandi_rates r where r.id = rate_id and r.posted_by = auth.uid())
  );

-- mandi_rates "Reporters fix their own rates" (from 20261012000000_mandi_rates.sql): admins → the "contributors" section.
drop policy if exists "Reporters fix their own rates" on public.mandi_rates;
create policy "Reporters fix their own rates" on public.mandi_rates for update to authenticated
  using (posted_by = auth.uid() or public.kr_team_can('contributors'))
  with check (
    public.kr_team_can('contributors')
    or (posted_by = auth.uid()
        and rate_date between ((now() at time zone 'Asia/Kolkata')::date - 1) and ((now() at time zone 'Asia/Kolkata')::date))
  );

-- mandi_rates "Reporters post rates" (from 20261012000000_mandi_rates.sql): admins → the "contributors" section.
drop policy if exists "Reporters post rates" on public.mandi_rates;
create policy "Reporters post rates" on public.mandi_rates for insert to authenticated
  with check (
    posted_by = auth.uid()
    and (public.kr_has_role('REPORTER') or public.kr_team_can('contributors'))
    and rate_date between ((now() at time zone 'Asia/Kolkata')::date - 1) and ((now() at time zone 'Asia/Kolkata')::date)
  );

-- mandi_rates "Reporters remove their own rates" (from 20261012000000_mandi_rates.sql): admins → the "contributors" section.
drop policy if exists "Reporters remove their own rates" on public.mandi_rates;
create policy "Reporters remove their own rates" on public.mandi_rates for delete to authenticated
  using (posted_by = auth.uid() or public.kr_team_can('contributors'));

-- market_orders "Admins see reported orders" (from 20261011000000_kashroot_core.sql): admins → the "problems" section.
drop policy if exists "Admins see reported orders" on public.market_orders;
create policy "Admins see reported orders" on public.market_orders for select to authenticated
  using (status = 'disputed' and public.kr_team_can('problems'));

-- official_products official_products_admin (from 20261029000000_official_registry.sql): admins → the "registry" section.
drop policy if exists official_products_admin on public.official_products;
create policy official_products_admin on public.official_products for all to authenticated
  using (public.kr_team_can('registry')) with check (public.kr_team_can('registry'));

-- pay_rates "Admins set pay rates" (from 20261013000000_contributors.sql): admins → the "contributors" section.
drop policy if exists "Admins set pay rates" on public.pay_rates;
create policy "Admins set pay rates" on public.pay_rates for update to authenticated
  using (public.kr_team_can('contributors')) with check (public.kr_team_can('contributors'));

-- role_requests "Own requests, admins see all" (from 20261011000000_kashroot_core.sql): admins → the "approvals" section.
drop policy if exists "Own requests, admins see all" on public.role_requests;
create policy "Own requests, admins see all" on public.role_requests for select to authenticated
  using (user_id = auth.uid() or public.kr_team_can('approvals'));

-- security_events "Admins read security events" (from 20261106000000_security_hardening.sql): admins → the "security" section.
drop policy if exists "Admins read security events" on public.security_events;
create policy "Admins read security events" on public.security_events for select to authenticated using (public.kr_team_can('security'));

-- security_log security_log_admins (from 20261017000000_security_log.sql): admins → the "security" section.
drop policy if exists security_log_admins on public.security_log;
create policy security_log_admins on public.security_log for select to authenticated using (public.kr_team_can('security'));

-- staff_roles "Own roles, admins see all" (from 20261011000000_kashroot_core.sql): admins → the "approvals" section.
drop policy if exists "Own roles, admins see all" on public.staff_roles;
create policy "Own roles, admins see all" on public.staff_roles for select to authenticated
  using (user_id = auth.uid() or public.kr_team_can('approvals'));

-- support_messages "Messages of own requests, admins see all" (from 20261109000000_support_tracking.sql): admins → the "help" section.
drop policy if exists "Messages of own requests, admins see all" on public.support_messages;
create policy "Messages of own requests, admins see all" on public.support_messages for select to authenticated
  using (public.kr_team_can('help') or (author <> 'internal' and exists (select 1 from public.support_requests r where r.id = request_id and r.user_id = auth.uid())));

-- support_requests "Own requests, admins see all" (from 20261105000000_support_desk.sql): admins → the "help" section.
drop policy if exists "Own requests, admins see all" on public.support_requests;
create policy "Own requests, admins see all" on public.support_requests for select to authenticated
  using (user_id = auth.uid() or public.kr_team_can('help'));

-- ════════ Managing the team: the Super Admin only, audited, emailed ════════
alter table public.email_outbox drop constraint if exists email_outbox_kind_check;
-- The one complete list (the same in every migration that sets it, newest: 20261120000000_trip_lock.sql),
-- so RUN_THIS_ONCE.sql can be run again on a database that already holds every kind.
alter table public.email_outbox add constraint email_outbox_kind_check check (kind in (
  'help_new', 'help_ack', 'help_reply', 'help_resolved', 'payout_changed', 'password_changed', 'email_changed', 'phone_changed', 'new_signin', 'signin_locked', 'team_changed', 'trip_lost')) not valid;

-- A team change: in the audit log, and an email to the support inbox (lib/emailLetters "team_changed").
create or replace function public.kr_team_note(p_action text, p_user uuid, p_before jsonb, p_after jsonb) returns void
language plpgsql security definer set search_path = public, auth as $$
declare who text := (select email from auth.users where id = p_user);
begin
  perform public.kr_audit(p_action, coalesce(who, p_user::text), p_before, p_after, null);
  insert into public.email_outbox (kind, detail)
  values ('team_changed', left(replace(p_action, 'team_', '') || ': ' || coalesce(who, 'an account') ||
    coalesce(' → ' || (select string_agg(x, ', ') from jsonb_array_elements_text(p_after -> 'sections') x), ''), 80));
end $$;
revoke all on function public.kr_team_note(text, uuid, jsonb, jsonb) from public, anon, authenticated;

-- The team: everyone with the ADMIN staff role, their ticked sections and two-step.
create or replace function public.kr_super_team()
returns table (user_id uuid, email text, sections text[], two_step boolean, last_sign_in_at timestamptz, added_at timestamptz, added_by text, is_super boolean)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.kr_team_can('team') then raise exception 'Only the Super Admin can see this.' using errcode = '42501'; end if;
  return query
  select s.user_id, u.email::text,
         coalesce((select array_agg(t.section order by t.section) from public.team_sections t where t.user_id = s.user_id), '{}'),
         exists (select 1 from auth.mfa_factors f where f.user_id = s.user_id and f.status = 'verified'),
         u.last_sign_in_at, s.granted_at,
         (select g.email::text from auth.users g where g.id = s.granted_by),
         coalesce(u.raw_app_meta_data ->> 'kr_role', '') = 'super_admin'
    from public.staff_roles s join auth.users u on u.id = s.user_id
   where s.role = 'ADMIN'
   order by s.granted_at;
end $$;
revoke all on function public.kr_super_team() from public, anon;
grant execute on function public.kr_super_team() to authenticated;

-- "Add to my KashRoot team": the account must exist; nothing is ticked yet.
create or replace function public.kr_super_team_add(p_email text) returns uuid
language plpgsql security definer set search_path = public, auth as $$
declare uid uuid;
begin
  if not public.kr_is_super_admin() then raise exception 'Only the Super Admin can add people to the KashRoot team.' using errcode = '42501'; end if;
  select id into uid from auth.users where lower(email) = lower(btrim(p_email));
  if uid is null then raise exception 'No KashRoot account with that email. Ask them to create an account first, then add them again.'; end if;
  if exists (select 1 from public.staff_roles where user_id = uid and role = 'ADMIN') then raise exception 'Already in the KashRoot team.'; end if;
  insert into public.staff_roles (user_id, role, granted_by) values (uid, 'ADMIN', auth.uid());
  perform public.kr_team_note('team_add', uid, null, jsonb_build_object('team', true, 'sections', '[]'::jsonb));
  return uid;
end $$;
revoke all on function public.kr_super_team_add(text) from public, anon;
grant execute on function public.kr_super_team_add(text) to authenticated;

-- Tick exactly these sections for a team member (the rest are unticked).
create or replace function public.kr_super_team_set(p_user uuid, p_sections text[]) returns text[]
language plpgsql security definer set search_path = public, auth as $$
declare before text[]; after text[];
begin
  if not public.kr_is_super_admin() then raise exception 'Only the Super Admin can change what the team sees.' using errcode = '42501'; end if;
  if p_user = auth.uid() then raise exception 'The Super Admin already sees everything.'; end if;
  if not exists (select 1 from public.staff_roles where user_id = p_user and role = 'ADMIN') then raise exception 'Not in the KashRoot team: add them first.'; end if;
  select coalesce(array_agg(distinct x order by x), '{}') into after from unnest(coalesce(p_sections, '{}')) x;
  if exists (select 1 from unnest(after) x where x not in ('approvals', 'accounts', 'problems', 'help', 'contributors', 'coldstores', 'registry', 'numbers', 'security', 'setup', 'businesses', 'team', 'settings')) then
    raise exception 'Unknown section.';
  end if;
  select coalesce(array_agg(section order by section), '{}') into before from public.team_sections where user_id = p_user;
  delete from public.team_sections where user_id = p_user and not (section = any (after));
  insert into public.team_sections (user_id, section, granted_by) select p_user, x, auth.uid() from unnest(after) x on conflict do nothing;
  if before is distinct from after then
    perform public.kr_team_note('team_sections', p_user, jsonb_build_object('sections', to_jsonb(before)), jsonb_build_object('sections', to_jsonb(after)));
  end if;
  return after;
end $$;
revoke all on function public.kr_super_team_set(uuid, text[]) from public, anon;
grant execute on function public.kr_super_team_set(uuid, text[]) to authenticated;

-- Remove from the team: the ADMIN role, every tick and their admin code go.
create or replace function public.kr_super_team_remove(p_user uuid) returns void
language plpgsql security definer set search_path = public, auth as $$
declare before text[];
begin
  if not public.kr_is_super_admin() then raise exception 'Only the Super Admin can remove people from the KashRoot team.' using errcode = '42501'; end if;
  if p_user = auth.uid() then raise exception 'You cannot remove yourself.'; end if;
  select coalesce(array_agg(section order by section), '{}') into before from public.team_sections where user_id = p_user;
  delete from public.team_sections where user_id = p_user;
  delete from public.staff_roles where user_id = p_user and role = 'ADMIN';
  delete from public.admin_lock where user_id = p_user;
  perform public.kr_team_note('team_remove', p_user, jsonb_build_object('team', true, 'sections', to_jsonb(before)), jsonb_build_object('team', false));
end $$;
revoke all on function public.kr_super_team_remove(uuid) from public, anon;
grant execute on function public.kr_super_team_remove(uuid) to authenticated;

-- ════════ The old ways to give ADMIN: closed ════════
-- Approvals give EXPERT, DEALER and REPORTER only — never ADMIN.
create or replace function public.kr_grant_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not public.kr_team_can('approvals') then raise exception 'Only an admin can do this'; end if;
  if p_role = 'ADMIN' then raise exception 'Admin access is given only in Super Admin → Team → Add to my KashRoot team.' using errcode = '42501'; end if;
  if p_role not in ('EXPERT', 'DEALER', 'REPORTER') then raise exception 'Unknown role'; end if;
  insert into public.staff_roles (user_id, role, granted_by) values (p_user, p_role, auth.uid())
  on conflict do nothing;
  update public.role_requests set status = 'approved', decided_by = auth.uid(), decided_at = now()
  where user_id = p_user and role = p_role;
  if public.kr_is_super_admin() then perform public.kr_audit('grant_role', p_user::text, null, jsonb_build_object('role', p_role), null); end if;
end $$;

-- Taking a role away: ADMIN only through the team (audited, emailed).
create or replace function public.kr_revoke_role(p_user uuid, p_role text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if p_role = 'ADMIN' then
    perform public.kr_super_team_remove(p_user);
    return;
  end if;
  if not public.kr_team_can('approvals') then raise exception 'Only an admin can do this'; end if;
  delete from public.staff_roles where user_id = p_user and role = p_role;
end $$;

-- Admin → Security → Admin team and Super Admin → People "Give Admin": now the Team section.
create or replace function public.kr_add_admin(p_email text) returns text
language plpgsql security definer set search_path = public as $$
begin
  raise exception 'Use Super Admin → Team → Add to my KashRoot team.' using errcode = '42501';
end $$;
create or replace function public.kr_super_set_admin(p_user uuid, p_admin boolean, p_reason text) returns text
language plpgsql security definer set search_path = public, auth as $$
begin
  raise exception 'Use Super Admin → Team: Add to my KashRoot team, or Remove from the team.' using errcode = '42501';
end $$;

-- Settings ("Ask everyone to tap the box"): the Super Admin, or a team member with Settings ticked.
create or replace function public.kr_super_set_gate_tap(p_on boolean) returns boolean
language plpgsql security definer set search_path = public as $$
declare was boolean;
begin
  if not public.kr_team_can('settings') then raise exception 'Only the Super Admin can do this.' using errcode = '42501'; end if;
  insert into public.kr_settings (id) values (1) on conflict (id) do nothing;
  select gate_tap into was from public.kr_settings where id = 1;
  update public.kr_settings set gate_tap = coalesce(p_on, false), updated_at = now() where id = 1;
  perform public.kr_audit('set_gate_tap', 'security gate', jsonb_build_object('tap', was), jsonb_build_object('tap', coalesce(p_on, false)), null);
  return coalesce(p_on, false);
end $$;

-- Businesses: the Super Admin, or a team member with Businesses ticked (read only — suspending
-- stays with the Super Admin, kr_super_suspend_org).
create or replace function public.kr_super_orgs() returns table (id uuid, name text, kind text, created_at timestamptz, members bigint, owners text[], suspended boolean, suspended_reason text, has_payout boolean)
language plpgsql stable security definer set search_path = public, auth as $$
begin
  if not public.kr_team_can('businesses') then raise exception 'Only the Super Admin can see this.' using errcode = '42501'; end if;
  return query
  select o.id, o.name, o.kind, o.created_at,
         (select count(*) from public.org_members m where m.org_id = o.id),
         coalesce((select array_agg(u.email::text) from public.org_members m join auth.users u on u.id = m.user_id where m.org_id = o.id and m.role = 'owner'), '{}'),
         o.suspended_at is not null, o.suspended_reason,
         exists (select 1 from public.org_payout_accounts p where p.org_id = o.id)
    from public.organisations o order by o.created_at desc;
end $$;

notify pgrst, 'reload schema';

-- ════════ 20261118000000_business_orders.sql ════════
-- KashRoot: Business Owner consoles, stage 3 — shop and dealer orders, and drivers, run by a
-- business (20261115000000_business_consoles.sql, 20261116000000_business_listings.sql).
--   * A seller who owns a business puts their own products in it (market_listings.org_id); orders
--     for them carry the business (market_orders.org_id, set from the product when ordered).
--   * Everyone in the business (owner, managers, staff) sees those orders and does the seller's
--     steps: accept or decline, money received, ship, share the location, the driver's link,
--     report a problem. Each order keeps who did it last (handled_by).
--   * Drivers: the owner and managers keep the business's list of drivers (name, mobile, vehicle);
--     anyone in the business ships an order with one of them. Only a driver of the order's own
--     business can be given it.
--   * Buyers pay the business's bank / UPI details once the owner has set them (otherwise the
--     seller's own, as before). KashRoot never holds money.
--   * While KashRoot has paused a business, its team can do nothing with its orders; the seller
--     who listed the product still can. Changing the product itself stays with that seller.
-- Run after 20261116000000_business_listings.sql. Safe to run again; no existing row changes.

alter table public.market_listings add column if not exists org_id uuid references public.organisations (id) on delete set null;
create index if not exists market_listings_org on public.market_listings (org_id) where org_id is not null;
alter table public.market_orders add column if not exists org_id uuid references public.organisations (id) on delete set null;
alter table public.market_orders add column if not exists handled_by uuid references auth.users (id) on delete set null;
create index if not exists market_orders_org on public.market_orders (org_id, created_at desc) where org_id is not null;

-- The signed-in person's role in a business that is not paused (null: none).
create or replace function public.kr_org_active_role(p_org uuid) returns text
language sql stable security definer set search_path = public as $$
  select m.role
    from public.organisations o
    join public.org_members m on m.org_id = o.id and m.user_id = auth.uid()
   where o.id = p_org and o.suspended_at is null
$$;
revoke all on function public.kr_org_active_role(uuid) from public, anon;
grant execute on function public.kr_org_active_role(uuid) to authenticated;

-- Whether the signed-in person may do the seller's steps on an order: the seller, or anyone in
-- the business the order belongs to (not while it is paused).
create or replace function public.kr_order_team(p_seller uuid, p_org uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select auth.uid() is not null and (p_seller = auth.uid() or (p_org is not null and public.kr_org_active_role(p_org) is not null))
$$;
revoke all on function public.kr_order_team(uuid, uuid) from public, anon;
grant execute on function public.kr_order_team(uuid, uuid) to authenticated;

-- A product goes into a business only by the seller who listed it AND owns that business; nobody
-- moves a product to another person.
create or replace function public.kr_market_listing_org_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return new; end if; -- SQL Editor / migrations
  if tg_op = 'UPDATE' and new.seller_id is distinct from old.seller_id then
    raise exception 'A product stays with the seller who listed it.' using errcode = '42501';
  end if;
  if new.org_id is not null and (tg_op = 'INSERT' or new.org_id is distinct from old.org_id) then
    if new.seller_id is distinct from auth.uid() or public.kr_org_role(new.org_id) is distinct from 'owner' then
      raise exception 'Only the owner of the business can put their own product in it.' using errcode = '42501';
    end if;
    perform public.kr_org_writable(new.org_id);
  end if;
  return new;
end $$;
revoke execute on function public.kr_market_listing_org_guard() from public, anon, authenticated;
drop trigger if exists market_listings_org_guard on public.market_listings;
create trigger market_listings_org_guard before insert or update on public.market_listings
  for each row execute function public.kr_market_listing_org_guard();

-- Put a product in a business, or take it out (p_org null). Orders already made keep theirs.
create or replace function public.kr_org_attach_product(p_listing uuid, p_org uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.market_listings where id = p_listing and seller_id = auth.uid()) then
    raise exception 'This is not your product.' using errcode = '42501';
  end if;
  update public.market_listings set org_id = p_org where id = p_listing; -- the guard above checks the rest
end $$;
revoke all on function public.kr_org_attach_product(uuid, uuid) from public, anon;
grant execute on function public.kr_org_attach_product(uuid, uuid) to authenticated;

-- A new order belongs to its product's business (after market_orders_before has set the seller);
-- nobody changes it later, and who handled it starts empty.
create or replace function public.kr_order_org() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    new.org_id := (select l.org_id from public.market_listings l where l.id = new.listing_id);
    new.handled_by := null;
  else
    new.org_id := old.org_id;
  end if;
  return new;
end $$;
revoke execute on function public.kr_order_org() from public, anon, authenticated;
drop trigger if exists market_orders_org on public.market_orders;
create trigger market_orders_org before insert or update on public.market_orders
  for each row execute function public.kr_order_org();

-- Where a buyer pays for an order: the business's details when the order is in a business that
-- has set them and is not paused, otherwise the seller's own (payout_accounts).
create or replace function public.kr_order_payee(p_org uuid, p_seller uuid)
returns table (account_name text, upi_id text, account_number text, ifsc text, bank_name text)
language sql stable security definer set search_path = public as $$
  select x.account_name, x.upi_id, x.account_number, x.ifsc, x.bank_name from (
    select p.account_name, p.upi_id, p.account_number, p.ifsc, p.bank_name, 0 as pick
      from public.organisations o
      join public.org_payout_accounts p on p.org_id = o.id
     where o.id = p_org and o.suspended_at is null
    union all
    select a.account_name, a.upi_id, a.account_number, a.ifsc, a.bank_name, 1
      from public.payout_accounts a where a.user_id = p_seller
  ) x order by x.pick limit 1
$$;
revoke execute on function public.kr_order_payee(uuid, uuid) from public, anon, authenticated;

-- The business sees its products (even hidden ones) and their orders.
drop policy if exists "Business sees its products" on public.market_listings;
create policy "Business sees its products" on public.market_listings for select to authenticated
  using (org_id is not null and public.kr_org_active_role(org_id) is not null);
drop policy if exists "Business sees its orders" on public.market_orders;
create policy "Business sees its orders" on public.market_orders for select to authenticated
  using (org_id is not null and public.kr_org_active_role(org_id) is not null);

-- ───────────────────────── drivers ─────────────────────────
create table if not exists public.org_drivers (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references public.organisations (id) on delete cascade,
  name       text not null check (char_length(btrim(name)) between 1 and 80),
  phone      text not null check (phone ~ '^[6-9][0-9]{9}$'),
  vehicle    text check (vehicle is null or char_length(vehicle) between 2 and 40),
  added_by   uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  unique (org_id, phone)
);
alter table public.org_drivers enable row level security;
revoke all on public.org_drivers from anon, authenticated;
grant select on public.org_drivers to authenticated;
drop policy if exists "Business sees its drivers" on public.org_drivers;
create policy "Business sees its drivers" on public.org_drivers for select to authenticated
  using (public.kr_org_role(org_id) is not null);

-- Add a driver (or change the name / vehicle of one with the same mobile). Owner and managers.
create or replace function public.kr_org_driver_save(p_org uuid, p_name text, p_phone text, p_vehicle text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare ph text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'); v text := upper(nullif(btrim(coalesce(p_vehicle, '')), '')); k uuid;
begin
  if coalesce(public.kr_org_role(p_org), '') not in ('owner', 'manager') then
    raise exception 'Only the owner or a manager can change the drivers.' using errcode = '42501';
  end if;
  perform public.kr_org_writable(p_org);
  if char_length(btrim(coalesce(p_name, ''))) not between 1 and 80 then raise exception 'Write the driver’s name.'; end if;
  if char_length(ph) = 12 and ph like '91%' then ph := substr(ph, 3); end if;
  if ph !~ '^[6-9][0-9]{9}$' then raise exception 'Write the driver’s 10-digit mobile number, for example 9876543210.'; end if;
  if v is not null and char_length(v) not between 2 and 40 then raise exception 'Write the vehicle number, for example JK01 AB 1234 — or leave it empty.'; end if;
  if (select count(*) from public.org_drivers where org_id = p_org) >= 200 then raise exception 'A business can keep up to 200 drivers.'; end if;
  insert into public.org_drivers (org_id, name, phone, vehicle, added_by)
  values (p_org, btrim(p_name), ph, v, auth.uid())
  on conflict (org_id, phone) do update set name = excluded.name, vehicle = excluded.vehicle
  returning id into k;
  return k;
end $$;
revoke all on function public.kr_org_driver_save(uuid, text, text, text) from public, anon;
grant execute on function public.kr_org_driver_save(uuid, text, text, text) to authenticated;

create or replace function public.kr_org_driver_remove(p_driver uuid) returns void
language plpgsql security definer set search_path = public as $$
declare d public.org_drivers;
begin
  select * into d from public.org_drivers where id = p_driver;
  if not found or coalesce(public.kr_org_role(d.org_id), '') not in ('owner', 'manager') then
    raise exception 'Only the owner or a manager can change the drivers.' using errcode = '42501';
  end if;
  perform public.kr_org_writable(d.org_id);
  delete from public.org_drivers where id = p_driver;
end $$;
revoke all on function public.kr_org_driver_remove(uuid) from public, anon;
grant execute on function public.kr_org_driver_remove(uuid) to authenticated;

-- ───────────── the seller's steps: the seller, or their business's team ─────────────
-- From 20261026000000_shop_orders.sql; the seller's steps are now also for everyone in the business
-- the order belongs to (kr_order_team), the order keeps who did them, and a business's own bank /
-- UPI details count as "where buyers pay first".
create or replace function public.kr_shop_step(o public.market_orders, p_action text, p_ref text, p_note text)
returns public.market_orders language plpgsql security definer set search_path = public as $$
declare r public.market_orders; l public.market_listings; b uuid := o.basket;
begin
  perform 1 from public.market_orders where basket = b for update;
  if p_action = 'accept' then
    if o.status <> 'placed' then raise exception 'This order is already %', o.status; end if;
    if not exists (select 1 from public.kr_order_payee(o.org_id, o.seller_id)) then
      raise exception 'Add where buyers pay first (UPI ID or bank account): the business’s in My business, or your own. Then accept the order.';
    end if;
    for r in select * from public.market_orders where basket = b order by created_at loop
      select * into l from public.market_listings where id = r.listing_id for update;
      if found then
        if l.quantity < r.quantity then
          raise exception 'Only % % of % left in stock. Add stock first, or decline the order.', trim_scale(l.quantity), l.unit, l.product;
        end if;
        update public.market_listings set quantity = quantity - r.quantity where id = l.id;
      end if;
    end loop;
    update public.market_orders set status = 'accepted', seller_note = coalesce(left(p_note, 300), seller_note) where basket = b;
  elsif p_action = 'reject' then
    if o.status <> 'placed' then raise exception 'This order is already %', o.status; end if;
    update public.market_orders set status = 'rejected', seller_note = left(p_note, 300) where basket = b;
  elsif p_action = 'cancel' then
    if o.status = 'placed' then
      update public.market_orders set status = 'cancelled' where basket = b;
    elsif o.status = 'accepted' and o.payment_state = 'unpaid' then
      perform public.kr_shop_restock(b);
      update public.market_orders set status = 'cancelled' where basket = b;
    elsif o.status = 'accepted' then
      raise exception 'You have already paid for this order. Call the seller, or press “Report a problem”.';
    else
      raise exception 'This order is already %. It cannot be cancelled now.', o.status;
    end if;
  elsif p_action = 'seller_cancel' then
    if not (o.status = 'accepted' and o.payment_state = 'unpaid') then raise exception 'You can cancel only while the buyer has not paid'; end if;
    -- The buyer gave a payment reference: the seller cannot just cancel it away.
    if o.payment_ref is not null then
      raise exception 'The buyer says they paid (reference %). Check your bank or UPI app again, or call the buyer. If the money did not come, press “Report a problem”.', o.payment_ref;
    end if;
    perform public.kr_shop_restock(b);
    update public.market_orders set status = 'cancelled', seller_note = coalesce(left(p_note, 300), 'Cancelled by the seller: the payment did not come.') where basket = b;
  elsif p_action = 'pay' then
    if o.status = 'placed' then raise exception 'Wait until the seller accepts the order. Then pay.'; end if;
    if o.status <> 'accepted' then raise exception 'This order is already %', o.status; end if;
    if o.payment_state = 'received' then raise exception 'The seller has already confirmed your payment'; end if;
    if p_ref is null or p_ref !~ '^[A-Za-z0-9]{6,30}$' then
      raise exception 'Enter the payment reference (UTR) from your UPI app or bank: 6 to 30 letters or numbers, no spaces.';
    end if;
    -- A new payment: an older "money not received" note no longer applies.
    update public.market_orders set payment_state = 'paid', payment_ref = p_ref, paid_at = now(), seller_note = null where basket = b;
  elsif p_action in ('confirm_payment', 'not_received') then
    -- "Money received" also works after "not received", when the money came late.
    if o.status <> 'accepted' or not (o.payment_state = 'paid' or (p_action = 'confirm_payment' and o.payment_state = 'unpaid' and o.payment_ref is not null)) then
      raise exception 'The buyer has not marked this order paid yet';
    end if;
    if p_action = 'confirm_payment' then
      update public.market_orders set payment_state = 'received', payment_confirmed_at = now(), seller_note = null where basket = b;
    else
      update public.market_orders set payment_state = 'unpaid', seller_note = coalesce(left(p_note, 300), 'The money has not reached the seller yet.') where basket = b;
    end if;
  elsif p_action = 'ship' then
    raise exception 'Write the vehicle or courier first, then press “Mark shipped”';
  elsif p_action = 'delivered' then
    if o.status <> 'shipped' then raise exception 'The seller has not shipped this order yet'; end if;
    update public.market_orders set status = 'completed', delivered_at = now() where basket = b;
  elsif p_action in ('dispute', 'seller_dispute') then
    -- "Report a problem", by the buyer or (for a payment the seller cannot
    -- find) the seller. KashRoot's admins see it. Not shipped yet: the goods
    -- are still with the seller, so their stock goes back on sale.
    if o.status = 'placed' then raise exception 'The seller has not accepted this order yet. Press “Cancel order” instead.'; end if;
    if o.status = 'disputed' then raise exception 'A problem is already reported on this order.'; end if;
    if o.status not in ('accepted', 'shipped') then raise exception 'This order is already %. A problem cannot be reported now.', o.status; end if;
    if btrim(coalesce(p_note, '')) = '' then raise exception 'Write what went wrong, for example: wrong item, broken, not delivered, money not received.'; end if;
    if o.status = 'accepted' then perform public.kr_shop_restock(b); end if;
    if p_action = 'dispute' then
      update public.market_orders set status = 'disputed', buyer_note = left(btrim(p_note), 300) where basket = b;
    else
      update public.market_orders set status = 'disputed', seller_note = left(btrim(p_note), 300) where basket = b;
    end if;
  end if;
  select * into r from public.market_orders where id = o.id;
  return r;
end $$;

create or replace function public.kr_order_action(p_order uuid, p_action text, p_ref text default null, p_note text default null)
returns public.market_orders language plpgsql security definer set search_path = public as $$
declare o public.market_orders; l public.market_listings; seller boolean := false;
begin
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if p_action in ('accept', 'reject', 'ship', 'confirm_payment', 'not_received', 'seller_cancel', 'seller_dispute') then
    if not public.kr_order_team(o.seller_id, o.org_id) then raise exception 'Only the seller or their business team can do this'; end if;
    seller := true;
  elsif p_action in ('cancel', 'delivered', 'pay', 'dispute') then
    if o.buyer_id is distinct from auth.uid() then raise exception 'Only the buyer can do this'; end if;
  else
    raise exception 'Unknown action';
  end if;
  if o.pay_first and o.basket is not null then
    o := public.kr_shop_step(o, p_action, p_ref, p_note);
    -- Who in the business did it (the whole basket).
    if seller then update public.market_orders set handled_by = auth.uid() where basket = o.basket; select * into o from public.market_orders where id = p_order; end if;
    return o;
  end if;
  if p_action in ('not_received', 'seller_cancel', 'seller_dispute') then raise exception 'Unknown action'; end if;

  if p_action = 'accept' then
    if o.status <> 'placed' then raise exception 'Order is already %', o.status; end if;
    select * into l from public.market_listings where id = o.listing_id for update;
    if found then
      if l.quantity < o.quantity then raise exception 'Only % % left in stock', l.quantity, l.unit; end if;
      update public.market_listings set quantity = quantity - o.quantity where id = l.id;
    end if;
    update public.market_orders set status = 'accepted', seller_note = left(p_note, 300) where id = p_order returning * into o;
  elsif p_action = 'reject' then
    if o.status <> 'placed' then raise exception 'Order is already %', o.status; end if;
    update public.market_orders set status = 'rejected', seller_note = left(p_note, 300) where id = p_order returning * into o;
  elsif p_action = 'ship' then
    if o.status <> 'accepted' then raise exception 'Accept the order first'; end if;
    update public.market_orders set status = 'shipped', shipped_at = now(), seller_note = coalesce(left(p_note, 300), seller_note) where id = p_order returning * into o;
  elsif p_action = 'cancel' then
    if o.status <> 'placed' then raise exception 'The seller has already accepted this order'; end if;
    update public.market_orders set status = 'cancelled' where id = p_order returning * into o;
  elsif p_action = 'delivered' then
    if o.status not in ('accepted', 'shipped') then raise exception 'Order is %', o.status; end if;
    update public.market_orders set status = 'delivered', delivered_at = now() where id = p_order returning * into o;
  elsif p_action = 'pay' then
    if o.status not in ('delivered', 'paid') then raise exception 'Confirm the delivery first'; end if;
    if p_ref is null or p_ref !~ '^[A-Za-z0-9]{6,30}$' then raise exception 'Enter the 12-digit UPI reference (UTR) from your payment app'; end if;
    update public.market_orders set status = 'paid', payment_ref = p_ref, paid_at = now() where id = p_order returning * into o;
  elsif p_action = 'dispute' then
    if o.status in ('completed', 'cancelled', 'rejected') then raise exception 'Order is %', o.status; end if;
    update public.market_orders set status = 'disputed', buyer_note = left(p_note, 300) where id = p_order returning * into o;
  elsif p_action = 'confirm_payment' then
    if o.status <> 'paid' then raise exception 'The buyer has not marked this order paid yet'; end if;
    update public.market_orders set status = 'completed', payment_confirmed_at = now() where id = p_order returning * into o;
  end if;
  if seller then update public.market_orders set handled_by = auth.uid() where id = p_order returning * into o; end if;
  return o;
end $$;

create or replace function public.kr_order_ship(p_order uuid, p_vehicle text, p_driver_name text default null, p_driver_phone text default null, p_note text default null)
returns public.market_orders language plpgsql security definer set search_path = public as $$
declare o public.market_orders; v text := btrim(coalesce(p_vehicle, '')); ph text := regexp_replace(coalesce(p_driver_phone, ''), '\D', '', 'g');
begin
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if not public.kr_order_team(o.seller_id, o.org_id) then raise exception 'Only the seller or their business team can do this'; end if;
  if o.status not in ('accepted', 'shipped') then raise exception 'This order is %. It cannot be shipped now.', o.status; end if;
  if o.pay_first and o.status = 'accepted' and o.payment_state is distinct from 'received' then
    raise exception 'Ship after the money reaches you. First press “Money received”.';
  end if;
  if char_length(v) < 2 or char_length(v) > 40 then
    raise exception 'Write the vehicle number or the courier name (for example JK01 AB 1234, or India Post).';
  end if;
  if char_length(ph) = 12 and ph like '91%' then ph := substr(ph, 3); end if;
  if ph <> '' and ph !~ '^[6-9][0-9]{9}$' then
    raise exception 'Write the driver’s 10-digit mobile number (for example 9876543210), or leave it empty.';
  end if;
  update public.market_orders
     set status = 'shipped', shipped_at = coalesce(shipped_at, now()), ship_vehicle = upper(v),
         driver_name = nullif(left(btrim(coalesce(p_driver_name, '')), 80), ''), driver_phone = nullif(ph, ''),
         seller_note = coalesce(left(nullif(btrim(p_note), ''), 300), seller_note), handled_by = auth.uid()
   where (o.basket is not null and basket = o.basket) or (o.basket is null and id = o.id);
  select * into o from public.market_orders where id = p_order;
  return o;
end $$;

create or replace function public.kr_order_location(p_order uuid, p_lat double precision, p_lon double precision, p_accuracy real default null)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare o public.market_orders;
begin
  if p_lat is null or p_lon is null or p_lat not between -90 and 90 or p_lon not between -180 and 180 then raise exception 'Bad location'; end if;
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if not public.kr_order_team(o.seller_id, o.org_id) then raise exception 'Only the seller or their business team can do this'; end if;
  if o.status = 'accepted' or o.status = 'placed' then raise exception 'Share the location after the order is shipped'; end if;
  if o.status <> 'shipped' then raise exception 'This order is not on the way any more. Sharing the location has stopped.'; end if;
  if o.last_at is not null and o.last_at > now() - interval '10 seconds' then return o.last_at; end if;
  update public.market_orders set last_lat = p_lat, last_lon = p_lon, last_accuracy = p_accuracy, last_at = now()
   where (o.basket is not null and basket = o.basket) or (o.basket is null and id = o.id);
  return now();
end $$;

create or replace function public.kr_order_driver_link(p_order uuid) returns text
language plpgsql security definer set search_path = public as $$
declare o public.market_orders; k uuid; t text;
begin
  select * into o from public.market_orders where id = p_order;
  if not found then raise exception 'Order not found'; end if;
  if not public.kr_order_team(o.seller_id, o.org_id) then raise exception 'Only the seller or their business team can do this'; end if;
  if o.status not in ('accepted', 'shipped') or (o.pay_first and o.status = 'accepted' and o.payment_state is distinct from 'received') then
    raise exception 'Make the driver link when the order is ready to ship';
  end if;
  k := coalesce(o.basket, o.id);
  insert into public.market_order_drivers (basket) values (k) on conflict (basket) do nothing;
  select token into t from public.market_order_drivers where basket = k;
  return t;
end $$;

-- Ship an order with one of the business's drivers: their name and mobile go on the order (the
-- buyer can call them), and their vehicle unless another is written. Only a driver of the order's
-- own business; anyone in that business may do it.
create or replace function public.kr_order_assign_driver(p_order uuid, p_driver uuid, p_vehicle text default null, p_note text default null)
returns public.market_orders language plpgsql security definer set search_path = public as $$
declare o public.market_orders; d public.org_drivers;
begin
  select * into o from public.market_orders where id = p_order;
  if not found then raise exception 'Order not found'; end if;
  if o.org_id is null or public.kr_org_active_role(o.org_id) is null then
    raise exception 'Only the business''s team can give this order to one of its drivers.' using errcode = '42501';
  end if;
  select * into d from public.org_drivers where id = p_driver and org_id = o.org_id;
  if not found then raise exception 'That driver is not in this business''s list.'; end if;
  return public.kr_order_ship(p_order, coalesce(nullif(btrim(coalesce(p_vehicle, '')), ''), d.vehicle), d.name, d.phone, p_note);
end $$;
revoke all on function public.kr_order_assign_driver(uuid, uuid, text, text) from public, anon;
grant execute on function public.kr_order_assign_driver(uuid, uuid, text, text) to authenticated;

-- From 20261116000000_business_listings.sql; an order in a business is now paid to the business's
-- details when it has them (kr_order_payee), like a booking.
create or replace function public.kr_payment_details(p_kind text, p_id uuid)
returns table (account_name text, upi_id text, account_number text, ifsc text, bank_name text)
language plpgsql stable security definer set search_path = public as $$
declare payee uuid; listing uuid; org uuid;
begin
  if p_kind = 'booking' then
    select owner_id, listing_id into payee, listing from public.rental_bookings where id = p_id and renter_id = auth.uid() and status in ('requested', 'paid', 'confirmed');
  elsif p_kind = 'order' then
    select seller_id, org_id into payee, org from public.market_orders where id = p_id and buyer_id = auth.uid() and status in ('accepted', 'shipped', 'delivered', 'paid');
  end if;
  if payee is null then return; end if;
  if listing is not null then
    return query select a.account_name, a.upi_id, a.account_number, a.ifsc, a.bank_name from public.kr_booking_payee(listing, payee) a;
    return;
  end if;
  return query select a.account_name, a.upi_id, a.account_number, a.ifsc, a.bank_name from public.kr_order_payee(org, payee) a;
end $$;

notify pgrst, 'reload schema';

-- ════════ 20261119000000_payout_two_step.sql ════════
-- KashRoot: two-step sign-in before changing where people pay you (payout_accounts).
-- Adding the details the first time stays as before (identity check first, and an email to the
-- account); changing or removing details that are already there now needs two-step sign-in (aal2),
-- like a business's details (20261115000000_business_consoles.sql). Someone with a stolen password
-- cannot send a farmer's or seller's payments to their own account. Removing needs it too, or
-- "remove, then add new" would get round it. Functions that write these rows for KashRoot (as the
-- database owner) are not affected. Run after 20261111000000_admin_mfa.sql. Safe to run again.

drop policy if exists "Two-step before changing payout details" on public.payout_accounts;
create policy "Two-step before changing payout details" on public.payout_accounts as restrictive for update to authenticated
  using (public.kr_aal2()) with check (public.kr_aal2());
drop policy if exists "Two-step before removing payout details" on public.payout_accounts;
create policy "Two-step before removing payout details" on public.payout_accounts as restrictive for delete to authenticated
  using (public.kr_aal2());

notify pgrst, 'reload schema';

-- ════════ 20261120000000_trip_lock.sql ════════
-- KashRoot: a driver's trip that cannot be stopped quietly, places picked on the map, and
-- "location lost" alerts (Tracking portal, app/drive/<token>).
--   consignments  + origin_lat/lng, dest_lat/lng: where the load starts and goes, from the place
--                   search (optional; older loads have only the names). Used for the Google Maps
--                   route link and the distance left.
--                 + delivery_code: 6 digits, seen only by the sender (their own row). The sender
--                   gives it to the receiver; the driver types it when the load arrives. That is
--                   the only way the DRIVER can end the trip — there is no "stop sharing".
--                 + delivery_tries: wrong codes typed; after 5 the driver cannot end the trip
--                   any more and the sender marks it delivered.
--                 + consent_at, trip_started_at: the driver agreed to share their location until
--                   delivery, and when the trip started.
--                 + lost_at: during a trip, no position for 5 minutes (GPS off, location blocked,
--                   page closed, no network). Cleared by the next position.
--   consignment_events  what happened on the trip: started, lost, back, the driver's phone saying
--                   GPS is off / location is blocked / the page was closed, wrong codes, delivered,
--                   cancelled. Nobody can change or delete them; the sender reads their own.
--   kr_driver_start(token, consent)   the driver agrees and the trip starts.
--   kr_driver_signal(token, kind)     the driver's page reports a problem (at most once a minute per kind).
--   kr_driver_delivered(token, code)  ends the trip only with the receiver's code. The old
--                   one-argument version (end without a code) is removed.
--   kr_trip_watch(secret)             marks trips lost and queues one email to the sender
--                   ("trip_lost"); the KashRoot server runs it before sending emails
--                   (/api/email/flush). With pg_cron enabled it also runs every 5 minutes.
--   kr_track       also gives the start and destination points and whether the location is lost
--                   (never the delivery code, the driver link or the events).
-- A website cannot force a phone to share its location: the phone's owner can always turn GPS
-- off. This makes it impossible to stop from KashRoot and impossible to hide: the sender is told.
-- Run after 20261119000000_payout_two_step.sql. Safe to run again.

alter table public.consignments add column if not exists origin_lat double precision;
alter table public.consignments add column if not exists origin_lng double precision;
alter table public.consignments add column if not exists dest_lat double precision;
alter table public.consignments add column if not exists dest_lng double precision;
alter table public.consignments add column if not exists delivery_code text;
alter table public.consignments add column if not exists delivery_tries integer not null default 0;
alter table public.consignments add column if not exists consent_at timestamptz;
alter table public.consignments add column if not exists trip_started_at timestamptz;
alter table public.consignments add column if not exists lost_at timestamptz;

alter table public.consignments alter column delivery_code set default lpad((floor(random() * 1000000))::int::text, 6, '0');
update public.consignments set delivery_code = lpad((floor(random() * 1000000))::int::text, 6, '0') where delivery_code is null;

alter table public.consignments drop constraint if exists consignments_points_check;
alter table public.consignments add constraint consignments_points_check check (
  (origin_lat is null or origin_lat between -90 and 90) and (origin_lng is null or origin_lng between -180 and 180)
  and (dest_lat is null or dest_lat between -90 and 90) and (dest_lng is null or dest_lng between -180 and 180));
alter table public.consignments drop constraint if exists consignments_delivery_code_check;
alter table public.consignments add constraint consignments_delivery_code_check check (delivery_code is null or delivery_code ~ '^[0-9]{6}$');

create table if not exists public.consignment_events (
  id     bigint generated always as identity primary key,
  code   text not null references public.consignments (code) on delete cascade,
  kind   text not null check (kind in ('started', 'resumed', 'lost', 'back', 'gps_off', 'location_blocked', 'page_closed',
                                       'code_wrong', 'code_locked', 'delivered', 'cancelled')),
  detail text check (detail is null or char_length(detail) <= 120),
  at     timestamptz not null default now()
);
create index if not exists consignment_events_code on public.consignment_events (code, id desc);
alter table public.consignment_events enable row level security;
revoke all on public.consignment_events from anon, authenticated;
grant select on public.consignment_events to authenticated;
drop policy if exists "Senders read their trip events" on public.consignment_events;
create policy "Senders read their trip events" on public.consignment_events for select to authenticated
  using (exists (select 1 from public.consignments c where c.code = consignment_events.code and c.owner_id = auth.uid()));

-- Every status change (also the sender's own "Mark delivered" / cancel) goes into the events.
create or replace function public.kr_consignment_status_event() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status and new.status in ('delivered', 'cancelled') then
    insert into public.consignment_events (code, kind, detail)
    values (new.code, new.status, case when auth.uid() = new.owner_id then 'by the sender' else 'with the receiver''s code' end);
  end if;
  return new;
end $$;
drop trigger if exists consignments_status_event on public.consignments;
create trigger consignments_status_event after update of status on public.consignments
  for each row execute function public.kr_consignment_status_event();

-- What the driver's page needs (never the delivery code or the sender's account).
create or replace function public.kr_driver_view(p_token text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('code', code, 'origin', origin, 'destination', destination, 'cargo', cargo,
                            'vehicle_no', vehicle_no, 'status', status, 'last_seen', last_seen,
                            'started', trip_started_at is not null, 'consent_at', consent_at,
                            'origin_lat', origin_lat, 'origin_lng', origin_lng, 'dest_lat', dest_lat, 'dest_lng', dest_lng,
                            'code_locked', delivery_tries >= 5)
  from public.consignments where driver_token = p_token
$$;

-- The driver agrees to share their location until delivery, and the trip starts.
create or replace function public.kr_driver_start(p_token text, p_consent boolean) returns text
language plpgsql security definer set search_path = public as $$
declare c public.consignments;
begin
  select * into c from public.consignments where driver_token = p_token for update;
  if not found then raise exception 'This driver link is not valid'; end if;
  if c.status in ('delivered', 'cancelled') then return c.status; end if;
  if p_consent is not true then raise exception 'The driver must agree to share their location for this trip'; end if;
  update public.consignments set consent_at = coalesce(consent_at, now()), trip_started_at = coalesce(trip_started_at, now()),
    status = 'in_transit'
  where code = c.code;
  insert into public.consignment_events (code, kind) values (c.code, case when c.trip_started_at is null then 'started' else 'resumed' end);
  return 'in_transit';
end $$;

-- A position from the driver's phone (as before), and the trip is no longer "lost".
create or replace function public.kr_driver_ping(p_token text, p_lat double precision, p_lng double precision, p_accuracy real default null)
returns text language plpgsql security definer set search_path = public as $$
declare c public.consignments;
begin
  if p_lat is null or p_lng is null or p_lat not between -90 and 90 or p_lng not between -180 and 180 then raise exception 'Bad location'; end if;
  select * into c from public.consignments where driver_token = p_token for update;
  if not found then raise exception 'This driver link is not valid'; end if;
  if c.status in ('delivered', 'cancelled') then return c.status; end if;
  if c.lost_at is not null then
    update public.consignments set lost_at = null where code = c.code;
    insert into public.consignment_events (code, kind) values (c.code, 'back');
  end if;
  -- At most one stored point every 20 seconds.
  if c.last_seen is not null and c.last_seen > now() - interval '20 seconds' then return c.status; end if;
  update public.consignments set last_lat = p_lat, last_lng = p_lng, last_accuracy = p_accuracy, last_seen = now(),
    trip_started_at = coalesce(trip_started_at, now()),
    status = case when status = 'booked' then 'in_transit' else status end
  where code = c.code;
  insert into public.consignment_points (code, lat, lng) values (c.code, p_lat, p_lng);
  delete from public.consignment_points where code = c.code and id not in (select id from public.consignment_points where code = c.code order by id desc limit 500);
  return 'in_transit';
end $$;

-- The driver's page says something is wrong (GPS off, location blocked, page closed).
create or replace function public.kr_driver_signal(p_token text, p_kind text) returns boolean
language plpgsql security definer set search_path = public as $$
declare c public.consignments;
begin
  select * into c from public.consignments where driver_token = p_token;
  if not found then raise exception 'This driver link is not valid'; end if;
  if p_kind not in ('gps_off', 'location_blocked', 'page_closed') then raise exception 'Unknown signal'; end if;
  if c.status <> 'in_transit' then return false; end if;
  if exists (select 1 from public.consignment_events e where e.code = c.code and e.kind = p_kind and e.at > now() - interval '1 minute') then return false; end if;
  insert into public.consignment_events (code, kind) values (c.code, p_kind);
  return true;
end $$;

-- The load arrived: the driver types the receiver's code. Nothing else ends the trip from the driver's side.
drop function if exists public.kr_driver_delivered(text);
create or replace function public.kr_driver_delivered(p_token text, p_code text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare c public.consignments;
begin
  select * into c from public.consignments where driver_token = p_token for update;
  if not found then raise exception 'This driver link is not valid'; end if;
  if c.status in ('delivered', 'cancelled') then return jsonb_build_object('ok', c.status = 'delivered', 'status', c.status); end if;
  if c.delivery_tries >= 5 then return jsonb_build_object('ok', false, 'locked', true, 'left', 0); end if;
  if c.delivery_code is null or coalesce(regexp_replace(p_code, '\D', '', 'g'), '') <> c.delivery_code then
    update public.consignments set delivery_tries = delivery_tries + 1 where code = c.code;
    insert into public.consignment_events (code, kind) values (c.code, case when c.delivery_tries + 1 >= 5 then 'code_locked' else 'code_wrong' end);
    return jsonb_build_object('ok', false, 'locked', c.delivery_tries + 1 >= 5, 'left', greatest(0, 4 - c.delivery_tries));
  end if;
  update public.consignments set status = 'delivered', lost_at = null where code = c.code;
  return jsonb_build_object('ok', true, 'status', 'delivered');
end $$;

-- Anyone with the code: as before, plus the start / destination points and whether the location is lost.
create or replace function public.kr_track(p_code text) returns jsonb
language sql stable security definer set search_path = public as $$
  select case when c.code is null then null else jsonb_build_object(
    'code', c.code, 'vehicle_no', c.vehicle_no, 'driver_name', c.driver_name, 'driver_phone', c.driver_phone,
    'origin', c.origin, 'destination', c.destination, 'cargo', c.cargo, 'status', c.status,
    'last_lat', c.last_lat, 'last_lng', c.last_lng, 'last_accuracy', c.last_accuracy, 'last_seen', c.last_seen,
    'created_at', c.created_at,
    'origin_lat', c.origin_lat, 'origin_lng', c.origin_lng, 'dest_lat', c.dest_lat, 'dest_lng', c.dest_lng,
    'started', c.trip_started_at is not null,
    'lost', c.status = 'in_transit' and c.trip_started_at is not null
            and (c.lost_at is not null or coalesce(c.last_seen, c.trip_started_at) < now() - interval '5 minutes'),
    'trail', coalesce((select jsonb_agg(jsonb_build_object('lat', p.lat, 'lng', p.lng, 'at', p.at) order by p.id)
                       from (select * from public.consignment_points where code = c.code order by id desc limit 60) p), '[]'::jsonb)
  ) end
  from (select 1) one left join public.consignments c on c.code = upper(trim(p_code))
$$;

-- The email kinds: the one complete list (the same in every migration that sets it, newest: this one).
alter table public.email_outbox drop constraint if exists email_outbox_kind_check;
alter table public.email_outbox add constraint email_outbox_kind_check check (kind in (
  'help_new', 'help_ack', 'help_reply', 'help_resolved', 'payout_changed', 'password_changed', 'email_changed', 'phone_changed', 'new_signin', 'signin_locked', 'team_changed', 'trip_lost')) not valid;

-- Trips with no position for 5 minutes: mark them lost, write it in the events, and queue one
-- email to the sender (again only after the trip has been back and is lost again).
create or replace function public.kr_trip_watch_now() returns integer
language plpgsql security definer set search_path = public as $$
declare
  c record;
  n integer := 0;
begin
  for c in
    select * from public.consignments
     where status = 'in_transit' and trip_started_at is not null and lost_at is null
       and coalesce(last_seen, trip_started_at) < now() - interval '5 minutes'
     order by coalesce(last_seen, trip_started_at)
     limit 50
     for update skip locked
  loop
    update public.consignments set lost_at = now() where code = c.code;
    insert into public.consignment_events (code, kind, detail)
    values (c.code, 'lost', case when c.last_seen is null then 'no position since the trip started' else 'last position ' || to_char(c.last_seen at time zone 'Asia/Kolkata', 'DD Mon HH24:MI') || ' IST' end);
    insert into public.email_outbox (kind, user_id, ref, detail)
    values ('trip_lost', c.owner_id, c.code,
            left(c.origin || ' → ' || c.destination || coalesce(' · last seen ' || to_char(c.last_seen at time zone 'Asia/Kolkata', 'HH24:MI') || ' IST', ''), 80));
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.kr_trip_watch_now() from public, anon, authenticated;

-- For the KashRoot server (KYC_DB_SECRET), before it sends emails.
create or replace function public.kr_trip_watch(p_secret text) returns integer
language plpgsql security definer set search_path = public as $$
declare s text;
begin
  select kyc_secret into s from public.kr_settings where id = 1;
  if s is null or p_secret is null or p_secret <> s then raise exception 'not allowed' using errcode = '42501'; end if;
  return public.kr_trip_watch_now();
end $$;
revoke all on function public.kr_trip_watch(text) from public;
grant execute on function public.kr_trip_watch(text) to anon, authenticated;

-- Every 5 minutes, when pg_cron is enabled (Supabase → Database → Extensions → pg_cron). Without it,
-- the server's email runs (each tracking page asks for one) do the same.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'kashroot-trip-watch';
    perform cron.schedule('kashroot-trip-watch', '*/5 * * * *', 'select public.kr_trip_watch_now()');
  end if;
exception when others then
  raise notice 'pg_cron not used: %', sqlerrm;
end $$;

notify pgrst, 'reload schema';

-- ════════ 20261121000000_listing_packing_layers.sql ════════
-- Produce listings: add packing layers, single-box capacity, and live
-- camera/GPS verification metadata so buyers can compare like-for-like and
-- trust that photos/videos were captured live at the orchard (not uploaded
-- from a gallery). Columns are nullable so existing listings keep working;
-- all RLS policies are unchanged.

ALTER TABLE market_listings
ADD COLUMN IF NOT EXISTS box_capacity_kg numeric(6,2);

ALTER TABLE market_listings
ADD COLUMN IF NOT EXISTS packing_layers text;

ALTER TABLE market_listings
ADD COLUMN IF NOT EXISTS apples_per_box text;

-- Live camera + GPS verification metadata (engraved into photo/video pixels).
ALTER TABLE market_listings
ADD COLUMN IF NOT EXISTS captured_lat numeric(9,6);

ALTER TABLE market_listings
ADD COLUMN IF NOT EXISTS captured_lng numeric(9,6);

ALTER TABLE market_listings
ADD COLUMN IF NOT EXISTS captured_accuracy_m numeric(6,2);

ALTER TABLE market_listings
ADD COLUMN IF NOT EXISTS captured_address text;

ALTER TABLE market_listings
ADD COLUMN IF NOT EXISTS captured_at_iso timestamptz;

ALTER TABLE market_listings
ADD COLUMN IF NOT EXISTS is_live_camera_verified boolean DEFAULT false;

-- Helpful index for buyer-side filtering/sorting by packing layers.
CREATE INDEX IF NOT EXISTS idx_market_listings_packing_layers ON market_listings(packing_layers) WHERE packing_layers IS NOT NULL;

-- Comment the columns for clarity.
COMMENT ON COLUMN market_listings.box_capacity_kg IS 'Net weight of one box in kg (e.g. 16.0, 18.0, 20.0).';
COMMENT ON COLUMN market_listings.packing_layers IS 'Packing style per box (e.g. "4 Layer", "5 Layer", "3 Layer", "2 Layer (Half Box)", "Loose / Crate Packed").';
COMMENT ON COLUMN market_listings.apples_per_box IS 'Approximate apple count per box (e.g. "80–100 pieces", "125–150 pieces").';
COMMENT ON COLUMN market_listings.captured_lat IS 'Live GPS latitude of the photo/video capture location.';
COMMENT ON COLUMN market_listings.captured_lng IS 'Live GPS longitude of the photo/video capture location.';
COMMENT ON COLUMN market_listings.captured_accuracy_m IS 'GPS accuracy in metres at capture time.';
COMMENT ON COLUMN market_listings.captured_address IS 'Reverse-geocoded address of the capture location.';
COMMENT ON COLUMN market_listings.captured_at_iso IS 'ISO timestamp of the live capture.';
COMMENT ON COLUMN market_listings.is_live_camera_verified IS 'True when the listing photo/video was captured via live camera with GPS lock.';

notify pgrst, 'reload schema';

-- ════════ 20261122000000_order_live_gps_escrow.sql ════════
-- KashRoot: real-time mutual order GPS tracking, the true five-step order
-- lifecycle with escrow, and 100% Super Admin order visibility.
--
--   * market_orders grows two live GPS streams: the seller's origin
--     (orchard / pickup point — seller_live_*) and the buyer's live
--     destination (buyer_live_*), plus an escrow ledger (escrow_status
--     locked → released / refunded with timestamps) and accepted_at so the
--     five steps (placed → accepted → shipped → delivered → completed)
--     keep the time each was reached.
--   * kr_before_order keeps forcing a fresh insert to status 'placed' (a new
--     order is never "on the way"), pins seller identity from the listing as
--     before, and now locks the escrow on every new pay-after-delivery
--     order. Existing open orders are backfilled as locked. Kissan Tools
--     pay-first baskets are not escrowed — they keep their own payment flow.
--   * New RPCs:
--       kr_order_seller_gps — the seller (or their business team) pins the
--         dispatch origin and keeps it live.
--       kr_order_buyer_gps  — the buyer pins their live destination and
--         streams it while the order is open (fills delivery_lat/lon once).
--       kr_order_arrive     — the seller marks "Arrived at Buyer Location".
--       kr_order_release    — the buyer confirms delivery received: the
--         escrow releases to the farmer and the order completes.
--       kr_admin_orders     — admins read 100% of platform orders with full
--         specs, both GPS streams and the farmer's payout details.
--       kr_admin_escrow     — the Super Admin releases / refunds the escrow
--         (audited in audit_log).
--   * Admins (two-step sign-in + access code, kr_has_role('ADMIN')) now
--     SELECT every order, not only "disputed" ones.
-- Run after 20261121000000_listing_packing_layers.sql. Safe to run again;
-- no existing row changes (the backfill only fills empty escrow columns).

alter table public.market_orders
  add column if not exists seller_live_lat double precision,
  add column if not exists seller_live_lng double precision,
  add column if not exists seller_gps_accuracy real,
  add column if not exists seller_live_address text,
  add column if not exists seller_gps_updated_at timestamptz,
  add column if not exists buyer_live_lat double precision,
  add column if not exists buyer_live_lng double precision,
  add column if not exists buyer_gps_accuracy real,
  add column if not exists buyer_live_address text,
  add column if not exists buyer_gps_updated_at timestamptz,
  add column if not exists accepted_at timestamptz,
  add column if not exists escrow_status text check (escrow_status in ('locked', 'released', 'refunded')),
  add column if not exists escrow_locked_at timestamptz,
  add column if not exists escrow_released_at timestamptz;

create index if not exists market_orders_escrow on public.market_orders (escrow_status) where escrow_status is not null;

-- Every open pay-after-delivery order joins the escrow ledger as already
-- locked, so the live order shows "Payment in Escrow" from here on.
update public.market_orders
   set escrow_status = 'locked', escrow_locked_at = created_at
 where escrow_status is null and not coalesce(pay_first, false)
   and status in ('placed', 'accepted', 'shipped', 'delivered', 'paid', 'disputed');

-- kr_before_order from 20261026000000_shop_orders.sql, extended: the new
-- columns start null, and a pay-after-delivery order locks its escrow at the
-- moment it is placed. A new order is never set to "on the way" here.
create or replace function public.kr_before_order() returns trigger
language plpgsql security definer set search_path = public as $$
declare l public.market_listings; other public.market_orders;
begin
  select * into l from public.market_listings where id = new.listing_id;
  if not found or not l.active then raise exception 'This product is no longer listed'; end if;
  if l.seller_id = new.buyer_id then raise exception 'You cannot order your own product'; end if;
  if new.quantity > l.quantity then
    raise exception 'Only % % of % left. Order % or less.', trim_scale(l.quantity), l.unit, l.product, trim_scale(l.quantity);
  end if;
  new.seller_id := l.seller_id;
  new.seller_name := l.seller_name;
  new.seller_phone := l.phone;
  new.seller_district := l.district;
  new.product := l.product || coalesce(' · ' || l.variety, '');
  new.unit := l.unit;
  new.unit_price := l.price;
  new.amount := round(l.price * new.quantity, 2);
  new.status := 'placed';
  new.payment_ref := null;
  new.seller_note := null;
  new.pay_first := coalesce(new.pay_first, false);
  if new.pay_first then
    if l.category <> 'supplies' then raise exception 'Paying first is only for farm tools and inputs'; end if;
    new.basket := coalesce(new.basket, gen_random_uuid());
    select * into other from public.market_orders where basket = new.basket limit 1;
    if found and (other.buyer_id <> new.buyer_id or other.seller_id <> new.seller_id or other.status <> 'placed' or not other.pay_first) then
      raise exception 'One order can hold products from one seller only';
    end if;
    new.payment_state := 'unpaid';
  else
    new.basket := null;
    new.payment_state := null;
  end if;
  new.paid_at := null;
  new.payment_confirmed_at := null;
  new.shipped_at := null;
  new.delivered_at := null;
  new.ship_vehicle := null;
  new.driver_name := null;
  new.driver_phone := null;
  new.last_lat := null;
  new.last_lon := null;
  new.last_accuracy := null;
  new.last_at := null;
  new.accepted_at := null;
  new.escrow_status := null;
  new.escrow_locked_at := null;
  new.escrow_released_at := null;
  -- The seller's origin GPS is set only by kr_order_seller_gps after acceptance:
  -- the buyer can never write it at insert time.
  new.seller_live_lat := null;
  new.seller_live_lng := null;
  new.seller_gps_accuracy := null;
  new.seller_live_address := null;
  new.seller_gps_updated_at := null;
  -- The buyer's own destination GPS from the checkout is trusted (their order);
  -- anything sent stays, and reaching "locked" keeps its moment.
  if new.buyer_live_lat is not null or new.buyer_live_address is not null then
    new.buyer_gps_updated_at := now();
  end if;
  if not new.pay_first then
    new.escrow_status := 'locked';
    new.escrow_locked_at := now();
  end if;
  return new;
end $$;

-- Reaching "Accepted by Farmer · Packing" keeps its time (both the single
-- order path and the pay-first basket path go through this UPDATE).
create or replace function public.kr_order_lifecycle() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status = 'accepted' and old.status is distinct from 'accepted' then
    new.accepted_at := coalesce(new.accepted_at, now());
  end if;
  return new;
end $$;
revoke execute on function public.kr_order_lifecycle() from public, anon, authenticated;
drop trigger if exists market_orders_lifecycle on public.market_orders;
create trigger market_orders_lifecycle before update on public.market_orders
  for each row execute function public.kr_order_lifecycle();

-- ───────────── the seller's live GPS: origin and transit ─────────────
create or replace function public.kr_order_seller_gps(p_order uuid, p_lat double precision, p_lon double precision, p_accuracy real default null, p_address text default null)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare o public.market_orders;
begin
  if p_lat is null or p_lon is null or p_lat not between -90 and 90 or p_lon not between -180 and 180 then raise exception 'Bad location'; end if;
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if not public.kr_order_team(o.seller_id, o.org_id) then raise exception 'Only the seller or their business team can do this'; end if;
  if o.status in ('completed', 'cancelled', 'rejected') then raise exception 'This order is closed. Sharing GPS has stopped.'; end if;
  if o.seller_gps_updated_at is not null and o.seller_gps_updated_at > now() - interval '10 seconds' then return o.seller_gps_updated_at; end if;
  update public.market_orders
     set seller_live_lat = p_lat, seller_live_lng = p_lon, seller_gps_accuracy = p_accuracy,
         seller_live_address = nullif(left(btrim(coalesce(p_address, '')), 200), ''),
         seller_gps_updated_at = now()
   where (o.basket is not null and basket = o.basket) or (o.basket is null and id = o.id);
  return now();
end $$;
revoke all on function public.kr_order_seller_gps(uuid, double precision, double precision, real, text) from public, anon;
grant execute on function public.kr_order_seller_gps(uuid, double precision, double precision, real, text) to authenticated;

-- The buyer's live GPS: their destination and where they are now, streamed
-- while the order is open. Fills the delivery point once, so the seller sees
-- the exact place to drive to even on orders made before it.
create or replace function public.kr_order_buyer_gps(p_order uuid, p_lat double precision, p_lon double precision, p_accuracy real default null, p_address text default null)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare o public.market_orders;
begin
  if p_lat is null or p_lon is null or p_lat not between -90 and 90 or p_lon not between -180 and 180 then raise exception 'Bad location'; end if;
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.buyer_id is distinct from auth.uid() then raise exception 'Only the buyer can do this'; end if;
  if o.status in ('completed', 'cancelled', 'rejected') then raise exception 'This order is closed. Sharing GPS has stopped.'; end if;
  if o.buyer_gps_updated_at is not null and o.buyer_gps_updated_at > now() - interval '10 seconds' then return o.buyer_gps_updated_at; end if;
  update public.market_orders
     set buyer_live_lat = p_lat, buyer_live_lng = p_lon, buyer_gps_accuracy = p_accuracy,
         buyer_live_address = nullif(left(btrim(coalesce(p_address, '')), 200), ''),
         buyer_gps_updated_at = now(),
         delivery_lat = coalesce(delivery_lat, p_lat), delivery_lon = coalesce(delivery_lon, p_lon)
   where (o.basket is not null and basket = o.basket) or (o.basket is null and id = o.id);
  return now();
end $$;
revoke all on function public.kr_order_buyer_gps(uuid, double precision, double precision, real, text) from public, anon;
grant execute on function public.kr_order_buyer_gps(uuid, double precision, double precision, real, text) to authenticated;

-- "Arrived at Buyer Location" — the seller's step 3, after accepting and
-- dispatching: the goods are at the buyer's place, waiting for their check
-- and confirmation.
create or replace function public.kr_order_arrive(p_order uuid)
returns public.market_orders language plpgsql security definer set search_path = public as $$
declare o public.market_orders;
begin
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if not public.kr_order_team(o.seller_id, o.org_id) then raise exception 'Only the seller or their business team can do this'; end if;
  if o.status not in ('accepted', 'shipped') then raise exception 'This order is %. It cannot arrive now.', o.status; end if;
  update public.market_orders
     set status = 'delivered', delivered_at = coalesce(delivered_at, now()), handled_by = auth.uid()
   where id = p_order returning * into o;
  return o;
end $$;
revoke all on function public.kr_order_arrive(uuid) from public, anon;
grant execute on function public.kr_order_arrive(uuid) to authenticated;

-- "✅ Confirm Delivery Received" — the buyer's final step: the escrow
-- releases to the farmer and the order completes (the farmer's "Money
-- received" counts completed orders, so it rises with the release).
create or replace function public.kr_order_release(p_order uuid)
returns public.market_orders language plpgsql security definer set search_path = public as $$
declare o public.market_orders;
begin
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.buyer_id is distinct from auth.uid() then raise exception 'Only the buyer can confirm the delivery'; end if;
  if o.pay_first then raise exception 'This Kissan Tools order completes through the seller confirming the money.'; end if;
  if o.status not in ('shipped', 'delivered', 'paid') then raise exception 'The goods have not reached you yet'; end if;
  if o.escrow_status is not null and o.escrow_status <> 'locked' then raise exception 'The escrow is already %', o.escrow_status; end if;
  update public.market_orders
     set status = 'completed', delivered_at = coalesce(delivered_at, now()),
         escrow_status = 'released', escrow_released_at = now(),
         payment_confirmed_at = coalesce(payment_confirmed_at, now())
   where id = p_order returning * into o;
  return o;
end $$;
revoke all on function public.kr_order_release(uuid) from public, anon;
grant execute on function public.kr_order_release(uuid) to authenticated;

-- Admins (two-step + access code) read every order, not only disputed ones
-- (...which stays true from 20261117000000_kashroot_team.sql).
drop policy if exists "Admins see every order" on public.market_orders;
create policy "Admins see every order" on public.market_orders for select to authenticated
  using (public.kr_has_role('ADMIN'));

-- ───────────── Super Admin: 100% of orders, live pins, escrow ledger ─────────────
-- 100% of platform orders with the full spec, both live GPS streams, the
-- packing layers and the farmer's / business's payout details (kr_order_payee
-- picks the business's details when the order is in one that has them).
create or replace function public.kr_admin_orders()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.kr_has_role('ADMIN') then
    raise exception 'Only KashRoot admins can see the platform orders.' using errcode = '42501';
  end if;
  with x as (
    select jsonb_build_object(
      'id', o.id, 'created_at', o.created_at, 'status', o.status,
      'product', o.product, 'quantity', o.quantity, 'unit', o.unit,
      'unit_price', o.unit_price, 'amount', o.amount,
      'buyer_id', o.buyer_id, 'buyer_name', o.buyer_name, 'buyer_phone', o.buyer_phone,
      'buyer_note', o.buyer_note, 'seller_note', o.seller_note,
      'delivery_address', o.delivery_address, 'delivery_lat', o.delivery_lat, 'delivery_lon', o.delivery_lon,
      'buyer_live_lat', o.buyer_live_lat, 'buyer_live_lng', o.buyer_live_lng,
      'buyer_live_address', o.buyer_live_address, 'buyer_gps_updated_at', o.buyer_gps_updated_at, 'buyer_gps_accuracy', o.buyer_gps_accuracy,
      'seller_id', o.seller_id, 'seller_name', o.seller_name, 'seller_phone', o.seller_phone, 'seller_district', o.seller_district,
      'seller_live_lat', o.seller_live_lat, 'seller_live_lng', o.seller_live_lng,
      'seller_live_address', o.seller_live_address, 'seller_gps_updated_at', o.seller_gps_updated_at, 'seller_gps_accuracy', o.seller_gps_accuracy,
      'last_lat', o.last_lat, 'last_lon', o.last_lon, 'last_accuracy', o.last_accuracy, 'last_at', o.last_at,
      'ship_vehicle', o.ship_vehicle, 'driver_name', o.driver_name, 'driver_phone', o.driver_phone, 'shipped_at', o.shipped_at,
      'pay_first', o.pay_first, 'payment_state', o.payment_state, 'payment_ref', o.payment_ref,
      'escrow_status', o.escrow_status, 'escrow_locked_at', o.escrow_locked_at, 'escrow_released_at', o.escrow_released_at,
      'payment_shared', (o.pay_first is true),
      'grade', l.grade, 'category', l.category,
      'box_capacity_kg', l.box_capacity_kg, 'packing_layers', l.packing_layers, 'apples_per_box', l.apples_per_box,
      'payee_name', p.account_name, 'payee_upi_id', p.upi_id, 'payee_account_number', p.account_number,
      'payee_ifsc', p.ifsc, 'payee_bank_name', p.bank_name
    ) as j, o.created_at as j_created
      from public.market_orders o
      left join public.market_listings l on l.id = o.listing_id
      left join lateral public.kr_order_payee(o.org_id, o.seller_id) p on true
      limit 2000
  )
  select coalesce(jsonb_agg(x.j order by x.j_created desc), '[]'::jsonb) into v from x;
  return v;
end $$;
revoke all on function public.kr_admin_orders() from public, anon;
grant execute on function public.kr_admin_orders() to authenticated;

-- The Super Admin's escrow controls: release (the goods arrived and are
-- accepted) or refund (return the buyer's money — closes the order and puts
-- accepted stock back). Both audited in audit_log with the reason.
create or replace function public.kr_admin_escrow(p_order uuid, p_action text, p_reason text default null)
returns public.market_orders language plpgsql security definer set search_path = public as $$
declare o public.market_orders; before jsonb; s text;
begin
  if not public.kr_is_super_admin() then
    raise exception 'Only the Super Admin can control the escrow.' using errcode = '42501';
  end if;
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if o.pay_first then raise exception 'Kissan Tools pay-first orders hold no escrow (the buyer pays the seller directly).'; end if;
  s := coalesce(btrim(coalesce(p_reason, '')), '');
  if char_length(s) < 5 then raise exception 'Write why (at least 5 letters): it is written in the audit log.'; end if;
  if o.escrow_status is not null and o.escrow_status <> 'locked' then raise exception 'The escrow is already %', o.escrow_status; end if;
  before := jsonb_build_object('status', o.status, 'escrow_status', o.escrow_status);
  if p_action = 'release' then
    if o.status not in ('accepted', 'shipped', 'delivered', 'paid', 'disputed') then
      raise exception 'The farmer has not accepted this order yet — there is nothing to release.';
    end if;
    update public.market_orders
       set status = 'completed', delivered_at = coalesce(delivered_at, now()),
           escrow_status = 'released', escrow_released_at = now(),
           payment_confirmed_at = coalesce(payment_confirmed_at, now())
     where id = p_order returning * into o;
  elsif p_action = 'refund' then
    if o.status not in ('placed', 'accepted', 'shipped', 'delivered', 'paid', 'disputed') then
      raise exception 'This order is already %.', 'closed';
    end if;
    if o.status = 'accepted' and o.listing_id is not null then
      update public.market_listings set quantity = quantity + o.quantity where id = o.listing_id;
    end if;
    update public.market_orders
       set status = 'cancelled', escrow_status = 'refunded', escrow_released_at = now(),
           seller_note = coalesce(seller_note, 'Escrow refunded — ' || s)
     where id = p_order returning * into o;
  else
    raise exception 'Unknown escrow action';
  end if;
  perform public.kr_audit('escrow_' || p_action, 'market_orders:' || left(o.id::text, 8), before,
                          jsonb_build_object('status', o.status, 'escrow_status', o.escrow_status), s);
  return o;
end $$;
revoke all on function public.kr_admin_escrow(uuid, text, text) from public, anon;
grant execute on function public.kr_admin_escrow(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';

-- ════════ 20261112000001_kashroot_ecosystem_phases.sql ════════
-- KashRoot: Phase 1.1 — ecosystem restoration schema (Phases 1, 5, 6, 7).
--
--   * rental_listings + cold_chambers grow the owner's full architectural
--     configuration: main door wall/direction/dimensions, main passage
--     width, and the leisure / operational work zones (cleaning, grading,
--     packing, machinery, loading bay) as one JSONB config block.
--   * shipment_tracking_trips + shipment_telemetry_events: consent-based
--     live GPS shipment tracking (driver phone pings, Haversine distance
--     covered / remaining, speed, ETA, signal-stale detection).
--   * product_photo_verifications: GPS-verified farmer product photography
--     audit log (device fix captured live at the orchard, never uploaded).
--   * universal_price_listings: universal agricultural price comparison
--     across all 13 categories (produce + inputs + machinery).
--
-- All four new tables: row level security on, an open read/write policy
-- (the app's server routes mediate access and rate-limit callers), no
-- grants to anon / authenticated beyond the policy — same model as the
-- other KashRoot server-mediated tables.
-- Run after 20261122000000_order_live_gps_escrow.sql. Safe to run again.

-- 1. Extend rental_listings & cold_chambers with full owner architectural & leisure zone config.
ALTER TABLE IF EXISTS public.rental_listings
  ADD COLUMN IF NOT EXISTS main_door_wall TEXT DEFAULT 'FRONT' CHECK (main_door_wall IN ('FRONT', 'BACK', 'LEFT', 'RIGHT')),
  ADD COLUMN IF NOT EXISTS main_door_direction TEXT DEFAULT 'OUTSIDE_SLIDING' CHECK (main_door_direction IN ('OUTSIDE_SLIDING', 'INSIDE_SLIDING', 'ROLL_UP')),
  ADD COLUMN IF NOT EXISTS main_door_width_ft NUMERIC(6,2) DEFAULT 10.0,
  ADD COLUMN IF NOT EXISTS main_door_height_ft NUMERIC(6,2) DEFAULT 12.0,
  ADD COLUMN IF NOT EXISTS main_passage_width_ft NUMERIC(6,2) DEFAULT 12.0,
  ADD COLUMN IF NOT EXISTS leisure_zones_config JSONB DEFAULT '{
    "cleaning": {"lengthFt": 24, "widthFt": 15, "side": "FRONT_LEFT"},
    "grading": {"lengthFt": 30, "widthFt": 18, "side": "FRONT_RIGHT"},
    "packing": {"lengthFt": 24, "widthFt": 15, "side": "MID_LEFT"},
    "machinery": {"lengthFt": 20, "widthFt": 15, "side": "BACK_LEFT"},
    "loadingBay": {"lengthFt": 25, "widthFt": 12, "side": "ENTRANCE"}
  }'::jsonb;

ALTER TABLE IF EXISTS public.cold_chambers
  ADD COLUMN IF NOT EXISTS offset_from_front_ft NUMERIC(8,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS offset_from_side_ft NUMERIC(8,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS door_wall_side TEXT DEFAULT 'PASSAGE_INSIDE' CHECK (door_wall_side IN ('PASSAGE_INSIDE', 'EXTERIOR_OUTSIDE', 'LEFT_WALL', 'RIGHT_WALL')),
  ADD COLUMN IF NOT EXISTS door_position_align TEXT DEFAULT 'CENTER' CHECK (door_position_align IN ('LEFT', 'CENTER', 'RIGHT')),
  ADD COLUMN IF NOT EXISTS door_width_ft NUMERIC(6,2) DEFAULT 8.0,
  ADD COLUMN IF NOT EXISTS door_height_ft NUMERIC(6,2) DEFAULT 10.0,
  ADD COLUMN IF NOT EXISTS aisle_width_ft NUMERIC(6,2) DEFAULT 5.0;

-- 2. Phase 5: Advanced Live GPS Shipment Tracking & Telemetry Events.
CREATE TABLE IF NOT EXISTS public.shipment_tracking_trips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID,
  shipment_code TEXT NOT NULL UNIQUE,
  seller_id UUID,
  buyer_id UUID,
  driver_name TEXT NOT NULL,
  driver_phone TEXT NOT NULL,
  vehicle_registration_no TEXT NOT NULL,
  vehicle_type TEXT DEFAULT 'REFRIGERATED_TRUCK',
  rto_verified_status TEXT DEFAULT 'UNVERIFIED' CHECK (rto_verified_status IN ('UNVERIFIED', 'VERIFIED_RTO_RECORD', 'PENDING')),
  tracking_source TEXT DEFAULT 'DRIVER_APP_GPS' CHECK (tracking_source IN ('DRIVER_APP_GPS', 'EXTERNAL_GPS_DEVICE', 'TELEMATICS_PROVIDER')),
  consent_granted BOOLEAN NOT NULL DEFAULT false,
  consent_granted_at TIMESTAMPTZ,
  origin_name TEXT NOT NULL,
  origin_lat DOUBLE PRECISION NOT NULL,
  origin_lng DOUBLE PRECISION NOT NULL,
  destination_name TEXT NOT NULL,
  destination_lat DOUBLE PRECISION NOT NULL,
  destination_lng DOUBLE PRECISION NOT NULL,
  current_lat DOUBLE PRECISION,
  current_lng DOUBLE PRECISION,
  current_speed_kmh NUMERIC(6,2),
  current_accuracy_m NUMERIC(8,2),
  last_ping_at TIMESTAMPTZ,
  total_distance_km NUMERIC(8,2),
  covered_distance_km NUMERIC(8,2) DEFAULT 0,
  remaining_distance_km NUMERIC(8,2),
  eta_minutes INTEGER,
  trip_status TEXT NOT NULL DEFAULT 'ASSIGNED' CHECK (trip_status IN ('ASSIGNED', 'IN_TRANSIT_LIVE', 'SIGNAL_STALE', 'ARRIVED_GEOFENCE', 'DELIVERED', 'CANCELLED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.shipment_telemetry_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id UUID NOT NULL REFERENCES public.shipment_tracking_trips(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('CONSENT_GRANTED', 'GPS_PING', 'SIGNAL_LOST', 'ROUTE_DEVIATION', 'GEOFENCE_ARRIVAL', 'DELIVERY_CONFIRMED')),
  lat DOUBLE PRECISION,
  lng DOUBLE PRECISION,
  speed_kmh NUMERIC(6,2),
  accuracy_m NUMERIC(8,2),
  notes TEXT,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 3. Phase 6: GPS-Verified Farmer Product Photography Audit Log.
CREATE TABLE IF NOT EXISTS public.product_photo_verifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  listing_id UUID,
  farmer_id UUID NOT NULL,
  photo_hash_sha256 TEXT,
  device_lat DOUBLE PRECISION NOT NULL,
  device_lng DOUBLE PRECISION NOT NULL,
  accuracy_m NUMERIC(8,2) NOT NULL,
  public_locality_label TEXT NOT NULL,
  captured_at TIMESTAMPTZ NOT NULL,
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  verification_status TEXT NOT NULL DEFAULT 'DEVICE_GPS_RECORDED' CHECK (verification_status IN ('DEVICE_GPS_RECORDED', 'DUPLICATE_SUSPECTED', 'PRIVACY_MASKED'))
);

-- 4. Phase 7: Universal Agricultural Price Comparison Listings.
CREATE TABLE IF NOT EXISTS public.universal_price_listings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  seller_id UUID,
  seller_name TEXT NOT NULL,
  seller_role TEXT NOT NULL DEFAULT 'farmer' CHECK (seller_role IN ('farmer', 'agro_dealer', 'mandi_trader', 'govt_agmarknet')),
  category TEXT NOT NULL CHECK (category IN ('APPLES', 'WALNUTS', 'ALMONDS', 'SAFFRON', 'FRUITS', 'VEGETABLES', 'DRY_FRUITS', 'SEEDS', 'FERTILIZERS', 'PESTICIDES', 'MACHINERY', 'IRRIGATION', 'EQUIPMENT')),
  product_name TEXT NOT NULL,
  variety TEXT,
  grade TEXT DEFAULT 'Grade A',
  district TEXT NOT NULL,
  market_or_village TEXT NOT NULL,
  price_inr NUMERIC(12,2) NOT NULL CHECK (price_inr > 0),
  unit_label TEXT NOT NULL DEFAULT '18 kg Box',
  available_quantity NUMERIC(12,2) NOT NULL DEFAULT 1,
  delivery_cost_inr NUMERIC(10,2) DEFAULT 0,
  source_label TEXT NOT NULL DEFAULT 'Verified Seller Submission',
  is_active BOOLEAN NOT NULL DEFAULT true,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.shipment_tracking_trips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipment_telemetry_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_photo_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.universal_price_listings ENABLE ROW LEVEL SECURITY;

-- The API roles keep standard table privileges: row level security and the
-- open policies below are what decide which rows they can touch. (Revoking
-- the privileges outright would break the anon-key server routes.)
REVOKE ALL ON public.shipment_tracking_trips FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shipment_tracking_trips TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shipment_telemetry_events TO anon, authenticated, service_role;
REVOKE ALL ON public.product_photo_verifications FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_photo_verifications TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.universal_price_listings TO anon, authenticated, service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'shipment_tracking_trips' AND policyname = 'Read write shipment trips') THEN
    CREATE POLICY "Read write shipment trips" ON public.shipment_tracking_trips FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'shipment_telemetry_events' AND policyname = 'Read write shipment events') THEN
    CREATE POLICY "Read write shipment events" ON public.shipment_telemetry_events FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'product_photo_verifications' AND policyname = 'Read write photo verifications') THEN
    CREATE POLICY "Read write photo verifications" ON public.product_photo_verifications FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'universal_price_listings' AND policyname = 'Read write universal prices') THEN
    CREATE POLICY "Read write universal prices" ON public.universal_price_listings FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS shipment_trips_updated_at ON public.shipment_tracking_trips (updated_at);
CREATE INDEX IF NOT EXISTS shipment_events_trip_id ON public.shipment_telemetry_events (trip_id, recorded_at);
CREATE INDEX IF NOT EXISTS universal_price_active ON public.universal_price_listings (is_active, category, price_inr);

notify pgrst, 'reload schema';

-- ════════ 20261112000002_kashroot_master_upgrade.sql ════════
-- KashRoot: master upgrade (Phases 5, 6, 7). Directive schema outcomes
-- layered onto the existing tables as idempotent ALTERs — the four tables
-- already exist (from 20261112000001 above) with a slightly different column
-- set, so nothing is dropped or narrowed and this is safe to run again.
--
--   Phase 5  shipment_tracking_trips: driver identity + consent, RTO
--            metadata, route deviation alert, geofence status, route
--            history, distance travelled, ARRIVED status; telemetry events
--            gain SIGNAL_STALE; new authorized_fleet (RTO registry).
--   Phase 6  product_photo_verifications: SHA-256 image hash, 5-state
--            verification lifecycle, private raw location + public masked
--            twin, GPS accuracy, original photo URL.
--   Phase 7  universal_price_listings: seller type, location label,
--            transport cost per unit, source name, price history,
--            last-updated stamp, OTHER_INPUTS category beside EQUIPMENT.

ALTER TABLE IF EXISTS public.shipment_tracking_trips
  ADD COLUMN IF NOT EXISTS driver_id UUID,
  ADD COLUMN IF NOT EXISTS driver_consent_granted BOOLEAN,
  ADD COLUMN IF NOT EXISTS driver_consent_timestamp TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS rto_metadata JSONB,
  ADD COLUMN IF NOT EXISTS route_deviation_alert BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS geofence_status TEXT,
  ADD COLUMN IF NOT EXISTS route_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS distance_travelled_km NUMERIC(8,2) DEFAULT 0;

DO $$
DECLARE con text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.shipment_tracking_trips'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%trip_status%'
       AND pg_get_constraintdef(c.oid) LIKE '%ARRIVED%'
  ) THEN
    SELECT c.conname INTO con
      FROM pg_constraint c
     WHERE c.conrelid = 'public.shipment_tracking_trips'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%trip_status%';
    IF con IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.shipment_tracking_trips DROP CONSTRAINT %I', con);
    END IF;
    ALTER TABLE public.shipment_tracking_trips
      ADD CONSTRAINT shipment_tracking_trips_trip_status_check
      CHECK (trip_status IN ('ASSIGNED', 'IN_TRANSIT_LIVE', 'SIGNAL_STALE', 'ARRIVED_GEOFENCE', 'ARRIVED', 'DELIVERED', 'CANCELLED'));
  END IF;
END $$;

DO $$
DECLARE con text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.shipment_telemetry_events'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%event_type%'
       AND pg_get_constraintdef(c.oid) LIKE '%SIGNAL_STALE%'
  ) THEN
    SELECT c.conname INTO con
      FROM pg_constraint c
     WHERE c.conrelid = 'public.shipment_telemetry_events'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%event_type%';
    IF con IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.shipment_telemetry_events DROP CONSTRAINT %I', con);
    END IF;
    ALTER TABLE public.shipment_telemetry_events
      ADD CONSTRAINT shipment_telemetry_events_event_type_check
      CHECK (event_type IN ('CONSENT_GRANTED', 'GPS_PING', 'SIGNAL_LOST', 'SIGNAL_STALE', 'ROUTE_DEVIATION', 'GEOFENCE_ARRIVAL', 'DELIVERY_CONFIRMED'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.authorized_fleet (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_registration_no TEXT NOT NULL UNIQUE,
  vehicle_type TEXT,
  owner_name TEXT,
  rto_office TEXT,
  rto_code TEXT,
  fitness_valid_upto DATE,
  permit_type TEXT,
  permit_valid_upto DATE,
  insurance_valid_upto DATE,
  fuel_type TEXT,
  source TEXT NOT NULL DEFAULT 'MANUAL' CHECK (source IN ('MANUAL', 'RTO_CSV_IMPORT', 'VAHAN_LOOKUP')),
  imported_by UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE IF EXISTS public.product_photo_verifications
  ADD COLUMN IF NOT EXISTS image_sha256 TEXT,
  ADD COLUMN IF NOT EXISTS verification_state TEXT,
  ADD COLUMN IF NOT EXISTS private_raw_lat DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS private_raw_lng DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS public_masked_lat DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS public_masked_lng DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS gps_accuracy_m NUMERIC(8,2),
  ADD COLUMN IF NOT EXISTS original_photo_url TEXT;

UPDATE public.product_photo_verifications
   SET verification_state = verification_status
 WHERE verification_state IS NULL;

ALTER TABLE IF EXISTS public.universal_price_listings
  ADD COLUMN IF NOT EXISTS seller_type TEXT,
  ADD COLUMN IF NOT EXISTS location_label TEXT,
  ADD COLUMN IF NOT EXISTS transport_cost_per_unit_inr NUMERIC(10,2) DEFAULT 0,
  ADD COLUMN IF NOT EXISTS source_name TEXT,
  ADD COLUMN IF NOT EXISTS price_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS last_updated_at TIMESTAMPTZ DEFAULT now();

UPDATE public.universal_price_listings
   SET seller_type = seller_role,
       location_label = market_or_village,
       source_name = source_label,
       last_updated_at = updated_at
 WHERE seller_type IS NULL;

DO $$
DECLARE con text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.universal_price_listings'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%category%'
       AND pg_get_constraintdef(c.oid) LIKE '%OTHER_INPUTS%'
  ) THEN
    SELECT c.conname INTO con
      FROM pg_constraint c
     WHERE c.conrelid = 'public.universal_price_listings'::regclass
       AND c.contype = 'c'
       AND pg_get_constraintdef(c.oid) LIKE '%category%';
    IF con IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.universal_price_listings DROP CONSTRAINT %I', con);
    END IF;
    ALTER TABLE public.universal_price_listings
      ADD CONSTRAINT universal_price_listings_category_check
      CHECK (category IN ('APPLES', 'WALNUTS', 'ALMONDS', 'SAFFRON', 'FRUITS', 'VEGETABLES', 'DRY_FRUITS', 'SEEDS', 'FERTILIZERS', 'PESTICIDES', 'MACHINERY', 'IRRIGATION', 'EQUIPMENT', 'OTHER_INPUTS'));
  END IF;
END $$;

ALTER TABLE public.shipment_tracking_trips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shipment_telemetry_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.product_photo_verifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.universal_price_listings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.authorized_fleet ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.shipment_tracking_trips FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shipment_tracking_trips TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.shipment_telemetry_events TO anon, authenticated, service_role;
REVOKE ALL ON public.product_photo_verifications FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.product_photo_verifications TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.universal_price_listings TO anon, authenticated, service_role;
REVOKE ALL ON public.authorized_fleet FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.authorized_fleet TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'shipment_tracking_trips' AND policyname = 'Read write shipment trips') THEN
    CREATE POLICY "Read write shipment trips" ON public.shipment_tracking_trips FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'shipment_telemetry_events' AND policyname = 'Read write shipment events') THEN
    CREATE POLICY "Read write shipment events" ON public.shipment_telemetry_events FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'product_photo_verifications' AND policyname = 'Read write photo verifications') THEN
    CREATE POLICY "Read write photo verifications" ON public.product_photo_verifications FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'universal_price_listings' AND policyname = 'Read write universal prices') THEN
    CREATE POLICY "Read write universal prices" ON public.universal_price_listings FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'authorized_fleet' AND policyname = 'Read write authorized fleet') THEN
    CREATE POLICY "Read write authorized fleet" ON public.authorized_fleet FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS shipment_trips_updated_at ON public.shipment_tracking_trips (updated_at);
CREATE INDEX IF NOT EXISTS shipment_trips_driver_id ON public.shipment_tracking_trips (driver_id) WHERE driver_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS shipment_events_trip_id ON public.shipment_telemetry_events (trip_id, recorded_at);
CREATE INDEX IF NOT EXISTS universal_price_active ON public.universal_price_listings (is_active, category, price_inr);
CREATE INDEX IF NOT EXISTS universal_price_updated ON public.universal_price_listings (last_updated_at) WHERE last_updated_at IS NOT NULL;

notify pgrst, 'reload schema';

-- ════════ 20261123000000_hub_pickup_workflow.sql ════════
-- Hub pickup workflow: a KashRoot pickup vehicle collects the grower's packed
-- boxes from the orchard gate and takes them to the nearest verified hub; the
-- grower never drives the highway truck. The order carries the pickup stage,
-- the assigned hub and vehicle, and display-only settlement fields (the 1%
-- buyer fee and the hub-to-buyer freight); the escrow amount itself is
-- unchanged (produce only). The 6-digit orchard-gate handover code lives in
-- its own server-only table so the buyer, who reads their own order row,
-- never sees the grower's code. The driver side (claiming a pickup, verifying
-- the code at the gate, hub arrival, transit) is server-mediated through the
-- tracking API with the service role; no new function here answers a
-- stranger. Safe to run again.

alter table if exists public.market_orders
  add column if not exists buyer_fee_inr numeric(12,2),
  add column if not exists freight_inr numeric(12,2),
  add column if not exists farmer_fee_inr numeric(12,2) not null default 0,
  add column if not exists assigned_hub_id text,
  add column if not exists assigned_hub_name text,
  add column if not exists pickup_stage text check (pickup_stage in
    ('AWAITING_HUB_VEHICLE', 'PICKUP_VEHICLE_ASSIGNED', 'PICKED_UP_FROM_ORCHARD_GATE',
     'CONSOLIDATED_AT_KASHROOT_HUB', 'IN_TRANSIT_TO_BUYER', 'DELIVERED')),
  add column if not exists boxes_packed_at timestamptz,
  add column if not exists pickup_vehicle_number text,
  add column if not exists pickup_driver_name text,
  add column if not exists pickup_driver_phone text;

-- The orchard-gate handover code, apart from the order row: server routes
-- (service role) read it to verify the pickup driver; the grower reads it
-- back only through kr_order_mark_packed below. Nobody else can see it.
create table if not exists public.order_handover_codes (
  order_id uuid primary key references public.market_orders(id) on delete cascade,
  code text not null,
  created_at timestamptz not null default now()
);
alter table public.order_handover_codes enable row level security;
revoke all on public.order_handover_codes from anon, authenticated;
grant select, insert, update, delete on public.order_handover_codes to service_role;

-- The grower marks the boxes packed and ready at the orchard gate: records
-- the time, puts the order in the pickup queue, and mints (once) a random
-- 6-digit handover code — from gen_random_uuid(), a cryptographic source —
-- to read out to the KashRoot pickup driver. Only the order's own seller or
-- their business team may call it; calling again returns the same code.
create or replace function public.kr_order_mark_packed(p_order uuid)
returns text language plpgsql security definer set search_path = public as $$
declare o public.market_orders; c text;
begin
  select * into o from public.market_orders where id = p_order for update;
  if not found then raise exception 'Order not found'; end if;
  if not public.kr_order_team(o.seller_id, o.org_id) then raise exception 'Only the seller or their business team can do this'; end if;
  if o.status not in ('accepted', 'shipped') then raise exception 'Accept the order first — then mark the boxes packed'; end if;
  insert into public.order_handover_codes (order_id, code)
    values (p_order, lpad((((('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))::bit(32)::bigint & 2147483647) % 900000) + 100000)::text, 6, '0'))
    on conflict (order_id) do nothing;
  select code into c from public.order_handover_codes where order_id = p_order;
  update public.market_orders
     set boxes_packed_at = coalesce(boxes_packed_at, now()),
         pickup_stage = coalesce(pickup_stage, 'AWAITING_HUB_VEHICLE')
   where id = p_order;
  return c;
end $$;
revoke all on function public.kr_order_mark_packed(uuid) from public, anon;
grant execute on function public.kr_order_mark_packed(uuid) to authenticated;

notify pgrst, 'reload schema';

-- ════════ Make kashroot08@gmail.com the owner admin, and check everything ════════
-- The site reads the new tables and columns at once.
notify pgrst, 'reload schema';
-- The rows below: first "admin", which says "Done" — or, if that account does
-- not exist yet, create it on the website first (any portal) and run this file
-- again. Then one row per setup file; each should say "yes". A "NO" means
-- Supabase stopped before that part: the error it showed (in red, with a line
-- number) says why. Admin portal → Setup check shows the same rows.
select -1 as step, 'Super Admin' as part, 'kashroot08@gmail.com' as file, public.kr_set_super_admin('kashroot08@gmail.com') as done
union all
select 0 as step, 'admin' as part, 'kashroot08@gmail.com' as file, public.kr_make_admin('kashroot08@gmail.com') as done
union all
select step, part, file, done from public.kr_setup_rows()
order by step;

-- ════════ 20261124000000_admin_pickup_view.sql ════════
-- Hub desk: the Super Admin's order list now also carries each order's pickup
-- stage, hub, pickup vehicle and driver and the time the boxes were packed, so
-- KashRoot can see every pooled pickup from the orchard gate to the buyer in
-- one place. The same function as before with those fields added; needs
-- 20261123000000_hub_pickup_workflow.sql first. Safe to run again.

create or replace function public.kr_admin_orders()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  if not public.kr_has_role('ADMIN') then
    raise exception 'Only KashRoot admins can see the platform orders.' using errcode = '42501';
  end if;
  with x as (
    select jsonb_build_object(
      'id', o.id, 'created_at', o.created_at, 'status', o.status,
      'product', o.product, 'quantity', o.quantity, 'unit', o.unit,
      'unit_price', o.unit_price, 'amount', o.amount,
      'buyer_id', o.buyer_id, 'buyer_name', o.buyer_name, 'buyer_phone', o.buyer_phone,
      'buyer_note', o.buyer_note, 'seller_note', o.seller_note,
      'delivery_address', o.delivery_address, 'delivery_lat', o.delivery_lat, 'delivery_lon', o.delivery_lon,
      'buyer_live_lat', o.buyer_live_lat, 'buyer_live_lng', o.buyer_live_lng,
      'buyer_live_address', o.buyer_live_address, 'buyer_gps_updated_at', o.buyer_gps_updated_at, 'buyer_gps_accuracy', o.buyer_gps_accuracy,
      'seller_id', o.seller_id, 'seller_name', o.seller_name, 'seller_phone', o.seller_phone, 'seller_district', o.seller_district,
      'seller_live_lat', o.seller_live_lat, 'seller_live_lng', o.seller_live_lng,
      'seller_live_address', o.seller_live_address, 'seller_gps_updated_at', o.seller_gps_updated_at, 'seller_gps_accuracy', o.seller_gps_accuracy,
      'last_lat', o.last_lat, 'last_lon', o.last_lon, 'last_accuracy', o.last_accuracy, 'last_at', o.last_at,
      'ship_vehicle', o.ship_vehicle, 'driver_name', o.driver_name, 'driver_phone', o.driver_phone, 'shipped_at', o.shipped_at,
      'pay_first', o.pay_first, 'payment_state', o.payment_state, 'payment_ref', o.payment_ref,
      'escrow_status', o.escrow_status, 'escrow_locked_at', o.escrow_locked_at, 'escrow_released_at', o.escrow_released_at,
      'payment_shared', (o.pay_first is true),
      'grade', l.grade, 'category', l.category,
      'box_capacity_kg', l.box_capacity_kg, 'packing_layers', l.packing_layers, 'apples_per_box', l.apples_per_box,
      'payee_name', p.account_name, 'payee_upi_id', p.upi_id, 'payee_account_number', p.account_number,
      'payee_ifsc', p.ifsc, 'payee_bank_name', p.bank_name,
      'pickup_stage', o.pickup_stage, 'assigned_hub_name', o.assigned_hub_name, 'boxes_packed_at', o.boxes_packed_at,
      'pickup_vehicle_number', o.pickup_vehicle_number, 'pickup_driver_name', o.pickup_driver_name, 'pickup_driver_phone', o.pickup_driver_phone
    ) as j, o.created_at as j_created
      from public.market_orders o
      left join public.market_listings l on l.id = o.listing_id
      left join lateral public.kr_order_payee(o.org_id, o.seller_id) p on true
      limit 2000
  )
  select coalesce(jsonb_agg(x.j order by x.j_created desc), '[]'::jsonb) into v from x;
  return v;
end $$;
revoke all on function public.kr_admin_orders() from public, anon;
grant execute on function public.kr_admin_orders() to authenticated;

notify pgrst, 'reload schema';


-- ════════ 20261125000000_official_feeds.sql ════════
-- KashRoot TrueScan: keep an official list up to date by itself.
--
-- An admin imports an official list by hand (20261029000000_official_registry.sql).
-- A "feed" is the same list plus the link of the official file it comes from, so
-- the server can read that link every day, and only when the file has changed
-- bring the list up to date:
--   * new products are added, products already there are kept (marked seen);
--   * products that are no longer in the file are removed — unless the new file
--     holds far fewer products than before (a cut-off or changed file), in which
--     case nothing is removed and the failure is shown to the admin;
--   * a file that cannot be read changes nothing.
-- The list's rows stay in official_products with their own name, link and
-- import date; TrueScan reads them exactly as before. Nothing is typed in.
--
-- Only the server (the daily job and the admin's "Check now") writes here, with
-- the service key; the browser never touches this table.
-- Run after 20261124000000_admin_pickup_view.sql. Safe to run again.

create table if not exists public.official_feeds (
  id               uuid primary key default gen_random_uuid(),
  kind             text not null check (kind in ('pesticide', 'fertiliser', 'seed', 'other')),
  source           text not null check (char_length(trim(source)) between 2 and 200),
  source_url       text not null check (source_url ~ '^https?://' and char_length(source_url) <= 500),
  -- The official file the server reads (CSV). May hold {DATA_GOV_IN_API_KEY}, which the
  -- server replaces with its own key; the key itself is never stored here.
  file_url         text not null check (file_url ~ '^https://' and char_length(file_url) <= 1000),
  active           boolean not null default true,
  replace_missing  boolean not null default true,
  run_started      timestamptz,
  prev_rows        integer,
  last_checked_at  timestamptz,
  last_changed_at  timestamptz,
  last_hash        text check (last_hash is null or char_length(last_hash) = 64),
  last_status      text not null default 'never' check (last_status in ('never', 'ok', 'unchanged', 'failed')),
  last_error       text check (last_error is null or char_length(last_error) <= 500),
  last_rows        integer,
  created_at       timestamptz not null default now(),
  created_by       uuid references auth.users (id) on delete set null,
  unique (kind, source)
);

-- Server only: no policy, no grant — the service key bypasses this; nobody else can read or write.
alter table public.official_feeds enable row level security;
revoke all on public.official_feeds from anon, authenticated;

-- ── Server: start a run. Returns the database's own clock, which marks which rows this run saw. ──
create or replace function public.kr_registry_feed_begin(p_feed uuid)
returns timestamptz
language plpgsql security definer set search_path = public as $$
declare f public.official_feeds; started timestamptz := clock_timestamp();
begin
  select * into f from public.official_feeds where id = p_feed for update;
  if not found then raise exception 'No such feed'; end if;
  update public.official_feeds
     set run_started = started,
         prev_rows = (select count(*) from public.official_products where kind = f.kind and source = f.source)
   where id = p_feed;
  return started;
end $$;
revoke all on function public.kr_registry_feed_begin(uuid) from public, anon, authenticated;
grant execute on function public.kr_registry_feed_begin(uuid) to service_role;

-- ── Server: add a batch of the file's rows to the feed's list (at most 2,000 at a time). ──
-- p_rows: [{name, registration_no, registrant, details}], as for kr_registry_import. Returns how many were new.
create or replace function public.kr_registry_feed_import(p_feed uuid, p_rows jsonb)
returns integer
language plpgsql security definer set search_path = public as $$
declare f public.official_feeds; added integer;
begin
  select * into f from public.official_feeds where id = p_feed;
  if not found then raise exception 'No such feed'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then return 0; end if;
  if jsonb_array_length(p_rows) > 2000 then raise exception 'Import at most 2,000 rows at a time'; end if;
  with rows as (
    select left(regexp_replace(trim(r ->> 'name'), '\s+', ' ', 'g'), 300) as name,
           nullif(left(regexp_replace(trim(coalesce(r ->> 'registration_no', '')), '\s+', ' ', 'g'), 200), '') as registration_no,
           nullif(left(regexp_replace(trim(coalesce(r ->> 'registrant', '')), '\s+', ' ', 'g'), 200), '') as registrant,
           case when jsonb_typeof(r -> 'details') = 'object' and pg_column_size(r -> 'details') <= 4000 then r -> 'details' else '{}'::jsonb end as details
      from jsonb_array_elements(p_rows) r
     where jsonb_typeof(r) = 'object' and char_length(trim(coalesce(r ->> 'name', ''))) between 2 and 300
  ), ins as (
    insert into public.official_products (kind, name, registration_no, registrant, details, source, source_url, imported_at, imported_by)
    select distinct on (coalesce(public.kr_reg_core(registration_no), ''), lower(name), lower(coalesce(registrant, '')))
           f.kind, name, registration_no, registrant, details, trim(f.source), f.source_url, clock_timestamp(), null
      from rows
    on conflict (kind, source, (coalesce(reg_core, '')), (lower(name)), (lower(coalesce(registrant, ''))))
      do update set imported_at = excluded.imported_at, details = excluded.details, source_url = excluded.source_url
    returning (xmax = 0) as is_new
  )
  select count(*) filter (where is_new) into added from ins;
  return added;
end $$;
revoke all on function public.kr_registry_feed_import(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.kr_registry_feed_import(uuid, jsonb) to service_role;

-- ── Server: end a run. ──
-- p_status 'ok' (the file was read and imported) or 'failed' (p_error says why; nothing is removed).
-- On 'ok' with replace_missing, products this run did not see are removed — unless fewer than
-- half of the products that were there were seen again, which is treated as a failed run.
-- Returns {status, removed, seen}.
create or replace function public.kr_registry_feed_finish(p_feed uuid, p_status text, p_hash text, p_rows integer, p_error text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare f public.official_feeds; seen integer := 0; removed integer := 0; status text := p_status; err text := left(p_error, 500);
begin
  select * into f from public.official_feeds where id = p_feed for update;
  if not found then raise exception 'No such feed'; end if;
  if p_status not in ('ok', 'failed') then raise exception 'Unknown status'; end if;
  if p_status = 'ok' then
    select count(*) into seen from public.official_products
     where kind = f.kind and source = f.source and imported_at >= coalesce(f.run_started, '-infinity');
    if f.replace_missing then
      if coalesce(f.prev_rows, 0) > 0 and seen * 2 < f.prev_rows then
        status := 'failed';
        err := left('The new file has far fewer products (' || seen || ') than the list had (' || f.prev_rows || '); nothing was removed.', 500);
      else
        delete from public.official_products
         where kind = f.kind and source = f.source and imported_at < coalesce(f.run_started, '-infinity');
        get diagnostics removed = row_count;
      end if;
    end if;
  end if;
  update public.official_feeds
     set last_checked_at = now(),
         last_status = status,
         last_error = case when status = 'failed' then err else null end,
         last_rows = case when status = 'ok' then p_rows else last_rows end,
         last_hash = case when status = 'ok' then p_hash else last_hash end,
         last_changed_at = case when status = 'ok' then now() else last_changed_at end,
         run_started = null
   where id = p_feed;
  return jsonb_build_object('status', status, 'removed', removed, 'seen', seen, 'error', case when status = 'failed' then err else null end);
end $$;
revoke all on function public.kr_registry_feed_finish(uuid, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.kr_registry_feed_finish(uuid, text, text, integer, text) to service_role;

-- ── Server: the file has not changed since the last run — only note that it was checked. ──
create or replace function public.kr_registry_feed_unchanged(p_feed uuid)
returns void
language sql security definer set search_path = public as $$
  update public.official_feeds set last_checked_at = now(), last_status = 'unchanged', last_error = null where id = p_feed;
$$;
revoke all on function public.kr_registry_feed_unchanged(uuid) from public, anon, authenticated;
grant execute on function public.kr_registry_feed_unchanged(uuid) to service_role;

-- ── Everyone: what the lists hold, now also saying which list is kept up to date and when it was last checked. ──
-- Same answer as before ({total, last_import, kinds, lists}); each list gains "auto" and "checked_at".
create or replace function public.kr_registry_stats() returns jsonb
language sql stable security definer set search_path = public as $$
  with l as (
    select kind, source, max(source_url) as url, count(*) as n, max(imported_at) as last
      from public.official_products group by kind, source
  )
  select jsonb_build_object(
    'total', coalesce((select sum(n) from l), 0),
    'last_import', (select max(last) from l),
    'kinds', coalesce((
      select jsonb_object_agg(kind, jsonb_build_object('count', n, 'last_import', last))
        from (select kind, sum(n) as n, max(last) as last from l group by kind) k
    ), '{}'::jsonb),
    'lists', coalesce((
      select jsonb_agg(jsonb_build_object(
               'kind', l.kind, 'source', l.source, 'source_url', l.url, 'count', l.n, 'imported_at', l.last,
               'auto', (f.id is not null and f.active),
               'checked_at', case when f.id is not null and f.active then f.last_checked_at end,
               'auto_status', case when f.id is not null and f.active then f.last_status end
             ) order by l.last desc)
        from l left join public.official_feeds f on f.kind = l.kind and f.source = l.source
    ), '[]'::jsonb)
  )
$$;
revoke all on function public.kr_registry_stats() from public;
grant execute on function public.kr_registry_stats() to anon, authenticated;

notify pgrst, 'reload schema';

-- ════════ 20261126000000_no_fake_defaults.sql ════════
-- No invented data in the database itself.
--
-- Several tables carried DEFAULT values that were somebody's example, so a row saved without a value
-- silently became a made-up one:
--   gps_shipments  a trip with no route was "Shopian Fruit Mandi -> Singena Agrahara / Yeshwanthpur APMC,
--                  Bengaluru", 200 boxes of "Kashmir Kullu Delicious Apples", 3,600 kg, 2,840 km;
--                  and every trip's buyer PIN was "1234".
--   drivers        home district "Shopian", home state "Jammu & Kashmir"
--   vehicles       payload capacity 15,000 kg
--   cold_storage_bookings   village "Shopian", variety "Kullu Delicious", grade "Grade A", chamber "CH-01"
--   cold_storage_organizations   district "Shopian", state "Jammu & Kashmir"
-- After this file a row must say what it is: leaving a value out is an error, not a guess. KashRoot's own
-- routes already send every value (src/app/api/tracking/portal and the others were changed with this file).
--
-- Also: a tracking PIN of "1234" (the old default) is replaced by a random 6-digit one, so a trip that was
-- saved with the default can no longer be opened by anyone who knows the Tracking ID. The person who made the
-- trip sees the new PIN in the driver's Start-a-trip screen.
--
-- Run after 20261125000000_official_feeds.sql. Safe to run again.

do $$
begin
  if to_regclass('public.gps_shipments') is not null then
    alter table public.gps_shipments
      alter column commodity_name drop default,
      alter column box_count drop default,
      alter column total_weight_kg drop default,
      alter column origin_name drop default,
      alter column origin_lat drop default,
      alter column origin_lng drop default,
      alter column destination_name drop default,
      alter column destination_lat drop default,
      alter column destination_lng drop default,
      alter column total_route_distance_km drop default,
      alter column remaining_distance_km drop default,
      alter column buyer_access_pin drop default;

    -- A trip made with the old default PIN gets a random one (the owner of the trip reads it in the driver console).
    update public.gps_shipments
       set buyer_access_pin = lpad((floor(random() * 900000) + 100000)::int::text, 6, '0')
     where buyer_access_pin = '1234' or buyer_access_pin !~ '^[0-9]{6}$';
  end if;

  if to_regclass('public.drivers') is not null then
    alter table public.drivers
      alter column home_district drop default,
      alter column home_state drop default;
  end if;

  if to_regclass('public.vehicles') is not null then
    alter table public.vehicles alter column payload_capacity_kg drop default;
  end if;

  if to_regclass('public.cold_storage_bookings') is not null then
    alter table public.cold_storage_bookings
      alter column farmer_village_or_district drop default,
      alter column apple_variety drop default,
      alter column apple_grade drop default,
      alter column chamber_code drop default;
  end if;

  if to_regclass('public.cold_storage_organizations') is not null then
    alter table public.cold_storage_organizations
      alter column district drop default,
      alter column state_ut drop default;
  end if;
end $$;

notify pgrst, 'reload schema';

-- ════════ 20261127000000_hub_orders_section.sql ════════
-- The Hub is for KashRoot staff the Super Admin chose: "Orders" becomes a section that can be ticked for a team member,
-- and the orders (the order list, and the table itself) answer only a person who has it. Until now both answered ANY
-- admin, whatever was ticked for them: a team member with only "Help desk" could read every buyer's and farmer's phone,
-- address and payout details through the database. The Super Admin always passes (kr_team_can).
--
-- Also fixed here: the order list passed 122 arguments to one jsonb_build_object() call and Postgres allows 100, so it
-- failed with "cannot pass more than 100 arguments to a function" for everyone (Orders tab and Hub desk stayed empty).
-- It now builds the row from two calls joined with ||. Run after 20261124000000_admin_pickup_view.sql. Safe to run again.

alter table public.team_sections drop constraint if exists team_sections_section_check;
alter table public.team_sections add constraint team_sections_section_check
  check (section in ('approvals', 'accounts', 'problems', 'help', 'contributors', 'coldstores', 'registry', 'numbers', 'security', 'setup', 'businesses', 'team', 'settings', 'orders'));

create or replace function public.kr_admin_orders()
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v jsonb;
begin
  -- The Super Admin, or a team member the Super Admin ticked "Orders" for (and who passed two-step and the admin code).
  if not public.kr_team_can('orders') then
    raise exception 'Only the Super Admin and team members with Orders ticked can see the platform orders.' using errcode = '42501';
  end if;
  with x as (
    select jsonb_build_object(
      'id', o.id,
      'created_at', o.created_at,
      'status', o.status,
      'product', o.product,
      'quantity', o.quantity,
      'unit', o.unit,
      'unit_price', o.unit_price,
      'amount', o.amount,
      'buyer_id', o.buyer_id,
      'buyer_name', o.buyer_name,
      'buyer_phone', o.buyer_phone,
      'buyer_note', o.buyer_note,
      'seller_note', o.seller_note,
      'delivery_address', o.delivery_address,
      'delivery_lat', o.delivery_lat,
      'delivery_lon', o.delivery_lon,
      'buyer_live_lat', o.buyer_live_lat,
      'buyer_live_lng', o.buyer_live_lng,
      'buyer_live_address', o.buyer_live_address,
      'buyer_gps_updated_at', o.buyer_gps_updated_at,
      'buyer_gps_accuracy', o.buyer_gps_accuracy,
      'seller_id', o.seller_id,
      'seller_name', o.seller_name,
      'seller_phone', o.seller_phone,
      'seller_district', o.seller_district,
      'seller_live_lat', o.seller_live_lat,
      'seller_live_lng', o.seller_live_lng,
      'seller_live_address', o.seller_live_address,
      'seller_gps_updated_at', o.seller_gps_updated_at,
      'seller_gps_accuracy', o.seller_gps_accuracy)
      || jsonb_build_object(
      'last_lat', o.last_lat,
      'last_lon', o.last_lon,
      'last_accuracy', o.last_accuracy,
      'last_at', o.last_at,
      'ship_vehicle', o.ship_vehicle,
      'driver_name', o.driver_name,
      'driver_phone', o.driver_phone,
      'shipped_at', o.shipped_at,
      'pay_first', o.pay_first,
      'payment_state', o.payment_state,
      'payment_ref', o.payment_ref,
      'escrow_status', o.escrow_status,
      'escrow_locked_at', o.escrow_locked_at,
      'escrow_released_at', o.escrow_released_at,
      'payment_shared', (o.pay_first is true),
      'grade', l.grade,
      'category', l.category,
      'box_capacity_kg', l.box_capacity_kg,
      'packing_layers', l.packing_layers,
      'apples_per_box', l.apples_per_box,
      'payee_name', p.account_name,
      'payee_upi_id', p.upi_id,
      'payee_account_number', p.account_number,
      'payee_ifsc', p.ifsc,
      'payee_bank_name', p.bank_name,
      'pickup_stage', o.pickup_stage,
      'assigned_hub_name', o.assigned_hub_name,
      'boxes_packed_at', o.boxes_packed_at,
      'pickup_vehicle_number', o.pickup_vehicle_number,
      'pickup_driver_name', o.pickup_driver_name,
      'pickup_driver_phone', o.pickup_driver_phone) as j, o.created_at as j_created
      from public.market_orders o
      left join public.market_listings l on l.id = o.listing_id
      left join lateral public.kr_order_payee(o.org_id, o.seller_id) p on true
      limit 2000
  )
  select coalesce(jsonb_agg(x.j order by x.j_created desc), '[]'::jsonb) into v from x;
  return v;
end $$;
revoke all on function public.kr_admin_orders() from public, anon;
grant execute on function public.kr_admin_orders() to authenticated;

drop policy if exists "Admins see every order" on public.market_orders;
create policy "Admins see every order" on public.market_orders for select to authenticated
  using (public.kr_team_can('orders'));

notify pgrst, 'reload schema';

-- ════════ 20261128000000_soil_lab_tests.sql ════════
-- KashRoot: soil and lab tests. Labs and soil-testing professionals join as a kind of business ("soil_lab"), with their
-- own business admin (people, owners and staff). A farmer books a test, the lab is told by email, comes to the field on
-- the day it chose, takes the sample, uploads the report on KashRoot, the farmer reads it and can ask an expert about it.
--   lab_profiles   where the lab is, the districts it serves, whether it visits the field, its phone
--   lab_tests      what it tests and charges: a name, the sample kind, a price, a visit fee, days to the report
--   lab_bookings   a farmer's request: the test, where to come (words and, if given, the phone's position), the day and
--                  part of the day wanted; then accepted with a visit time, sample collected, report ready, or declined
--   lab_reports    the lab's result for one booking: the values, remarks and the lab's own file (PDF or photo)
--   advisory_requests.lab_booking_id   a farmer's question to the experts about a report; the expert may then read it
-- Rules, in the database:
--   * nobody writes these tables directly: only these functions. A lab's people (owner, manager, staff) act for the lab;
--     only the owner or a manager changes the lab's details and prices; staff take requests and upload reports;
--   * a farmer sees only their own bookings and reports; a lab only its own; the Super Admin all (read); an expert only the
--     report of a booking whose farmer asked them about it. The report's file is fetched on its own, never in lists;
--   * a suspended business (the Super Admin's lever) changes nothing;
--   * a farmer cannot book a lab they belong to, may have at most 10 open requests, and can book only a lab that serves
--     their district;
--   * the lab is emailed on a new request (and when the farmer cancels), the farmer on each step and when the report is
--     ready: through the email queue (20261108000000_email_outbox.sql), carrying only the booking code and the test
--     and district, never a name, phone, address or any value from the report.
-- Run after 20261127000000_hub_orders_section.sql. Safe to run again.

alter table public.organisations drop constraint if exists organisations_kind_check;
alter table public.organisations add constraint organisations_kind_check check (kind in ('cold_store', 'dealer', 'shop', 'helper', 'soil_lab'));

-- The email kinds: the one complete list (newest: this one).
alter table public.email_outbox drop constraint if exists email_outbox_kind_check;
alter table public.email_outbox add constraint email_outbox_kind_check check (kind in (
  'help_new', 'help_ack', 'help_reply', 'help_resolved', 'payout_changed', 'password_changed', 'email_changed', 'phone_changed', 'new_signin', 'signin_locked', 'team_changed', 'trip_lost',
  'lab_booking_new', 'lab_booking_cancelled', 'lab_booking_update', 'lab_report_ready')) not valid;

create table if not exists public.lab_profiles (
  org_id     uuid primary key references public.organisations (id) on delete cascade,
  districts  text[] not null check (cardinality(districts) between 1 and 30),
  address    text not null check (char_length(btrim(address)) between 5 and 300),
  phone      text check (phone is null or phone ~ '^[0-9+ -]{8,15}$'),
  home_visit boolean not null default true,
  about      text check (about is null or char_length(about) <= 600),
  updated_at timestamptz not null default now()
);

create table if not exists public.lab_tests (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references public.organisations (id) on delete cascade,
  name        text not null check (char_length(btrim(name)) between 3 and 120),
  sample_kind text not null check (sample_kind in ('soil', 'water', 'leaf', 'fertiliser', 'pesticide', 'other')),
  price       numeric(10, 2) not null check (price >= 0 and price <= 100000),
  visit_fee   numeric(10, 2) not null default 0 check (visit_fee >= 0 and visit_fee <= 10000),
  days        integer not null check (days between 1 and 60),
  active      boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists lab_tests_org on public.lab_tests (org_id, active);

create table if not exists public.lab_bookings (
  id             uuid primary key default gen_random_uuid(),
  code           text not null unique default ('LT-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6))),
  farmer_id      uuid not null references auth.users (id) on delete cascade,
  org_id         uuid not null references public.organisations (id) on delete cascade,
  test_id        uuid references public.lab_tests (id) on delete set null,
  test_name      text not null,
  sample_kind    text not null,
  price          numeric(10, 2) not null,
  visit_fee      numeric(10, 2) not null default 0,
  farmer_name    text not null check (char_length(btrim(farmer_name)) between 1 and 80),
  farmer_phone   text not null check (farmer_phone ~ '^[6-9][0-9]{9}$'),
  district       text not null check (char_length(btrim(district)) between 2 and 60),
  crop           text check (crop is null or char_length(crop) <= 60),
  visit_address  text not null check (char_length(btrim(visit_address)) between 5 and 300),
  visit_lat      numeric(9, 6) check (visit_lat is null or visit_lat between -90 and 90),
  visit_lng      numeric(9, 6) check (visit_lng is null or visit_lng between -180 and 180),
  preferred_date date not null,
  preferred_slot text not null default 'any' check (preferred_slot in ('morning', 'afternoon', 'evening', 'any')),
  note           text check (note is null or char_length(note) <= 500),
  status         text not null default 'requested' check (status in ('requested', 'accepted', 'sample_collected', 'report_ready', 'declined', 'cancelled')),
  scheduled_for  timestamptz,
  lab_note       text check (lab_note is null or char_length(lab_note) <= 500),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  check ((visit_lat is null) = (visit_lng is null))
);
create index if not exists lab_bookings_farmer on public.lab_bookings (farmer_id, created_at desc);
create index if not exists lab_bookings_org on public.lab_bookings (org_id, status, created_at desc);

create table if not exists public.lab_reports (
  booking_id  uuid primary key references public.lab_bookings (id) on delete cascade,
  org_id      uuid not null references public.organisations (id) on delete cascade,
  farmer_id   uuid not null references auth.users (id) on delete cascade,
  report_no   text check (report_no is null or char_length(report_no) <= 40),
  tested_on   date,
  results     jsonb not null default '[]'::jsonb check (jsonb_typeof(results) = 'array' and jsonb_array_length(results) <= 40),
  remarks     text check (remarks is null or char_length(remarks) <= 2000),
  file_name   text check (file_name is null or char_length(file_name) <= 100),
  file_data   text check (file_data is null or (file_data ~ '^data:(application/pdf|image/(jpeg|png|webp));base64,' and char_length(file_data) <= 3000000)),
  uploaded_by uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (jsonb_array_length(results) > 0 or file_data is not null)
);

alter table public.advisory_requests add column if not exists lab_booking_id uuid references public.lab_bookings (id) on delete set null;

alter table public.lab_profiles enable row level security;
alter table public.lab_tests enable row level security;
alter table public.lab_bookings enable row level security;
alter table public.lab_reports enable row level security;
revoke all on public.lab_profiles, public.lab_tests, public.lab_bookings, public.lab_reports from anon, authenticated;

drop trigger if exists lab_profiles_touch on public.lab_profiles;
create trigger lab_profiles_touch before update on public.lab_profiles for each row execute function public.kr_touch();
drop trigger if exists lab_tests_touch on public.lab_tests;
create trigger lab_tests_touch before update on public.lab_tests for each row execute function public.kr_touch();
drop trigger if exists lab_bookings_touch on public.lab_bookings;
create trigger lab_bookings_touch before update on public.lab_bookings for each row execute function public.kr_touch();
drop trigger if exists lab_reports_touch on public.lab_reports;
create trigger lab_reports_touch before update on public.lab_reports for each row execute function public.kr_touch();

-- Is the caller one of this lab's people (and may they manage it)? Raises a plain sentence when not.
create or replace function public.kr_lab_org_ok(p_org uuid, p_manage boolean) returns void
language plpgsql stable security definer set search_path = public as $$
declare r text := public.kr_org_role(p_org);
begin
  if not exists (select 1 from public.organisations where id = p_org and kind = 'soil_lab') then
    raise exception 'This is not a lab or soil-testing business.' using errcode = '42501';
  end if;
  if r is null then raise exception 'Only the people of this lab can do this.' using errcode = '42501'; end if;
  if p_manage and r = 'staff' then raise exception 'Only the owner or a manager can change the lab''s details and prices.' using errcode = '42501'; end if;
  perform public.kr_org_writable(p_org);
end $$;
revoke all on function public.kr_lab_org_ok(uuid, boolean) from public, anon, authenticated;

-- The lab's details: where it is, the districts it serves, its phone.
create or replace function public.kr_lab_save_profile(p_org uuid, p_districts text[], p_address text, p_phone text, p_home_visit boolean, p_about text) returns void
language plpgsql security definer set search_path = public as $$
declare d text[]; addr text := btrim(coalesce(p_address, '')); ph text := nullif(btrim(coalesce(p_phone, '')), '');
begin
  perform public.kr_lab_org_ok(p_org, true);
  select coalesce(array_agg(distinct btrim(x)), '{}') into d from unnest(coalesce(p_districts, '{}')) x where char_length(btrim(x)) between 2 and 60;
  if cardinality(d) = 0 then raise exception 'Choose the districts your lab serves.'; end if;
  if char_length(addr) < 5 then raise exception 'Write the lab''s address (at least 5 letters).'; end if;
  if ph is not null and ph !~ '^[0-9+ -]{8,15}$' then raise exception 'Write the lab''s phone number with digits only (8 to 15).'; end if;
  insert into public.lab_profiles (org_id, districts, address, phone, home_visit, about)
  values (p_org, d, left(addr, 300), ph, coalesce(p_home_visit, true), left(nullif(btrim(coalesce(p_about, '')), ''), 600))
  on conflict (org_id) do update set districts = excluded.districts, address = excluded.address, phone = excluded.phone, home_visit = excluded.home_visit, about = excluded.about;
end $$;
revoke all on function public.kr_lab_save_profile(uuid, text[], text, text, boolean, text) from public, anon;
grant execute on function public.kr_lab_save_profile(uuid, text[], text, text, boolean, text) to authenticated;

-- A test the lab offers (new when p_id is null).
create or replace function public.kr_lab_save_test(p_org uuid, p_id uuid, p_name text, p_sample text, p_price numeric, p_visit_fee numeric, p_days integer, p_active boolean) returns uuid
language plpgsql security definer set search_path = public as $$
declare nm text := btrim(coalesce(p_name, '')); tid uuid;
begin
  perform public.kr_lab_org_ok(p_org, true);
  if char_length(nm) < 3 then raise exception 'Write the name of the test (at least 3 letters), for example "Soil: pH, EC, organic carbon, N, P, K".'; end if;
  if p_sample is null or p_sample not in ('soil', 'water', 'leaf', 'fertiliser', 'pesticide', 'other') then raise exception 'Choose what is tested: soil, water, leaf, fertiliser or pesticide.'; end if;
  if p_price is null or p_price < 0 or p_price > 100000 then raise exception 'Write the price in rupees (0 to 1,00,000).'; end if;
  if coalesce(p_visit_fee, 0) < 0 or coalesce(p_visit_fee, 0) > 10000 then raise exception 'Write the visit fee in rupees (0 to 10,000).'; end if;
  if p_days is null or p_days < 1 or p_days > 60 then raise exception 'Write how many days the report takes (1 to 60).'; end if;
  if p_id is null then
    insert into public.lab_tests (org_id, name, sample_kind, price, visit_fee, days, active)
    values (p_org, left(nm, 120), p_sample, p_price, coalesce(p_visit_fee, 0), p_days, coalesce(p_active, true)) returning id into tid;
  else
    update public.lab_tests set name = left(nm, 120), sample_kind = p_sample, price = p_price, visit_fee = coalesce(p_visit_fee, 0), days = p_days, active = coalesce(p_active, true)
     where id = p_id and org_id = p_org returning id into tid;
    if tid is null then raise exception 'That test was not found.'; end if;
  end if;
  return tid;
end $$;
revoke all on function public.kr_lab_save_test(uuid, uuid, text, text, numeric, numeric, integer, boolean) from public, anon;
grant execute on function public.kr_lab_save_test(uuid, uuid, text, text, numeric, numeric, integer, boolean) to authenticated;

-- The lab's own details and tests (its people only), for its admin page.
create or replace function public.kr_lab_mine(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.kr_lab_org_ok(p_org, false);
  return jsonb_build_object(
    'profile', (select to_jsonb(p) - 'updated_at' from public.lab_profiles p where p.org_id = p_org),
    'tests', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'sample_kind', t.sample_kind, 'price', t.price, 'visit_fee', t.visit_fee, 'days', t.days, 'active', t.active) order by t.created_at), '[]'::jsonb)
              from public.lab_tests t where t.org_id = p_org));
end $$;
revoke all on function public.kr_lab_mine(uuid) from public, anon;
grant execute on function public.kr_lab_mine(uuid) to authenticated;

-- Labs a farmer can book: not suspended, with their details and at least one active test; for a district when given.
create or replace function public.kr_lab_directory(p_district text default null) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'org_id', o.id, 'name', o.name, 'address', p.address, 'phone', p.phone, 'districts', p.districts, 'home_visit', p.home_visit, 'about', p.about,
      'tests', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'sample_kind', t.sample_kind, 'price', t.price, 'visit_fee', t.visit_fee, 'days', t.days) order by t.name), '[]'::jsonb)
                from public.lab_tests t where t.org_id = o.id and t.active)
    ) order by o.name), '[]'::jsonb)
  from public.organisations o join public.lab_profiles p on p.org_id = o.id
  where auth.uid() is not null
    and o.kind = 'soil_lab' and o.suspended_at is null
    and exists (select 1 from public.lab_tests t where t.org_id = o.id and t.active)
    and (p_district is null or btrim(p_district) = '' or exists (select 1 from unnest(p.districts) d where lower(d) = lower(btrim(p_district))))
$$;
revoke all on function public.kr_lab_directory(text) from public, anon;
grant execute on function public.kr_lab_directory(text) to authenticated;

-- A farmer books a test. The lab is told by email; the booking code is the reference both sides use.
create or replace function public.kr_lab_book(
  p_test uuid, p_name text, p_phone text, p_district text, p_crop text, p_address text, p_lat numeric, p_lng numeric, p_date date, p_slot text, p_note text
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  t public.lab_tests; o public.organisations; pr public.lab_profiles; b public.lab_bookings;
  nm text := btrim(coalesce(p_name, '')); ph text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'); dist text := btrim(coalesce(p_district, ''));
  addr text := btrim(coalesce(p_address, '')); today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  if auth.uid() is null then raise exception 'Sign in first.' using errcode = '42501'; end if;
  select * into t from public.lab_tests where id = p_test and active;
  if not found then raise exception 'This test is not offered any more. Choose another.'; end if;
  select * into o from public.organisations where id = t.org_id;
  if o.kind <> 'soil_lab' or o.suspended_at is not null then raise exception 'This lab is not taking bookings now.'; end if;
  select * into pr from public.lab_profiles where org_id = o.id;
  if not found then raise exception 'This lab is not taking bookings now.'; end if;
  if public.kr_org_role(o.id) is not null then raise exception 'You work at this lab: you cannot book a test with it.'; end if;
  if char_length(nm) < 1 or char_length(nm) > 80 then raise exception 'Write your name.'; end if;
  if length(ph) = 12 and ph like '91%' then ph := substr(ph, 3); end if;
  if ph !~ '^[6-9][0-9]{9}$' then raise exception 'Write your 10-digit mobile number: the lab will call you.'; end if;
  if char_length(dist) < 2 then raise exception 'Choose your district.'; end if;
  if not exists (select 1 from unnest(pr.districts) d where lower(d) = lower(dist)) then
    raise exception '% does not serve %. Choose a lab that does.', o.name, dist;
  end if;
  if char_length(addr) < 5 then raise exception 'Write where the lab should come: the village, the orchard or field and a landmark.'; end if;
  if (p_lat is null) <> (p_lng is null) or p_lat not between -90 and 90 or p_lng not between -180 and 180 then raise exception 'The position given is not valid.'; end if;
  if p_date is null or p_date < today or p_date > today + 60 then raise exception 'Choose a day from today to the next 60 days.'; end if;
  if coalesce(p_slot, 'any') not in ('morning', 'afternoon', 'evening', 'any') then raise exception 'Choose morning, afternoon, evening or any time.'; end if;
  if (select count(*) from public.lab_bookings where farmer_id = auth.uid() and status in ('requested', 'accepted')) >= 10 then
    raise exception 'You already have 10 open test requests. Wait for some to finish or cancel one.';
  end if;
  insert into public.lab_bookings (farmer_id, org_id, test_id, test_name, sample_kind, price, visit_fee, farmer_name, farmer_phone, district, crop, visit_address, visit_lat, visit_lng, preferred_date, preferred_slot, note)
  values (auth.uid(), o.id, t.id, t.name, t.sample_kind, t.price, case when pr.home_visit then t.visit_fee else 0 end, left(nm, 80), ph, left(dist, 60), left(nullif(btrim(coalesce(p_crop, '')), ''), 60),
          left(addr, 300), round(p_lat, 6), round(p_lng, 6), p_date, coalesce(p_slot, 'any'), left(nullif(btrim(coalesce(p_note, '')), ''), 500))
  returning * into b;
  insert into public.email_outbox (kind, user_id, ref, detail)
  select 'lab_booking_new', m.user_id, b.code, left(b.test_name || ' · ' || b.district, 80) from public.org_members m where m.org_id = b.org_id;
  return b.id;
end $$;
revoke all on function public.kr_lab_book(uuid, text, text, text, text, text, numeric, numeric, date, text, text) from public, anon;
grant execute on function public.kr_lab_book(uuid, text, text, text, text, text, numeric, numeric, date, text, text) to authenticated;

-- The farmer's own bookings.
create or replace function public.kr_lab_my_bookings() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'code', b.code, 'test_name', b.test_name, 'sample_kind', b.sample_kind, 'price', b.price, 'visit_fee', b.visit_fee, 'status', b.status,
      'district', b.district, 'crop', b.crop, 'visit_address', b.visit_address, 'preferred_date', b.preferred_date, 'preferred_slot', b.preferred_slot,
      'scheduled_for', b.scheduled_for, 'lab_note', b.lab_note, 'created_at', b.created_at,
      'lab_name', o.name, 'lab_phone', p.phone, 'lab_address', p.address,
      'has_report', exists (select 1 from public.lab_reports r where r.booking_id = b.id),
      'asked_expert', exists (select 1 from public.advisory_requests a where a.lab_booking_id = b.id)
    ) order by b.created_at desc), '[]'::jsonb)
  from public.lab_bookings b join public.organisations o on o.id = b.org_id left join public.lab_profiles p on p.org_id = b.org_id
  where b.farmer_id = auth.uid()
$$;
revoke all on function public.kr_lab_my_bookings() from public, anon;
grant execute on function public.kr_lab_my_bookings() to authenticated;

-- The lab's requests, with what its people need to go and collect the sample (only its own people).
create or replace function public.kr_lab_org_bookings(p_org uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform public.kr_lab_org_ok(p_org, false);
  return (select coalesce(jsonb_agg(jsonb_build_object(
      'id', b.id, 'code', b.code, 'test_name', b.test_name, 'sample_kind', b.sample_kind, 'price', b.price, 'visit_fee', b.visit_fee, 'status', b.status,
      'farmer_name', b.farmer_name, 'farmer_phone', b.farmer_phone, 'district', b.district, 'crop', b.crop, 'visit_address', b.visit_address,
      'visit_lat', b.visit_lat, 'visit_lng', b.visit_lng, 'preferred_date', b.preferred_date, 'preferred_slot', b.preferred_slot, 'note', b.note,
      'scheduled_for', b.scheduled_for, 'lab_note', b.lab_note, 'created_at', b.created_at,
      'has_report', exists (select 1 from public.lab_reports r where r.booking_id = b.id)
    ) order by case b.status when 'requested' then 0 when 'accepted' then 1 when 'sample_collected' then 2 else 3 end, b.created_at desc), '[]'::jsonb)
    from (select * from public.lab_bookings where org_id = p_org order by created_at desc limit 500) b);
end $$;
revoke all on function public.kr_lab_org_bookings(uuid) from public, anon;
grant execute on function public.kr_lab_org_bookings(uuid) to authenticated;

-- The lab accepts (with the visit time), says the sample was collected, or declines (with a reason). The farmer is emailed.
create or replace function public.kr_lab_set_status(p_booking uuid, p_status text, p_when timestamptz default null, p_note text default null) returns void
language plpgsql security definer set search_path = public as $$
declare b public.lab_bookings; why text := nullif(btrim(coalesce(p_note, '')), ''); what text;
begin
  select * into b from public.lab_bookings where id = p_booking for update;
  if not found then raise exception 'That booking was not found.'; end if;
  perform public.kr_lab_org_ok(b.org_id, false);
  if p_status = 'accepted' then
    if b.status not in ('requested', 'accepted') then raise exception 'This request is already %.', replace(b.status, '_', ' '); end if;
    if p_when is null or p_when < now() - interval '1 hour' then raise exception 'Choose the date and time you will come.'; end if;
    update public.lab_bookings set status = 'accepted', scheduled_for = p_when, lab_note = left(why, 500) where id = b.id;
    what := 'Accepted: visit ' || to_char(p_when at time zone 'Asia/Kolkata', 'DD Mon HH24:MI');
  elsif p_status = 'sample_collected' then
    if b.status <> 'accepted' then raise exception 'Accept the request first.'; end if;
    update public.lab_bookings set status = 'sample_collected' where id = b.id;
    what := 'Sample collected: the report will follow';
  elsif p_status = 'declined' then
    if b.status not in ('requested', 'accepted') then raise exception 'This request is already %.', replace(b.status, '_', ' '); end if;
    if why is null or char_length(why) < 5 then raise exception 'Write why you cannot take it (at least 5 letters): the farmer reads it.'; end if;
    update public.lab_bookings set status = 'declined', lab_note = left(why, 500), scheduled_for = null where id = b.id;
    what := 'Declined by the lab';
  else
    raise exception 'Unknown step.';
  end if;
  insert into public.email_outbox (kind, user_id, ref, detail) values ('lab_booking_update', b.farmer_id, b.code, left(what, 80));
end $$;
revoke all on function public.kr_lab_set_status(uuid, text, timestamptz, text) from public, anon;
grant execute on function public.kr_lab_set_status(uuid, text, timestamptz, text) to authenticated;

-- The farmer cancels, before the sample is collected. The lab's people are emailed.
create or replace function public.kr_lab_cancel(p_booking uuid) returns void
language plpgsql security definer set search_path = public as $$
declare b public.lab_bookings;
begin
  select * into b from public.lab_bookings where id = p_booking and farmer_id = auth.uid() for update;
  if not found then raise exception 'That is not your booking.' using errcode = '42501'; end if;
  if b.status not in ('requested', 'accepted') then raise exception 'It is too late to cancel: this test is %.', replace(b.status, '_', ' '); end if;
  update public.lab_bookings set status = 'cancelled' where id = b.id;
  insert into public.email_outbox (kind, user_id, ref, detail)
  select 'lab_booking_cancelled', m.user_id, b.code, left(b.test_name || ' · ' || b.district, 80) from public.org_members m where m.org_id = b.org_id;
end $$;
revoke all on function public.kr_lab_cancel(uuid) from public, anon;
grant execute on function public.kr_lab_cancel(uuid) to authenticated;

-- The lab uploads the report: the values, remarks and its own file. The farmer is emailed.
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
  if jsonb_array_length(clean) = 0 and file is null then raise exception 'Add the values, or the lab''s own file (PDF or photo).'; end if;
  if file is not null and (file !~ '^data:(application/pdf|image/(jpeg|png|webp));base64,' or char_length(file) > 3000000) then
    raise exception 'The file must be a PDF or a photo (JPG, PNG or WebP) of up to 2 MB.';
  end if;
  insert into public.lab_reports (booking_id, org_id, farmer_id, report_no, tested_on, results, remarks, file_name, file_data, uploaded_by)
  values (b.id, b.org_id, b.farmer_id, left(nullif(btrim(coalesce(p_report_no, '')), ''), 40), p_tested_on, clean, left(nullif(btrim(coalesce(p_remarks, '')), ''), 2000),
          case when file is null then null else left(nullif(btrim(coalesce(p_file_name, '')), ''), 100) end, file, auth.uid())
  on conflict (booking_id) do update set report_no = excluded.report_no, tested_on = excluded.tested_on, results = excluded.results, remarks = excluded.remarks,
    file_name = excluded.file_name, file_data = excluded.file_data, uploaded_by = excluded.uploaded_by;
  update public.lab_bookings set status = 'report_ready' where id = b.id;
  insert into public.email_outbox (kind, user_id, ref, detail) values ('lab_report_ready', b.farmer_id, b.code, left(b.test_name, 80));
end $$;
revoke all on function public.kr_lab_add_report(uuid, text, date, jsonb, text, text, text) from public, anon;
grant execute on function public.kr_lab_add_report(uuid, text, date, jsonb, text, text, text) to authenticated;

-- May the caller read this booking's report? Its farmer, the lab's people, the Super Admin, or an expert the farmer asked.
create or replace function public.kr_lab_can_read(p_booking uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.lab_bookings b
    where b.id = p_booking
      and (b.farmer_id = auth.uid()
           or public.kr_org_role(b.org_id) is not null
           or public.kr_is_super_admin()
           or (public.kr_has_role('EXPERT') and exists (select 1 from public.advisory_requests a where a.lab_booking_id = b.id))))
$$;
revoke all on function public.kr_lab_can_read(uuid) from public, anon, authenticated;

-- The report without its file (null when there is none yet).
create or replace function public.kr_lab_report(p_booking uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare b public.lab_bookings; r public.lab_reports;
begin
  if not public.kr_lab_can_read(p_booking) then raise exception 'You cannot read this report.' using errcode = '42501'; end if;
  select * into b from public.lab_bookings where id = p_booking;
  select * into r from public.lab_reports where booking_id = p_booking;
  if not found then return null; end if;
  return jsonb_build_object(
    'booking_id', b.id, 'code', b.code, 'test_name', b.test_name, 'sample_kind', b.sample_kind, 'crop', b.crop, 'district', b.district,
    'lab_name', (select name from public.organisations where id = b.org_id),
    'report_no', r.report_no, 'tested_on', r.tested_on, 'results', r.results, 'remarks', r.remarks,
    'file_name', r.file_name, 'has_file', r.file_data is not null, 'uploaded_at', r.updated_at);
end $$;
revoke all on function public.kr_lab_report(uuid) from public, anon;
grant execute on function public.kr_lab_report(uuid) to authenticated;

-- The lab's own file, fetched alone (it can be large).
create or replace function public.kr_lab_report_file(p_booking uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r public.lab_reports;
begin
  if not public.kr_lab_can_read(p_booking) then raise exception 'You cannot read this report.' using errcode = '42501'; end if;
  select * into r from public.lab_reports where booking_id = p_booking and file_data is not null;
  if not found then return null; end if;
  return jsonb_build_object('name', coalesce(r.file_name, 'report'), 'data', r.file_data);
end $$;
revoke all on function public.kr_lab_report_file(uuid) from public, anon;
grant execute on function public.kr_lab_report_file(uuid) to authenticated;

-- The farmer asks the experts about a report: one question on the advisory desk, carrying the values. The expert can read
-- the report for as long as it is there (kr_lab_can_read). Asking again returns the open question.
create or replace function public.kr_lab_ask_expert(p_booking uuid, p_question text) returns uuid
language plpgsql security definer set search_path = public as $$
declare b public.lab_bookings; r public.lab_reports; rid uuid; summary text; msg text; q text := btrim(coalesce(p_question, ''));
begin
  select * into b from public.lab_bookings where id = p_booking and farmer_id = auth.uid();
  if not found then raise exception 'That is not your test.' using errcode = '42501'; end if;
  select * into r from public.lab_reports where booking_id = b.id;
  if not found then raise exception 'The lab has not uploaded the report yet.'; end if;
  select a.id into rid from public.advisory_requests a where a.lab_booking_id = b.id and a.status <> 'closed' order by a.created_at desc limit 1;
  if rid is not null then return rid; end if;
  select string_agg((x.v ->> 'parameter') || ' ' || (x.v ->> 'value') || coalesce(' ' || nullif(x.v ->> 'unit', ''), ''), '; ' order by x.n)
    into summary from (select v, n from jsonb_array_elements(r.results) with ordinality as e(v, n) order by n limit 12) x;
  msg := left((case when q = '' then 'Please read my lab report and tell me what to do.' else left(q, 900) end)
              || E'\n\nLab report ' || b.code || ': ' || b.test_name || ' (' || (select name from public.organisations where id = b.org_id) || ')'
              || coalesce(E'\n' || summary, E'\nThe lab''s own file is attached on KashRoot.'), 2000);
  insert into public.advisory_requests (farmer_id, farmer_name, farmer_phone, district, kind, crop, message, lang, status, lab_booking_id)
  values (b.farmer_id, b.farmer_name, b.farmer_phone, b.district, 'question', b.crop, msg, 'en', 'open', b.id) returning id into rid;
  return rid;
end $$;
revoke all on function public.kr_lab_ask_expert(uuid, text) from public, anon;
grant execute on function public.kr_lab_ask_expert(uuid, text) to authenticated;

-- Oversight: every lab booking (no phone numbers, no addresses), for the Super Admin and team members ticked for Businesses.
create or replace function public.kr_lab_oversight() returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  if not (public.kr_is_super_admin() or public.kr_team_can('businesses')) then
    raise exception 'Only the Super Admin and team members with Businesses ticked can see this.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'labs', (select count(*) from public.organisations where kind = 'soil_lab'),
    'bookings', (select coalesce(jsonb_agg(jsonb_build_object(
        'code', b.code, 'lab', o.name, 'test_name', b.test_name, 'farmer', b.farmer_name, 'district', b.district, 'status', b.status, 'price', b.price,
        'created_at', b.created_at, 'scheduled_for', b.scheduled_for, 'has_report', exists (select 1 from public.lab_reports r where r.booking_id = b.id)
      ) order by b.created_at desc), '[]'::jsonb)
      from (select * from public.lab_bookings order by created_at desc limit 300) b join public.organisations o on o.id = b.org_id));
end $$;
revoke all on function public.kr_lab_oversight() from public, anon;
grant execute on function public.kr_lab_oversight() to authenticated;

notify pgrst, 'reload schema';

-- ════════ 20261129000000_order_notifications.sql ════════
-- KashRoot: tell farmers and buyers when their order moves, by email, through the email queue
-- (20261108000000_email_outbox.sql), so nobody has to keep the page open.
--   the farmer:  a buyer ordered (order_new); a KashRoot pickup vehicle is assigned to the order (order_farmer_update)
--   the buyer:   the farmer accepted or declined; the boxes reached the hub; the truck is on the road; delivered
--                (order_buyer_update)
-- Only the order's short code, and what moved ("2 box Apple", "At the KashRoot Hub"), are named: never a name, phone,
-- address or amount. Not every step sends: a load of ten orders must not cost forty emails (the whole site sends at most 450
-- a day), so the in-app lists (Farmer → Pickups & updates, Buyer → Pooled truck) carry every step and email carries the
-- ones a person acts on. An order must never fail because an email could not be queued: each trigger catches its own errors.
-- Run after 20261128000000_soil_lab_tests.sql. Safe to run again. (Its list of email kinds is skipped for rows already there: a later kind, such as the hub's, would break a re-run; the newest list, in 20261130000000_hub_order_alerts.sql, is the strict one.)

alter table public.email_outbox drop constraint if exists email_outbox_kind_check;
alter table public.email_outbox add constraint email_outbox_kind_check check (kind in (
  'help_new', 'help_ack', 'help_reply', 'help_resolved', 'payout_changed', 'password_changed', 'email_changed', 'phone_changed', 'new_signin', 'signin_locked', 'team_changed', 'trip_lost',
  'lab_booking_new', 'lab_booking_cancelled', 'lab_booking_update', 'lab_report_ready',
  'order_new', 'order_farmer_update', 'order_buyer_update')) not valid;

-- The order's short code: the first eight letters and digits of its id, in capitals.
create or replace function public.kr_order_code(p_id uuid) returns text
language sql immutable set search_path = public as $$ select upper(substr(replace(p_id::text, '-', ''), 1, 8)) $$;

create or replace function public.kr_email_on_order_new() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  begin
    if new.seller_id is not null then
      insert into public.email_outbox (kind, user_id, ref, detail)
      values ('order_new', new.seller_id, public.kr_order_code(new.id), left(trim_scale(new.quantity)::text || ' ' || coalesce(new.unit, '') || ' ' || coalesce(new.product, ''), 80));
    end if;
  exception when others then
    null; -- never block an order because an email could not be queued
  end;
  return new;
end $$;
drop trigger if exists market_orders_email_new on public.market_orders;
create trigger market_orders_email_new after insert on public.market_orders for each row execute function public.kr_email_on_order_new();

create or replace function public.kr_email_on_order_moved() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  code text := public.kr_order_code(new.id);
  what text := left(trim_scale(new.quantity)::text || ' ' || coalesce(new.unit, '') || ' ' || coalesce(new.product, ''), 60);
begin
  begin
    -- the buyer: the farmer's answer
    if new.status is distinct from old.status and new.buyer_id is not null then
      if new.status = 'accepted' then
        insert into public.email_outbox (kind, user_id, ref, detail) values ('order_buyer_update', new.buyer_id, code, left('Accepted by the farmer: ' || what, 80));
      elsif new.status = 'rejected' then
        insert into public.email_outbox (kind, user_id, ref, detail) values ('order_buyer_update', new.buyer_id, code, left('Declined by the farmer: ' || what, 80));
      end if;
    end if;
    -- the pickup steps
    if new.pickup_stage is distinct from old.pickup_stage and new.pickup_stage is not null then
      if new.pickup_stage = 'PICKUP_VEHICLE_ASSIGNED' and new.seller_id is not null then
        insert into public.email_outbox (kind, user_id, ref, detail) values ('order_farmer_update', new.seller_id, code, left('A pickup vehicle is assigned: ' || what, 80));
      end if;
      if new.pickup_stage in ('CONSOLIDATED_AT_KASHROOT_HUB', 'IN_TRANSIT_TO_BUYER', 'DELIVERED') and new.buyer_id is not null then
        insert into public.email_outbox (kind, user_id, ref, detail)
        values ('order_buyer_update', new.buyer_id, code,
                left(case new.pickup_stage when 'CONSOLIDATED_AT_KASHROOT_HUB' then 'At the KashRoot Hub: ' when 'IN_TRANSIT_TO_BUYER' then 'On the road to you: ' else 'Delivered: ' end || what, 80));
      end if;
    end if;
  exception when others then
    null;
  end;
  return new;
end $$;
drop trigger if exists market_orders_email_moved on public.market_orders;
create trigger market_orders_email_moved after update of status, pickup_stage on public.market_orders for each row execute function public.kr_email_on_order_moved();

notify pgrst, 'reload schema';

-- ════════ 20261130000000_hub_order_alerts.sql ════════
-- KashRoot: tell the KashRoot hub when an order comes to it, by email, through the email queue
-- (20261108000000_email_outbox.sql). The hub's staff are the Super Admin and the team members the Super Admin ticked for
-- "Orders" (20261127000000_hub_orders_section.sql); they also see the same orders at once in Hub → Orders & pickups
-- ("Incoming for the hub": the orchard's location, how far it is from the hub, a route for the vehicle).
--   hub_order_new     a buyer placed an order (the hub learns what is coming and from which hub area)
--   hub_order_packed  the farmer packed the boxes: a pickup vehicle is needed now
-- Only the order's short code, what was ordered and the hub's name are written: never a name, phone, address or amount.
-- At most six people are emailed per order (the whole site sends at most 450 a day). An order must never fail because an
-- email could not be queued: each trigger catches its own errors.
-- Run after 20261129000000_order_notifications.sql. Safe to run again.

-- The email kinds (a later migration re-adds the list with its own kinds; this one skips rows already there, so a re-run still loads).
alter table public.email_outbox drop constraint if exists email_outbox_kind_check;
alter table public.email_outbox add constraint email_outbox_kind_check check (kind in (
  'help_new', 'help_ack', 'help_reply', 'help_resolved', 'payout_changed', 'password_changed', 'email_changed', 'phone_changed', 'new_signin', 'signin_locked', 'team_changed', 'trip_lost',
  'lab_booking_new', 'lab_booking_cancelled', 'lab_booking_update', 'lab_report_ready',
  'order_new', 'order_farmer_update', 'order_buyer_update',
  'hub_order_new', 'hub_order_packed')) not valid;

-- Who works the hub: the Super Admin, and the team members ticked for Orders. Internal: nobody calls it from the app.
create or replace function public.kr_hub_staff() returns table (user_id uuid)
language sql stable security definer set search_path = public, auth as $$
  select x.id from (
    select t.user_id as id from public.team_sections t where t.section = 'orders'
    union
    select u.id from auth.users u, public.kr_settings s
     where s.id = 1 and s.super_admin_email is not null and lower(u.email) = lower(s.super_admin_email)
       and coalesce(u.raw_app_meta_data ->> 'kr_role', '') = 'super_admin'
  ) x
  limit 6
$$;
revoke all on function public.kr_hub_staff() from public, anon, authenticated;

create or replace function public.kr_email_on_hub_order_new() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  what text := left(trim_scale(new.quantity)::text || ' ' || coalesce(new.unit, '') || ' ' || coalesce(new.product, ''), 50);
begin
  begin
    if coalesce(new.pay_first, false) = false then
      insert into public.email_outbox (kind, user_id, ref, detail)
      select 'hub_order_new', s.user_id, public.kr_order_code(new.id), left(what || coalesce(' · ' || nullif(btrim(new.assigned_hub_name), ''), ''), 80)
        from public.kr_hub_staff() s;
    end if;
  exception when others then
    null; -- never block an order because an email could not be queued
  end;
  return new;
end $$;
drop trigger if exists market_orders_email_hub_new on public.market_orders;
create trigger market_orders_email_hub_new after insert on public.market_orders for each row execute function public.kr_email_on_hub_order_new();

create or replace function public.kr_email_on_hub_order_packed() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  what text := left(trim_scale(new.quantity)::text || ' ' || coalesce(new.unit, '') || ' ' || coalesce(new.product, ''), 50);
begin
  begin
    if new.pickup_stage = 'AWAITING_HUB_VEHICLE' and new.pickup_stage is distinct from old.pickup_stage then
      insert into public.email_outbox (kind, user_id, ref, detail)
      select 'hub_order_packed', s.user_id, public.kr_order_code(new.id), left(what || coalesce(' · ' || nullif(btrim(new.assigned_hub_name), ''), ''), 80)
        from public.kr_hub_staff() s;
    end if;
  exception when others then
    null;
  end;
  return new;
end $$;
drop trigger if exists market_orders_email_hub_packed on public.market_orders;
create trigger market_orders_email_hub_packed after update of pickup_stage on public.market_orders for each row execute function public.kr_email_on_hub_order_packed();

notify pgrst, 'reload schema';

-- ════════ 20261201000000_close_open_tables.sql ════════
-- KashRoot: close what was left open.
--
-- A check of the live project (as a signed-out visitor, with the public key every browser has) found that three families of
-- tables were readable, and some writable, by anyone:
--   * the live tracking tables (drivers with their licence and PIN hash, vehicles, GPS devices, shipments, live pings, events),
--   * the cold-store tables (bookings with the farmer's name and phone, shared bins, the stock ledger, the owner's business
--     record with PAN and bank details, staff, the money ledger, the audit log),
--   * the payout account (UPI id, bank account number and IFSC) on a farmer's market listing and on a cold store's listing.
-- They had been given "open" policies (`for all using (true)`), on the idea that the server's own routes would be the only
-- door. The server routes now sign the caller in and decide what they may see (lib/server/callerAuth), so the tables are
-- closed to every browser key and opened only to the server's own key (the service role).
--
--   kr_close_table(table)       row security on, every always-true policy removed, nothing granted to anon / authenticated,
--                               everything to service_role. Used for the tables a browser never reads directly.
--   kr_limit_columns(table, hidden_from_anon, hidden_from_all)
--                               the columns a browser may read: the payout account of a market listing is read by nobody
--                               but the escrow (inside the database); a signed-out visitor never reads a phone number or a
--                               cold store's payout account. A browser asks for named columns, never `*`
--                               (src/lib/db/listingColumns.ts). Run again after a later column is added to the table.
--   shipment_tracking_trips.created_by   who made a trip: only they (and the team) can send its pings.
--   cold_storage_organizations.owner_user_id / owner_staff_members.user_id   tied to the account whose confirmed e-mail
--                               matches the one the business was registered with, so the next check is by account.
--
-- Needs SUPABASE_SERVICE_ROLE_KEY set on the server (Vercel) before this is run, or the cold-store, tracking and Business
-- admin screens cannot read their own tables. Run after 20261130000000_hub_order_alerts.sql. Safe to run again.

-- Tables only the server reads or writes.
create or replace function public.kr_close_table(p_table text) returns void
language plpgsql security definer set search_path = public as $$
declare
  p record;
begin
  if to_regclass(format('public.%I', p_table)) is null then return; end if;
  execute format('alter table public.%I enable row level security', p_table);
  for p in
    select policyname from pg_policies
     where schemaname = 'public' and tablename = p_table
       and (qual is null or qual = 'true') and (with_check is null or with_check = 'true')
       and roles && array['public', 'anon', 'authenticated']::name[]
  loop
    execute format('drop policy %I on public.%I', p.policyname, p_table);
  end loop;
  execute format('revoke all on public.%I from anon, authenticated', p_table);
  execute format('grant select, insert, update, delete on public.%I to service_role', p_table);
end $$;
revoke all on function public.kr_close_table(text) from public, anon, authenticated;

select public.kr_close_table(t) from unnest(array[
  -- live tracking
  'drivers', 'vehicles', 'driver_vehicles', 'gps_devices', 'gps_shipments', 'shipment_vehicles', 'tracking_sessions',
  'gps_location_updates', 'tracking_events', 'shipment_tracking_trips', 'shipment_telemetry_events', 'authorized_fleet',
  'product_photo_verifications',
  -- cold store
  'cold_storage_floors', 'cold_storage_bins', 'cold_storage_bookings', 'shared_bin_allocations', 'apple_inventory_movements',
  'ca_chamber_environment_readings', 'cold_storage_notifications', 'cold_storage_unit_allocations', 'cold_chamber_temperature_logs',
  -- business admin
  'cold_storage_organizations', 'owner_staff_members', 'facility_financial_transactions', 'platform_audit_logs'
]) as t;

-- The price board: anyone reads the offers that are on it; only the server writes them.
select public.kr_close_table('universal_price_listings');
do $$
begin
  if to_regclass('public.universal_price_listings') is not null then
    grant select on public.universal_price_listings to anon, authenticated;
    drop policy if exists "Anyone reads active offers" on public.universal_price_listings;
    create policy "Anyone reads active offers" on public.universal_price_listings for select to anon, authenticated using (is_active = true);
  end if;
end $$;

-- Columns a browser may read.
create or replace function public.kr_limit_columns(p_table text, p_hidden_from_anon text[], p_hidden_from_all text[]) returns void
language plpgsql security definer set search_path = public as $$
declare
  anon_cols text;
  auth_cols text;
begin
  if to_regclass(format('public.%I', p_table)) is null then return; end if;
  select string_agg(format('%I', c.column_name), ', ' order by c.ordinal_position) into auth_cols
    from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = p_table and c.column_name <> all (p_hidden_from_all);
  select string_agg(format('%I', c.column_name), ', ' order by c.ordinal_position) into anon_cols
    from information_schema.columns c
   where c.table_schema = 'public' and c.table_name = p_table and c.column_name <> all (p_hidden_from_all || p_hidden_from_anon);
  if auth_cols is null or anon_cols is null then raise exception 'No columns to grant on public.%', p_table; end if;
  execute format('revoke select on public.%I from anon, authenticated', p_table);
  execute format('grant select (%s) on public.%I to anon', anon_cols, p_table);
  execute format('grant select (%s) on public.%I to authenticated', auth_cols, p_table);
end $$;
revoke all on function public.kr_limit_columns(text, text[], text[]) from public, anon, authenticated;

select public.kr_limit_columns('market_listings', array['phone'], array['payout_upi', 'bank_account_name', 'bank_account_no', 'bank_ifsc']);
select public.kr_limit_columns('rental_listings', array['phone', 'manager_phone', 'owner_payout_upi', 'owner_bank_account_name', 'owner_bank_account_no', 'owner_bank_ifsc'], array[]::text[]);
select public.kr_limit_columns('mandi_rates', array['phone'], array[]::text[]);
select public.kr_limit_columns('cold_store_directory', array['phone'], array[]::text[]);

-- Who made a trip, and the account behind a business.
alter table if exists public.shipment_tracking_trips add column if not exists created_by uuid references auth.users (id) on delete set null;

do $$
begin
  if to_regclass('public.cold_storage_organizations') is not null then
    update public.cold_storage_organizations o
       set owner_user_id = u.id
      from auth.users u
     where o.owner_user_id is null and u.email_confirmed_at is not null and lower(u.email) = lower(o.owner_email);
  end if;
  if to_regclass('public.owner_staff_members') is not null then
    update public.owner_staff_members s
       set user_id = u.id
      from auth.users u
     where s.user_id is null and u.email_confirmed_at is not null and lower(u.email) = lower(s.email);
  end if;
end $$;

notify pgrst, 'reload schema';

-- ════════ 20261202000000_cold_share_consent.sql ════════
-- KashRoot: sharing a bin needs the first farmer's yes.
--
-- A bin (a "place") holds what the owner set, say 100 crates. A small lot leaves room, and that room goes to the next farmer, so
-- bins fill completely. Until now the next farmer could fill it without asking. Now:
--   * Booking a place that already holds another farmer's boxes for overlapping months asks each of those farmers (one row per
--     farmer and place in cold_share_requests). The new booking is made and its places held, as always, for 24 hours, but it
--     cannot be paid (kr_booking_action 'pay') nor confirmed by the owner ('confirm') until every one of them said yes.
--   * The farmer asked sees the request in Cold storage → My bookings (kr_cold_share_inbox) and by e-mail, answers yes or no
--     (kr_cold_share_decide). A no cancels the other farmer's booking at once, so the room goes back and they choose again.
--     No answer in the 24 hours: the hold ends and the request ends with it, the bin stays as it was.
--   * Never who: the farmer asked sees only the other farmer's first name and how many; the other farmer sees only that someone
--     said no, never whom (kr_cold_share_status).
--   * Places with nobody else on them, and bookings made before this, work exactly as before.
-- The table is closed to every browser key: it is read and changed only through the functions below.
-- Run after 20261201000000_close_open_tables.sql. Safe to run again.

create table if not exists public.cold_share_requests (
  id                uuid primary key default gen_random_uuid(),
  -- the next farmer's booking, and the farmer (and booking) already on the place
  booking_id        uuid not null references public.rental_bookings (id) on delete cascade,
  holder_booking_id uuid not null references public.rental_bookings (id) on delete cascade,
  holder_id         uuid not null references auth.users (id) on delete cascade,
  chamber_id        uuid not null references public.cold_chambers (id) on delete cascade,
  slot              text not null check (slot ~ '^[1-9][0-9]?[A-Z]$'),
  boxes             integer not null check (boxes between 1 and 5000),
  state             text not null default 'asked' check (state in ('asked', 'allowed', 'declined')),
  decided_at        timestamptz,
  created_at        timestamptz not null default now(),
  unique (booking_id, holder_id, chamber_id, slot)
);
create index if not exists cold_share_requests_holder on public.cold_share_requests (holder_id, state, created_at desc);
create index if not exists cold_share_requests_booking on public.cold_share_requests (booking_id);
alter table public.cold_share_requests enable row level security;
select public.kr_close_table('cold_share_requests');

-- ───────────────────────── where a booking stands ─────────────────────────
-- 'none' (nobody else on its places), 'asked' (a farmer who is still on a place has not answered), 'declined', or 'allowed'.
-- A farmer whose own booking has ended (cancelled, or the 24-hour hold ran out) no longer needs asking. Internal.
create or replace function public.kr_cold_share_state(p_booking uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when not exists (select 1 from public.cold_share_requests r where r.booking_id = p_booking) then 'none'
    when exists (select 1 from public.cold_share_requests r where r.booking_id = p_booking and r.state = 'declined') then 'declined'
    when exists (
      select 1 from public.cold_share_requests r
        join public.rental_bookings h on h.id = r.holder_booking_id
       where r.booking_id = p_booking and r.state = 'asked' and public.kr_cold_holds(h.status, h.created_at)
    ) then 'asked'
    else 'allowed'
  end
$$;
revoke all on function public.kr_cold_share_state(uuid) from public, anon, authenticated;

-- ───────────────────────── booking: ask the farmers already on a place ─────────────────────────
-- As in 20261025100000_cold_booking_pay.sql, and, once the places are in, a request to each farmer already on one of them.
create or replace function public.kr_book_cold_places(p_listing uuid, p_places text[], p_start date, p_months integer, p_name text, p_phone text)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  l public.rental_listings;
  c public.cold_chambers;
  item text;
  chamber_text text;
  place text;
  here text;
  count_text text;
  n integer;
  room integer;
  boxes integer := 0;
  seen text[] := '{}';
  kinds text[] := '{}';
  wanted jsonb := '[]'::jsonb;
  booking uuid;
  clash text;
begin
  if auth.uid() is null then raise exception 'Please sign in to book'; end if;
  if not public.kr_kyc_ok() then raise exception 'Verify your Aadhaar first (My details → Identity check), then book.'; end if;
  select * into l from public.rental_listings where id = p_listing;
  if not found or not l.active or l.kind <> 'cold_store' then raise exception 'This cold store is not taking bookings'; end if;
  if l.owner_id = auth.uid() then raise exception 'You cannot book your own cold store'; end if;
  if p_months is null or p_months not between 1 and 24 then raise exception 'Choose from 1 to 24 months'; end if;
  if p_start is null or p_start < current_date - 1 or p_start > current_date + 400 then raise exception 'Choose a start date from today'; end if;
  if coalesce(cardinality(p_places), 0) = 0 then raise exception 'Choose at least one place on the map'; end if;
  if cardinality(p_places) > 300 then raise exception 'Choose at most 300 places in one booking'; end if;

  -- One booking at a time per store, so a place can never be filled twice over.
  perform pg_advisory_xact_lock(hashtext('cold:' || p_listing::text));

  foreach item in array p_places loop
    chamber_text := split_part(item, ':', 1);
    place := upper(split_part(item, ':', 2));
    count_text := split_part(item, ':', 3);
    if chamber_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      raise exception 'That chamber is not part of this cold store. Close the window, open the store again and choose again.';
    end if;
    select * into c from public.cold_chambers where id = chamber_text::uuid and listing_id = p_listing;
    if not found then raise exception 'That chamber is not part of this cold store. Close the window, open the store again and choose again.'; end if;
    here := public.kr_cold_place_name(c.name, place);
    if not public.kr_cold_valid_slot(c, place) then raise exception '% cannot be booked. Please choose another place.', here; end if;
    if (c.id::text || ':' || place) = any (seen) then raise exception '% is chosen twice. Choose each place once.', here; end if;
    seen := seen || (c.id::text || ':' || place);
    if count_text !~ '^[0-9]{0,4}$' then raise exception 'Choose how many % go on %', public.kr_cold_word(c.storage, 2), here; end if;
    n := coalesce(nullif(count_text, '')::int, c.boxes_per_slot);
    if n < 1 or n > c.boxes_per_slot then
      raise exception '% holds % %. Choose from 1 to % for it.', here, c.boxes_per_slot, public.kr_cold_word(c.storage, c.boxes_per_slot), c.boxes_per_slot;
    end if;
    room := c.boxes_per_slot - public.kr_cold_used(c.id, place, public.kr_cold_period(p_start, p_months));
    if room <= 0 then
      raise exception '% was just taken by someone else. Please choose another place.', here;
    elsif n > room then
      raise exception '% was just partly taken by someone else: room is left for % %. Please choose again.', here, room, public.kr_cold_word(c.storage, room);
    end if;
    boxes := boxes + n;
    if not (c.storage = any (kinds)) then kinds := kinds || c.storage; end if;
    wanted := wanted || jsonb_build_object('chamber', c.id, 'slot', place, 'boxes', n, 'rate', coalesce(c.rate, l.rate));
  end loop;
  if boxes < l.min_units then
    raise exception 'This cold store takes at least % % in one booking', l.min_units,
      case when cardinality(kinds) = 1 then public.kr_cold_word(kinds[1], l.min_units) else 'bins or crates' end;
  end if;

  perform set_config('kr.cold_slots', 'on', true);
  insert into public.rental_bookings (listing_id, renter_id, renter_name, renter_phone, units, duration, start_date, status)
  values (p_listing, auth.uid(), left(trim(p_name), 80), left(regexp_replace(p_phone, '\s', '', 'g'), 20), boxes, p_months, p_start, 'requested')
  returning id into booking;
  perform set_config('kr.cold_slots', 'off', true);

  -- The price is set by cold_slot_bookings_amount once the places are in.
  insert into public.cold_slot_bookings (booking_id, chamber_id, slot, boxes, rate)
  select booking, (w ->> 'chamber')::uuid, w ->> 'slot', (w ->> 'boxes')::int, (w ->> 'rate')::numeric from jsonb_array_elements(wanted) w;

  clash := public.kr_cold_over(booking, false);
  if clash is not null then raise exception '% was just taken by someone else. Please choose another place.', clash; end if;

  -- Sharing: each farmer still on one of these places for overlapping months is asked once for each place.
  insert into public.cold_share_requests (booking_id, holder_booking_id, holder_id, chamber_id, slot, boxes)
  select distinct on (hb.renter_id, (w ->> 'chamber')::uuid, w ->> 'slot')
         booking, hb.id, hb.renter_id, (w ->> 'chamber')::uuid, w ->> 'slot', (w ->> 'boxes')::int
    from jsonb_array_elements(wanted) w
    join public.cold_slot_bookings hs on hs.chamber_id = (w ->> 'chamber')::uuid and hs.slot = w ->> 'slot' and hs.booking_id <> booking
    join public.rental_bookings hb on hb.id = hs.booking_id
   where hb.renter_id <> auth.uid()
     and public.kr_cold_holds(hb.status, hb.created_at)
     and public.kr_cold_period(hb.start_date, hb.duration) && public.kr_cold_period(p_start, p_months)
   order by hb.renter_id, (w ->> 'chamber')::uuid, w ->> 'slot', hb.created_at
  on conflict do nothing;
  return booking;
end $$;
revoke execute on function public.kr_book_cold_places(uuid, text[], date, integer, text, text) from public, anon;
grant execute on function public.kr_book_cold_places(uuid, text[], date, integer, text, text) to authenticated;

-- ───────────────────────── paying and confirming wait for the yes ─────────────────────────
-- From 20261116000000_business_listings.sql, plus: not paid, and not confirmed by the owner, while a farmer on a shared place
-- has not said yes (or said no).
create or replace function public.kr_booking_action(p_booking uuid, p_action text, p_ref text default null, p_note text default null)
returns public.rental_bookings language plpgsql security definer set search_path = public as $$
declare b public.rental_bookings; l public.rental_listings; by_place boolean; clash text; team boolean; share text;
begin
  select * into b from public.rental_bookings where id = p_booking for update;
  if not found then raise exception 'Booking not found'; end if;
  select * into l from public.rental_listings where id = b.listing_id for update;
  -- The owner, or anyone in the business the store belongs to (not while KashRoot has paused it).
  team := b.owner_id = auth.uid() or public.kr_listing_team(l.id) is not null;
  by_place := exists (select 1 from public.cold_slot_bookings where booking_id = b.id);
  if by_place then perform pg_advisory_xact_lock(hashtext('cold:' || l.id::text)); end if;
  if p_action = 'pay' then
    if b.renter_id <> auth.uid() then raise exception 'Not your booking'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking can no longer be paid'; end if;
    -- A place that already holds another farmer's bins is shared only when that farmer says yes.
    if by_place then
      share := public.kr_cold_share_state(b.id);
      if share = 'asked' then raise exception 'The farmer who already has bins on a place you chose has not said yes yet. You can pay as soon as they do.'; end if;
      if share = 'declined' then raise exception 'The farmer who already has bins on a place you chose said no. Cancel this booking and choose other places.'; end if;
    end if;
    if p_ref is null or p_ref !~ '^[A-Za-z0-9]{6,30}$' then raise exception 'Enter the 12-digit UPI reference (UTR) from your payment app'; end if;
    if by_place and b.status = 'requested' and b.created_at <= now() - interval '24 hours' then
      clash := public.kr_cold_clash(b.id);
      if clash is not null then
        raise exception 'Your 24-hour hold ended and % has been booked by someone else. Cancel this booking and choose another place. (If you already paid, ask the owner for the money back.)', clash;
      end if;
    end if;
    update public.rental_bookings set status = 'paid', payment_ref = p_ref where id = p_booking returning * into b;
  elsif p_action = 'cancel' then
    if b.renter_id <> auth.uid() then raise exception 'Not your booking'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'Only bookings not yet confirmed can be cancelled'; end if;
    update public.rental_bookings set status = 'cancelled' where id = p_booking returning * into b;
  elsif p_action = 'confirm' then
    if not team then raise exception 'Only the owner or their team can confirm'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking is already %', b.status; end if;
    if by_place and public.kr_cold_share_state(b.id) in ('asked', 'declined') then
      raise exception 'The farmer who already has bins on a place of this booking has not said yes to sharing it. Wait for the answer, or decline this booking.';
    end if;
    if by_place then
      -- Other farmers' paid or confirmed boxes on the same places and months.
      clash := public.kr_cold_over(b.id, true);
      if clash is not null then raise exception '% is already booked for those months. Decline this booking.', clash; end if;
    else
      if l.available < b.units then raise exception 'Not enough space left: % available', l.available; end if;
      update public.rental_listings set available = available - b.units where id = l.id;
    end if;
    update public.rental_bookings set status = 'confirmed', owner_note = left(p_note, 300), handled_by = auth.uid() where id = p_booking returning * into b;
  elsif p_action = 'reject' then
    if not team then raise exception 'Only the owner or their team can reject'; end if;
    if b.status not in ('requested', 'paid') then raise exception 'This booking is already %', b.status; end if;
    update public.rental_bookings set status = 'rejected', owner_note = left(p_note, 300), handled_by = auth.uid() where id = p_booking returning * into b;
  elsif p_action = 'complete' then
    if not team then raise exception 'Only the owner or their team can close a booking'; end if;
    if b.status <> 'confirmed' then raise exception 'Only confirmed bookings can be completed'; end if;
    if not by_place then update public.rental_listings set available = least(capacity, available + b.units) where id = l.id; end if;
    update public.rental_bookings set status = 'completed', handled_by = auth.uid() where id = p_booking returning * into b;
  else
    raise exception 'Unknown action';
  end if;
  if by_place then perform public.kr_cold_recount(l.id); end if;
  return b;
end $$;

-- ───────────────────────── the farmer asked: the inbox and the answer ─────────────────────────
-- Requests for places the caller is on: the ones waiting (the other farmer's wait is still running) and the ones answered in the
-- last three days. The other farmer is only a first name and how many bins; never a phone or a surname.
create or replace function public.kr_cold_share_inbox()
returns table (request_id uuid, store text, chamber text, place text, storage text, boxes integer, months integer, start_date date, asker text, state text, asked_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = public as $$
  select r.id, l.title, c.name, public.kr_cold_place_name(c.name, r.slot), c.storage, r.boxes, b.duration, b.start_date,
         coalesce(nullif(split_part(btrim(b.renter_name), ' ', 1), ''), 'A farmer'), r.state, r.created_at, b.created_at + interval '24 hours'
    from public.cold_share_requests r
    join public.rental_bookings b on b.id = r.booking_id
    join public.cold_chambers c on c.id = r.chamber_id
    join public.rental_listings l on l.id = c.listing_id
   where auth.uid() is not null and r.holder_id = auth.uid()
     and (
       (r.state = 'asked' and b.status = 'requested' and b.created_at > now() - interval '24 hours')
       or (r.state <> 'asked' and r.decided_at > now() - interval '3 days')
     )
   order by (r.state = 'asked') desc, r.created_at desc
   limit 50
$$;
revoke all on function public.kr_cold_share_inbox() from public, anon;
grant execute on function public.kr_cold_share_inbox() to authenticated;

-- Say yes or no. Only the farmer asked, only while the other farmer's 24 hours run. A no cancels that booking at once.
create or replace function public.kr_cold_share_decide(p_request uuid, p_allow boolean) returns text
language plpgsql security definer set search_path = public as $$
declare
  r public.cold_share_requests;
  b public.rental_bookings;
begin
  if auth.uid() is null then raise exception 'Please sign in'; end if;
  if p_allow is null then raise exception 'Say yes or no'; end if;
  select * into r from public.cold_share_requests where id = p_request;
  -- The same words whether it does not exist or is someone else's: ids cannot be probed.
  if not found or r.holder_id <> auth.uid() then raise exception 'This request is not yours to answer'; end if;
  select * into b from public.rental_bookings where id = r.booking_id;
  perform pg_advisory_xact_lock(hashtext('cold:' || b.listing_id::text));
  select * into r from public.cold_share_requests where id = p_request for update;
  select * into b from public.rental_bookings where id = r.booking_id for update;
  if r.state <> 'asked' then raise exception 'You already answered this request'; end if;
  if b.status <> 'requested' or b.created_at <= now() - interval '24 hours' then
    raise exception 'This request has ended: the other farmer''s 24 hours are over';
  end if;
  update public.cold_share_requests set state = case when p_allow then 'allowed' else 'declined' end, decided_at = now() where id = r.id;
  if not p_allow then
    -- The room goes back at once; the other farmer is told and chooses again.
    update public.rental_bookings set status = 'cancelled' where id = b.id;
    perform public.kr_cold_recount(b.listing_id);
  end if;
  return case when p_allow then 'allowed' else 'declined' end;
end $$;
revoke all on function public.kr_cold_share_decide(uuid, boolean) from public, anon;
grant execute on function public.kr_cold_share_decide(uuid, boolean) to authenticated;

-- ───────────────────────── the farmer waiting, and the owner: where a booking stands ─────────────────────────
-- For the caller's own bookings, and those of the stores they run: 'none', 'asked', 'declined' or 'allowed', and how many farmers
-- are still to answer. Never who.
create or replace function public.kr_cold_share_status(p_bookings uuid[])
returns table (booking_id uuid, state text, waiting integer)
language sql stable security definer set search_path = public as $$
  select b.id, public.kr_cold_share_state(b.id),
         (select count(distinct r.holder_id)::int
            from public.cold_share_requests r
            join public.rental_bookings h on h.id = r.holder_booking_id
           where r.booking_id = b.id and r.state = 'asked' and public.kr_cold_holds(h.status, h.created_at))
    from public.rental_bookings b
   where auth.uid() is not null
     and b.id = any ((coalesce(p_bookings, '{}'::uuid[]))[1:100])
     and (b.renter_id = auth.uid() or b.owner_id = auth.uid() or public.kr_listing_team(b.listing_id) is not null)
$$;
revoke all on function public.kr_cold_share_status(uuid[]) from public, anon;
grant execute on function public.kr_cold_share_status(uuid[]) to authenticated;

-- ───────────────────────── e-mail ─────────────────────────
-- Through the e-mail queue (20261108000000_email_outbox.sql). Only the place and how many are named, never a surname or phone.
--   cold_share_ask     to the farmer on the place: another farmer asks to use the room left in the bin
--   cold_share_answer  to the farmer who asked: yes or no
-- A booking must never fail because an e-mail could not be queued: each trigger catches its own errors.
-- The email kinds: the one complete list (newest: this one).
alter table public.email_outbox drop constraint if exists email_outbox_kind_check;
alter table public.email_outbox add constraint email_outbox_kind_check check (kind in (
  'help_new', 'help_ack', 'help_reply', 'help_resolved', 'payout_changed', 'password_changed', 'email_changed', 'phone_changed', 'new_signin', 'signin_locked', 'team_changed', 'trip_lost',
  'lab_booking_new', 'lab_booking_cancelled', 'lab_booking_update', 'lab_report_ready',
  'order_new', 'order_farmer_update', 'order_buyer_update',
  'hub_order_new', 'hub_order_packed',
  'cold_share_ask', 'cold_share_answer'));

create or replace function public.kr_email_on_share_asked() returns trigger
language plpgsql security definer set search_path = public as $$
declare what text;
begin
  begin
    select left(new.boxes::text || ' ' || public.kr_cold_word(c.storage, new.boxes) || ' · ' || public.kr_cold_place_name(c.name, new.slot), 80)
      into what from public.cold_chambers c where c.id = new.chamber_id;
    insert into public.email_outbox (kind, user_id, ref, detail)
    values ('cold_share_ask', new.holder_id, 'CS-' || upper(substr(replace(new.booking_id::text, '-', ''), 1, 8)), what);
  exception when others then
    null;
  end;
  return new;
end $$;
revoke all on function public.kr_email_on_share_asked() from public, anon, authenticated;
drop trigger if exists cold_share_requests_email_asked on public.cold_share_requests;
create trigger cold_share_requests_email_asked after insert on public.cold_share_requests for each row execute function public.kr_email_on_share_asked();

create or replace function public.kr_email_on_share_answered() returns trigger
language plpgsql security definer set search_path = public as $$
declare what text; asker uuid;
begin
  begin
    if new.state in ('allowed', 'declined') and old.state = 'asked' then
      select b.renter_id into asker from public.rental_bookings b where b.id = new.booking_id;
      select left(case new.state when 'allowed' then 'Yes: ' else 'No: ' end || new.boxes::text || ' ' || public.kr_cold_word(c.storage, new.boxes) || ' · ' || public.kr_cold_place_name(c.name, new.slot), 80)
        into what from public.cold_chambers c where c.id = new.chamber_id;
      if asker is not null then
        insert into public.email_outbox (kind, user_id, ref, detail)
        values ('cold_share_answer', asker, 'CS-' || upper(substr(replace(new.booking_id::text, '-', ''), 1, 8)), what);
      end if;
    end if;
  exception when others then
    null;
  end;
  return new;
end $$;
revoke all on function public.kr_email_on_share_answered() from public, anon, authenticated;
drop trigger if exists cold_share_requests_email_answered on public.cold_share_requests;
create trigger cold_share_requests_email_answered after update of state on public.cold_share_requests for each row execute function public.kr_email_on_share_answered();

notify pgrst, 'reload schema';

-- ════════ 20261203000000_saved_on_server.sql ════════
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

-- ════════ 20261212000000_rich_text_files.sql ════════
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
