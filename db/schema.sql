-- Twin feeds: the database for every family's feed log, on Neon Postgres (or any Postgres 13+).
--
-- You never need to run this by hand: the app applies it by itself the first time it
-- talks to the database, and again whenever this file changes (see api/_db.js).
-- After editing it, run `npm run schema` to regenerate api/_schema.js.
--
-- The app only reaches these tables through the tf_* functions below. The ones the
-- phones use all need the family's secret key (the one in the family link), except
-- starting a new feed log, and signing in with a passkey (which gives the key back).

create table if not exists public.families (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  created_at timestamptz not null default now()
);
-- Anyone can start a feed log, so there are many families.
drop index if exists public.families_only_one;
-- The id a family's passkeys carry (WebAuthn's user handle). Not the key, which stays secret.
alter table public.families add column if not exists passkey_user uuid not null default gen_random_uuid();

-- New feed logs started in the last day, by a salted hash of the address, to stop floods.
create table if not exists public.signups (
  ip text not null,
  at timestamptz not null default now()
);
create index if not exists signups_by_ip on public.signups (ip, at);

create table if not exists public.babies (
  family_id uuid not null references public.families(id) on delete cascade,
  id text not null check (id in ('a','b')),
  name text not null check (char_length(name) between 1 and 40),
  color text not null default '#5b47d6' check (char_length(color) <= 20),
  interval_min int not null default 180 check (interval_min between 120 and 240),
  snooze_until bigint,
  born text check (born is null or born ~ '^\d{4}-\d{2}-\d{2}$'),
  sort int not null default 0,
  updated_at timestamptz not null default now(),
  primary key (family_id, id)
);

