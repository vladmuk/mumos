-- Twin feeds: the database for one family, on Neon Postgres (or any Postgres 13+).
--
-- You never need to run this by hand: the app applies it by itself the first time it
-- talks to the database, and again whenever this file changes (see api/_db.js).
-- After editing it, run `npm run schema` to regenerate api/_schema.js.
--
-- The app only reaches these tables through the tf_* functions below. The ones the
-- phones use all need the family's secret key (the one in the family link).

create table if not exists public.families (
  id uuid primary key default gen_random_uuid(),
  key text not null unique,
  created_at timestamptz not null default now()
);
-- One family per install.
create unique index if not exists families_only_one on public.families ((true));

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

create or replace function public.tf_status() returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('family', exists (select 1 from families));
$$;

create or replace function public.tf_create_family() returns text
language plpgsql volatile set search_path = public as $$
declare k text := replace(gen_random_uuid()::text, '-', '') || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8);
begin
  if exists (select 1 from families) then
    raise exception 'family_exists' using errcode = 'P0001';
  end if;
  insert into families(key) values (k);
  return k;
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
        'side', f.side, 'milk', f.milk, 'note', f.note, 'tandem', f.tandem, 'deleted', f.deleted))
      from feeds f where f.family_id = fid
        and (case when p_since is null then not f.deleted else f.updated_at > p_since - interval '10 seconds' end)), '[]'::jsonb)
  );
end $$;

create or replace function public.tf_put_feed(p_key text, p jsonb) returns void
language plpgsql volatile set search_path = public as $$
declare fid uuid := tf_check(p_key);
        k text := p->>'kind';
begin
  insert into feeds as f (family_id, id, baby, start_ms, end_ms, kind, side, milk, note, tandem, deleted, updated_at)
  values (fid, p->>'id', p->>'baby', (p->>'start')::numeric::bigint, (p->>'end')::numeric::bigint, k,
          case when k = 'breast' then nullif(p->>'side', '') end,
          case when k = 'bottle' then nullif(p->>'milk', '') end,
          coalesce(left(p->>'note', 300), ''), nullif(p->>'tandem', ''), false, now())
  on conflict (family_id, id) do update set
    baby = excluded.baby, start_ms = excluded.start_ms, end_ms = excluded.end_ms, kind = excluded.kind,
    side = excluded.side, milk = excluded.milk, note = excluded.note, tandem = excluded.tandem,
    deleted = false, updated_at = now();
end $$;

create or replace function public.tf_del_feed(p_key text, p_id text) returns void
language plpgsql volatile set search_path = public as $$
declare fid uuid := tf_check(p_key);
begin
  update feeds set deleted = true, updated_at = now() where family_id = fid and id = p_id;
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