create table if not exists public.feeds (
  family_id uuid not null references public.families(id) on delete cascade,
  id text not null check (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  baby text not null check (baby in ('a','b')),
  start_ms bigint not null,
  end_ms bigint check (end_ms is null or end_ms >= start_ms),
  kind text not null check (kind in ('breast','bottle')),
  side text check (side in ('L','R','B')),
  milk text check (milk in ('bm','formula')),
  note text not null default '' check (char_length(note) <= 300),
  tandem text check (tandem is null or char_length(tandem) <= 64),
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (family_id, id)
);
create index if not exists feeds_by_update on public.feeds (family_id, updated_at);
-- How much a bottle feed was, in ml (set when it ends: 80 to start, then 10 ml a tap).
alter table public.feeds add column if not exists ml int check (ml is null or ml between 1 and 1000);

-- Weights, entered about once a week. Kept like feeds: soft-deleted, synced by updated_at.
create table if not exists public.weights (
  family_id uuid not null references public.families(id) on delete cascade,
  id text not null check (id ~ '^[A-Za-z0-9_-]{1,64}$'),
  baby text not null check (baby in ('a','b')),
  day date not null,
  grams int not null check (grams between 300 and 30000),
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (family_id, id)
);
create index if not exists weights_by_update on public.weights (family_id, updated_at);
create index if not exists feeds_by_start on public.feeds (family_id, baby, start_ms desc) where not deleted;

create table if not exists public.push_subs (
  endpoint text primary key check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  family_id uuid not null references public.families(id) on delete cascade,
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  created_at timestamptz not null default now()
);

create table if not exists public.reminders_sent (
  family_id uuid not null references public.families(id) on delete cascade,
  baby text not null,
  kind text not null,
  ref_ms bigint not null,
  sent_at timestamptz not null default now(),
  primary key (family_id, baby, kind, ref_ms)
);

-- Server settings, such as the push (VAPID) keys the app makes for itself.
create table if not exists public.tf_settings (
  k text primary key,
  v text not null
);

-- Passkeys: each one signs in to one family's feed log.
create table if not exists public.passkeys (
  id text primary key check (id ~ '^[A-Za-z0-9_-]+$' and char_length(id) between 16 and 1400),
  family_id uuid not null references public.families(id) on delete cascade,
  public_key text not null check (char_length(public_key) <= 4000),
  counter bigint not null default 0,
  transports text not null default '' check (char_length(transports) <= 200),
  created_at timestamptz not null default now(),
  used_at timestamptz
);
create index if not exists passkeys_by_family on public.passkeys (family_id);

-- Each passkey challenge works once, within 5 minutes. family_id is set when adding a passkey.
create table if not exists public.passkey_challenges (
  challenge text primary key check (char_length(challenge) between 16 and 200),
  family_id uuid references public.families(id) on delete cascade,
  expires_at timestamptz not null
);

-- Every change is stamped, however it is made (the app syncs on updated_at).
create or replace function public.tf_touch() returns trigger
language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists feeds_touch on public.feeds;
create trigger feeds_touch before insert or update on public.feeds for each row execute function public.tf_touch();
drop trigger if exists babies_touch on public.babies;
create trigger babies_touch before insert or update on public.babies for each row execute function public.tf_touch();
drop trigger if exists weights_touch on public.weights;
create trigger weights_touch before insert or update on public.weights for each row execute function public.tf_touch();

-- ---------- functions the phones call (through /api/rpc, with the family key) ----------

create or replace function public.tf_check(p_key text) returns uuid
language plpgsql stable set search_path = public as $$
declare fid uuid;
begin
  select id into fid from families where key = p_key;
  if fid is null then
    raise exception 'bad_key' using errcode = 'P0001';
  end if;
  return fid;
end $$;

-- Pages from before anyone could start a feed log ask this first. "No family yet" makes
-- them offer to start one, which is what a visitor without a link can do now.
create or replace function public.tf_status() returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('family', false);
$$;

-- A random salt for hashing addresses, made once.
create or replace function public.tf_salt() returns text
language plpgsql volatile set search_path = public as $$
declare s text;
begin
  insert into tf_settings (k, v) values ('salt', replace(gen_random_uuid()::text, '-', '')) on conflict (k) do nothing;
  select v into s from tf_settings where k = 'salt';
  return s;
end $$;

-- Start a new feed log. The server passes the visitor's address (p_ip), which is only
-- kept as a salted hash for a day: at most 20 new logs an hour from one address, and
-- 500 an hour in all. Logs started over a week ago and never named are cleared away.
drop function if exists public.tf_create_family();
create or replace function public.tf_create_family(p_ip text default null) returns text
language plpgsql volatile set search_path = public as $$
declare k text := replace(gen_random_uuid()::text, '-', '') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
        h text := encode(sha256(convert_to(tf_salt() || coalesce(p_ip, ''), 'UTF8')), 'hex');
begin
  delete from signups where at < now() - interval '1 day';
  if (select count(*) from signups where ip = h and at > now() - interval '1 hour') >= 20
     or (select count(*) from signups where at > now() - interval '1 hour') >= 500 then
    raise exception 'too_many' using errcode = 'P0001';
  end if;
  insert into signups (ip) values (h);
  delete from families f where f.created_at < now() - interval '7 days'
    and not exists (select 1 from babies b where b.family_id = f.id)
    and not exists (select 1 from passkeys p where p.family_id = f.id)
    and not exists (select 1 from push_subs s where s.family_id = f.id);
  insert into families (key) values (k);
  return k;
end $$;

-- Delete a whole feed log, for every phone: babies, feeds, weights, reminders and passkeys.
create or replace function public.tf_delete_family(p_key text) returns void
language plpgsql volatile set search_path = public as $$
begin
  delete from families where id = tf_check(p_key);
end $$;

-- Everything (p_since null), or what changed since the `now` of an earlier sync, with
-- 10 seconds of overlap so a change that was still being saved then is not missed.
create or replace function public.tf_sync(p_key text, p_since timestamptz default null) returns jsonb
language plpgsql stable set search_path = public as $$
declare fid uuid := tf_check(p_key);
begin
  return jsonb_build_object(
    'now', now(),
    'babies', coalesce((
      select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'color', b.color, 'interval', b.interval_min,
        'snooze', b.snooze_until, 'born', b.born, 'order', b.sort))
      from babies b where b.family_id = fid and (p_since is null or b.updated_at > p_since - interval '10 seconds')), '[]'::jsonb),
    'feeds', coalesce((
      select jsonb_agg(jsonb_build_object('id', f.id, 'baby', f.baby, 'start', f.start_ms, 'end', f.end_ms, 'kind', f.kind,
        'side', f.side, 'milk', f.milk, 'ml', f.ml, 'note', f.note, 'tandem', f.tandem, 'deleted', f.deleted))
      from feeds f where f.family_id = fid
        and (case when p_since is null then not f.deleted else f.updated_at > p_since - interval '10 seconds' end)), '[]'::jsonb),
    'weights', coalesce((
      select jsonb_agg(jsonb_build_object('id', w.id, 'baby', w.baby, 'day', w.day, 'g', w.grams, 'deleted', w.deleted))
      from weights w where w.family_id = fid
        and (case when p_since is null then not w.deleted else w.updated_at > p_since - interval '10 seconds' end)), '[]'::jsonb)
  );
end $$;

create or replace function public.tf_put_feed(p_key text, p jsonb) returns void
language plpgsql volatile set search_path = public as $$
declare fid uuid := tf_check(p_key);
        k text := p->>'kind';
begin
  insert into feeds as f (family_id, id, baby, start_ms, end_ms, kind, side, milk, ml, note, tandem, deleted, updated_at)
  values (fid, p->>'id', p->>'baby', (p->>'start')::numeric::bigint, (p->>'end')::numeric::bigint, k,
          case when k = 'breast' then nullif(p->>'side', '') end,
          case when k = 'bottle' then nullif(p->>'milk', '') end,
          case when k = 'bottle' then (p->>'ml')::numeric::int end,
          coalesce(left(p->>'note', 300), ''), nullif(p->>'tandem', ''), false, now())
  on conflict (family_id, id) do update set
    baby = excluded.baby, start_ms = excluded.start_ms, end_ms = excluded.end_ms, kind = excluded.kind,
    side = excluded.side, milk = excluded.milk, note = excluded.note, tandem = excluded.tandem,
    -- a phone from before amounts sends no 'ml': keep what the other phone set
    ml = case when excluded.kind <> 'bottle' then null when p ? 'ml' then excluded.ml else f.ml end,
    deleted = false, updated_at = now();
end $$;

create or replace function public.tf_del_feed(p_key text, p_id text) returns void
language plpgsql volatile set search_path = public as $$
declare fid uuid := tf_check(p_key);
begin
  update feeds set deleted = true, updated_at = now() where family_id = fid and id = p_id;
end $$;

create or replace function public.tf_put_weight(p_key text, p jsonb) returns void
language plpgsql volatile set search_path = public as $$
declare fid uuid := tf_check(p_key);
begin
  insert into weights (family_id, id, baby, day, grams, deleted, updated_at)
  values (fid, p->>'id', p->>'baby', (p->>'day')::date, (p->>'g')::numeric::int, false, now())
  on conflict (family_id, id) do update set
    baby = excluded.baby, day = excluded.day, grams = excluded.grams, deleted = false, updated_at = now();
end $$;

create or replace function public.tf_del_weight(p_key text, p_id text) returns void
language plpgsql volatile set search_path = public as $$
declare fid uuid := tf_check(p_key);
begin
  update weights set deleted = true, updated_at = now() where family_id = fid and id = p_id;
end $$;

create or replace function public.tf_put_baby(p_key text, p jsonb) returns void
language plpgsql volatile set search_path = public as $$
declare fid uuid := tf_check(p_key);
begin
  insert into babies as b (family_id, id, name, color, interval_min, snooze_until, born, sort, updated_at)
  values (fid, p->>'id', coalesce(nullif(left(btrim(p->>'name'), 40), ''), case when p->>'id' = 'b' then 'Twin B' else 'Twin A' end),
          coalesce(p->>'color', '#5b47d6'), coalesce((p->>'interval')::int, 180), (p->>'snooze')::numeric::bigint,
          nullif(p->>'born', ''), coalesce((p->>'order')::int, 0), now())
  on conflict (family_id, id) do update set
    name = case when p ? 'name' and nullif(btrim(p->>'name'), '') is not null then left(btrim(p->>'name'), 40) else b.name end,
    color = case when p ? 'color' then p->>'color' else b.color end,
    interval_min = case when p ? 'interval' then (p->>'interval')::int else b.interval_min end,
    snooze_until = case when p ? 'snooze' then (p->>'snooze')::numeric::bigint else b.snooze_until end,
    born = case when p ? 'born' then nullif(p->>'born', '') else b.born end,
    sort = case when p ? 'order' then (p->>'order')::int else b.sort end,
    updated_at = now();
end $$;

create or replace function public.tf_put_sub(p_key text, p_endpoint text, p_p256dh text, p_auth text) returns void
language plpgsql volatile set search_path = public as $$
declare fid uuid := tf_check(p_key);
begin
  insert into push_subs (endpoint, family_id, p256dh, auth) values (p_endpoint, fid, p_p256dh, p_auth)
  on conflict (endpoint) do update set family_id = excluded.family_id, p256dh = excluded.p256dh, auth = excluded.auth;
end $$;

create or replace function public.tf_del_sub(p_key text, p_endpoint text) returns void
language plpgsql volatile set search_path = public as $$
declare fid uuid := tf_check(p_key);
begin
  delete from push_subs where endpoint = p_endpoint and family_id = fid;
end $$;

-- ---------- functions only the server uses ----------

-- Feeds that have come due since the last run. Each one is returned once:
-- 'due' when the next feed time (or the end of a snooze) arrives,
-- 'over' 30 minutes after it was due, unless snoozed past that.
drop function if exists public.tf_claim_reminders();
create or replace function public.tf_claim_reminders()
returns table (family_id uuid, family_key text, baby text, name text, kind text, due_ms bigint, last_start bigint, last_kind text, last_side text, last_milk text)
language plpgsql volatile set search_path = public as $$
declare now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
begin
  return query
  with last as (
    select distinct on (f.family_id, f.baby) f.family_id, f.baby, f.start_ms, f.end_ms, f.kind, f.side, f.milk
    from feeds f where not f.deleted
    order by f.family_id, f.baby, f.start_ms desc
  ), st as (
    select b.family_id, b.id as baby, b.name, b.sort, l.start_ms, l.kind, l.side, l.milk,
           l.start_ms + b.interval_min::bigint * 60000 as due_at,
           greatest(l.start_ms + b.interval_min::bigint * 60000, coalesce(b.snooze_until, 0)) as alert_at
    from babies b join last l on l.family_id = b.family_id and l.baby = b.id
    where l.end_ms is not null                       -- not while a feed is running
      and l.start_ms > now_ms - 24 * 3600000         -- stop nagging after a day without feeds
  ), cand as (
    select st.*,
           case when now_ms >= st.alert_at then
             case when now_ms >= st.due_at + 1800000 then 'over' else 'due' end
           end as k
    from st
  ), ins as (
    insert into reminders_sent as r (family_id, baby, kind, ref_ms)
    select c.family_id, c.baby, c.k,
           case when c.k = 'due' then c.alert_at else greatest(c.due_at + 1800000, c.alert_at) end
    from cand c where c.k is not null
    on conflict do nothing
    returning r.family_id, r.baby, r.kind
  )
  select i.family_id, fam.key, i.baby, c.name, i.kind, c.due_at, c.start_ms, c.kind, c.side, c.milk
  from ins i join cand c on c.family_id = i.family_id and c.baby = i.baby
  join families fam on fam.id = i.family_id
  order by c.sort, i.baby;

  delete from reminders_sent where sent_at < now() - interval '3 days';
end $$;

-- When the reminders job next has to look at the database, so it can leave it asleep
-- in between: `next` is the earliest reminder not sent yet (ms, or null), and `hot` is
-- true while a baby is due and not being fed (a snooze can arrive at any moment then).
-- Mirrors the rules in tf_claim_reminders.
create or replace function public.tf_next_check() returns jsonb
language plpgsql stable set search_path = public as $$
declare now_ms bigint := (extract(epoch from clock_timestamp()) * 1000)::bigint;
        r jsonb;
begin
  with last as (
    select distinct on (f.family_id, f.baby) f.family_id, f.baby, f.start_ms, f.end_ms
    from feeds f where not f.deleted
    order by f.family_id, f.baby, f.start_ms desc
  ), st as (
    select b.family_id, b.id as baby,
           l.start_ms + b.interval_min::bigint * 60000 as due_at,
           greatest(l.start_ms + b.interval_min::bigint * 60000, coalesce(b.snooze_until, 0)) as alert_at
    from babies b join last l on l.family_id = b.family_id and l.baby = b.id
    where l.end_ms is not null and l.start_ms > now_ms - 24 * 3600000
  ), cand as (
    select st.family_id, st.baby, 'due'::text as kind, st.alert_at as at from st
    where st.alert_at < st.due_at + 1800000 and now_ms < st.due_at + 1800000
    union all
    select st.family_id, st.baby, 'over'::text, greatest(st.due_at + 1800000, st.alert_at) from st
  )
  select jsonb_build_object(
    'next', (select min(c.at) from cand c where not exists (
               select 1 from reminders_sent s
               where s.family_id = c.family_id and s.baby = c.baby and s.kind = c.kind and s.ref_ms = c.at)),
    'hot', exists (select 1 from st where st.due_at <= now_ms)
  ) into r;
  return r;
end $$;

drop function if exists public.tf_family_subs(uuid);
create or replace function public.tf_family_subs(p_family uuid)
returns table (endpoint text, p256dh text, auth text)
language sql stable set search_path = public as $$
  select s.endpoint, s.p256dh, s.auth from push_subs s where s.family_id = p_family;
$$;

drop function if exists public.tf_sub_by_key(text, text);
create or replace function public.tf_sub_by_key(p_key text, p_endpoint text)
returns table (endpoint text, p256dh text, auth text)
language sql stable set search_path = public as $$
  select s.endpoint, s.p256dh, s.auth from push_subs s join families f on f.id = s.family_id
  where f.key = p_key and s.endpoint = p_endpoint;
$$;

create or replace function public.tf_drop_sub(p_endpoint text) returns void
language sql volatile set search_path = public as $$
  delete from push_subs where endpoint = p_endpoint;
$$;

-- ---------- passkeys (only the server's /api/passkey calls these) ----------
-- Adding a passkey needs the family key. Signing in with one gives the key back.

-- Keep a new challenge. With a family key it is for adding a passkey, and the reply has
-- what the phone needs for that: the family's passkey id, a name to show for it (the
-- babies' names), and the passkeys it already has. Without a key it is for signing in.
create or replace function public.tf_pk_begin(p_challenge text, p_key text default null) returns jsonb
language plpgsql volatile set search_path = public as $$
declare fid uuid;
begin
  delete from passkey_challenges where expires_at < now();
  if (select count(*) from passkey_challenges) >= 2000 then
    raise exception 'busy' using errcode = 'P0001';
  end if;
  if p_key is not null then fid := tf_check(p_key); end if;
  insert into passkey_challenges (challenge, family_id, expires_at) values (p_challenge, fid, now() + interval '5 minutes');
  if fid is null then return '{}'::jsonb; end if;
  return (select jsonb_build_object(
    'user', replace(f.passkey_user::text, '-', ''),
    'name', coalesce((select string_agg(b.name, ' and ' order by b.sort, b.id) from babies b where b.family_id = f.id), 'Twin feeds'),
    'exclude', coalesce((select jsonb_agg(p.id order by p.created_at) from passkeys p where p.family_id = f.id), '[]'::jsonb))
    from families f where f.id = fid);
end $$;

-- Use up a challenge. For adding a passkey the family key must match the one it was made
-- with, and its family comes back; for signing in, null comes back.
create or replace function public.tf_pk_take(p_challenge text, p_key text default null) returns uuid
language plpgsql volatile set search_path = public as $$
declare fid uuid; exp timestamptz;
begin
  delete from passkey_challenges where challenge = p_challenge returning family_id, expires_at into fid, exp;
  if exp is null or exp < now() or (p_key is null and fid is not null)
     or (p_key is not null and fid is distinct from tf_check(p_key)) then
    raise exception 'expired' using errcode = 'P0001';
  end if;
  return fid;
end $$;

create or replace function public.tf_pk_save(p_family uuid, p_id text, p_public_key text, p_counter bigint, p_transports text) returns void
language plpgsql volatile set search_path = public as $$
begin
  if (select count(*) from passkeys where family_id = p_family) >= 20 then
    raise exception 'too_many' using errcode = 'P0001';
  end if;
  insert into passkeys (id, family_id, public_key, counter, transports)
  values (p_id, p_family, p_public_key, p_counter, coalesce(p_transports, ''))
  on conflict (id) do nothing;
  if not found then
    raise exception 'exists' using errcode = 'P0001';
  end if;
end $$;

-- Signing in: use up the challenge, then return the passkey and its family's key
-- (null when that feed log has been deleted).
create or replace function public.tf_pk_signin(p_challenge text, p_id text) returns jsonb
language plpgsql volatile set search_path = public as $$
begin
  perform tf_pk_take(p_challenge, null);
  return (select jsonb_build_object('key', f.key, 'public_key', p.public_key, 'counter', p.counter, 'transports', p.transports)
          from passkeys p join families f on f.id = p.family_id where p.id = p_id);
end $$;

create or replace function public.tf_pk_used(p_id text, p_counter bigint) returns void
language sql volatile set search_path = public as $$
  update passkeys set counter = greatest(counter, p_counter), used_at = now() where id = p_id;
$$;
