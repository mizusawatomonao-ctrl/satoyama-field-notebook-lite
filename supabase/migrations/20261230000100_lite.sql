create schema lite;
revoke all on schema lite from public, anon, authenticated;

create table lite.events (
  id uuid primary key default gen_random_uuid(),
  invite uuid not null unique default gen_random_uuid() check (invite <> id),
  host uuid not null references auth.users(id),
  title text not null check (char_length(title) between 1 and 100 and btrim(title) <> '')
);

create table lite.members (
  event_id uuid not null references lite.events(id),
  actor uuid not null references auth.users(id),
  active boolean not null default true,
  primary key (event_id, actor)
);

create table lite.notes (
  id uuid primary key,
  author uuid not null references auth.users(id),
  version integer not null check (version > 0),
  field text not null check (char_length(field) between 1 and 100 and btrim(field) <> ''),
  observed_at timestamptz not null,
  place text not null check (char_length(place) <= 150),
  name text not null check (char_length(name) <= 150),
  memo text not null check (char_length(memo) <= 2000),
  event_id uuid references lite.events(id),
  image uuid
);

create index notes_by_author on lite.notes(author, observed_at desc);
create index notes_by_event on lite.notes(event_id, observed_at desc);
create index notes_by_image on lite.notes((image::text || '.jpg'));

-- A committed null version is a permanent cancellation of this operation.
create table lite.receipts (
  actor uuid not null references auth.users(id),
  op uuid not null,
  body jsonb not null,
  version integer check (version > 0),
  primary key (actor, op)
);

alter table lite.events enable row level security;
alter table lite.members enable row level security;
alter table lite.notes enable row level security;
alter table lite.receipts enable row level security;
revoke all on all tables in schema lite from public, anon, authenticated;

create function lite.actor() returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if not exists (
    select 1 from auth.sessions s
    where s.id = (auth.jwt() ->> 'session_id')::uuid
      and s.user_id = uid
      and (s.not_after is null or s.not_after > now())
  ) then
    raise exception 'Session required' using errcode = '42501';
  end if;
  return uid;
end;
$$;

create function public.create_event(title text) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := lite.actor();
  eid uuid;
begin
  insert into lite.events(host, title) values (uid, $1) returning id into eid;
  insert into lite.members(event_id, actor) values (eid, uid);
  return eid;
end;
$$;

create function public.join_event(eid uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := lite.actor();
  joined_id uuid;
begin
  -- The update consumes this invitation once, even under concurrent requests.
  -- A duplicate or revoked membership raises and rolls back the rotation.
  update lite.events set invite = gen_random_uuid()
    where invite = $1 returning id into joined_id;
  if not found then
    raise exception 'Invitation unavailable';
  end if;
  insert into lite.members(event_id, actor) values (joined_id, uid)
    on conflict do nothing;
  if not found then
    raise exception 'Invitation unavailable';
  end if;
end;
$$;

create function public.revoke_member(eid uuid, member uuid) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := lite.actor();
begin
  update lite.members m set active = false
    where m.event_id = $1 and m.actor = $2 and m.actor <> uid
      and exists (select 1 from lite.events e where e.id = $1 and e.host = uid);
  if not found then
    raise exception 'Member unavailable';
  end if;
end;
$$;

create function public.my_events() returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := lite.actor();
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id, 'title', e.title, 'host', e.host = uid,
      'invite', case when e.host = uid then e.invite end,
      'members', case when e.host = uid then array(
        select m.actor from lite.members m
        where m.event_id = e.id and m.active and m.actor <> uid order by m.actor
      ) else array[]::uuid[] end
    ) order by e.title, e.id), '[]'::jsonb)
    from lite.events e
    join lite.members me on me.event_id = e.id and me.actor = uid and me.active
  );
end;
$$;

create function lite.process_note(payload jsonb, resolving boolean) returns jsonb
language plpgsql set search_path = '' set timezone = 'UTC'
as $$
declare
  uid uuid := lite.actor();
  keys constant text[] := array['op','id','expected','field','at','place','name','memo','event','image'];
  operation_id uuid;
  note_id uuid;
  expected_version integer;
  stamp timestamptz;
  eid uuid;
  photo uuid;
  prior lite.receipts%rowtype;
  saved_version integer;
begin
  if jsonb_typeof(payload) is distinct from 'object' then
    raise exception 'Note object required';
  end if;
  if not (payload ?& keys) or payload - keys <> '{}'::jsonb
    or jsonb_typeof(payload->'op') <> 'string'
    or jsonb_typeof(payload->'id') <> 'string'
    or jsonb_typeof(payload->'expected') <> 'number'
    or jsonb_typeof(payload->'field') <> 'string'
    or jsonb_typeof(payload->'at') <> 'string'
    or jsonb_typeof(payload->'place') <> 'string'
    or jsonb_typeof(payload->'name') <> 'string'
    or jsonb_typeof(payload->'memo') <> 'string'
    or jsonb_typeof(payload->'event') not in ('string','null')
    or jsonb_typeof(payload->'image') not in ('string','null')
  then
    raise exception 'Invalid note fields';
  end if;
  operation_id := (payload->>'op')::uuid;
  note_id := (payload->>'id')::uuid;
  expected_version := (payload->>'expected')::integer;
  eid := (payload->>'event')::uuid;
  photo := (payload->>'image')::uuid;
  if expected_version < 0 or char_length(payload->>'field') > 100
    or btrim(payload->>'field') = '' or char_length(payload->>'place') > 150
    or char_length(payload->>'name') > 150 or char_length(payload->>'memo') > 2000
    or (payload->>'at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,9})?)?(Z|[+-][0-9]{2}:[0-9]{2})?$'
  then
    raise exception 'Invalid note values';
  end if;
  stamp := (payload->>'at')::timestamptz;

  -- The unique insert waits for any competing apply or resolve transaction.
  -- A failed write rolls back its receipt and a successful one commits both.
  insert into lite.receipts(actor, op, body) values (uid, operation_id, payload)
    on conflict do nothing;
  if not found then
    select * into strict prior from lite.receipts where actor = uid and op = operation_id;
    if prior.body <> payload then
      raise exception 'Operation payload mismatch';
    end if;
    if prior.version is not null then
      return jsonb_build_object('state', 'done', 'version', prior.version);
    end if;
    if not resolving then
      raise exception 'Operation cancelled';
    end if;
  end if;
  if resolving then
    return jsonb_build_object('state', 'absent');
  end if;

  if eid is not null then
    perform 1 from lite.members
      where event_id = eid and actor = uid and active for share;
    if not found then
      raise exception 'Membership required';
    end if;
  end if;
  if photo is not null and not exists (
    select 1 from storage.objects o where o.bucket_id = 'views'
      and o.name = photo::text || '.jpg' and o.owner_id = uid::text
  ) then
    raise exception 'Image unavailable';
  end if;

  if expected_version = 0 then
    insert into lite.notes(id, author, version, field, observed_at, place, name, memo, event_id, image)
      values (note_id, uid, 1, payload->>'field', stamp, payload->>'place',
              payload->>'name', payload->>'memo', eid, photo)
      on conflict do nothing returning version into saved_version;
  else
    update lite.notes n set version = n.version + 1, field = payload->>'field',
      observed_at = stamp, place = payload->>'place', name = payload->>'name',
      memo = payload->>'memo', image = photo
      where n.id = note_id and n.author = uid and n.version = expected_version
        and n.event_id is not distinct from eid
      returning n.version into saved_version;
  end if;
  if saved_version is null then
    raise exception 'Note conflict';
  end if;
  update lite.receipts set version = saved_version where actor = uid and op = operation_id;
  return jsonb_build_object('state', 'done', 'version', saved_version);
end;
$$;

create function public.apply_note(payload jsonb) returns jsonb
language sql security definer set search_path = ''
as $$ select lite.process_note($1, false) $$;

create function public.resolve_note(payload jsonb) returns jsonb
language sql security definer set search_path = ''
as $$ select lite.process_note($1, true) $$;

create function public.my_notes() returns jsonb
language plpgsql stable security definer set search_path = '' set timezone = 'UTC'
as $$
declare
  uid uuid := lite.actor();
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', n.id, 'version', n.version, 'field', n.field, 'at', n.observed_at,
      'place', n.place, 'name', n.name, 'memo', n.memo, 'event', n.event_id, 'image', n.image
    ) order by n.observed_at desc, n.id), '[]'::jsonb)
    from lite.notes n where n.author = uid
  );
end;
$$;

create function public.event_notes(eid uuid) returns jsonb
language plpgsql stable security definer set search_path = '' set timezone = 'UTC'
as $$
declare
  uid uuid := lite.actor();
begin
  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', n.id, 'version', n.version, 'field', n.field, 'at', n.observed_at,
      'name', n.name, 'event', n.event_id, 'image', n.image
    ) order by n.observed_at desc, n.id), '[]'::jsonb)
    from lite.notes n
    join lite.members me on me.event_id = n.event_id and me.actor = uid and me.active
    where n.event_id = eid
  );
end;
$$;

insert into storage.buckets(id, name, public, allowed_mime_types)
values ('views', 'views', false, array['image/jpeg']);

-- Resolve the Storage helper at request time. Older installations fail closed.
create function lite.view_access(action text, object_name text, storage_owner text) returns boolean
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := lite.actor();
begin
  if storage.allow_only_operation(action) is not true then
    return false;
  end if;
  if storage_owner = uid::text then
    return true;
  end if;
  return action = 'object.get_authenticated' and exists (
    select 1 from lite.notes n
    join lite.members me on me.event_id = n.event_id and me.actor = uid and me.active
    where n.image::text || '.jpg' = object_name and n.author::text = storage_owner
  );
exception when undefined_function then
  return false;
end;
$$;

revoke all on all functions in schema lite from public, anon, authenticated;
grant execute on function lite.view_access(text, text, text) to authenticated;

create policy views_insert on storage.objects for insert to authenticated
with check (
  bucket_id = 'views'
  and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$'
  and lite.view_access('object.upload', name, owner_id)
);

create policy views_download on storage.objects for select to authenticated
using (
  bucket_id = 'views'
  and lite.view_access('object.get_authenticated', name, owner_id)
);

revoke all on function
  public.create_event(text), public.join_event(uuid), public.revoke_member(uuid, uuid),
  public.my_events(), public.apply_note(jsonb), public.resolve_note(jsonb),
  public.my_notes(), public.event_notes(uuid)
from public, anon, authenticated;

grant execute on function
  public.create_event(text), public.join_event(uuid), public.revoke_member(uuid, uuid),
  public.my_events(), public.apply_note(jsonb), public.resolve_note(jsonb),
  public.my_notes(), public.event_notes(uuid)
to authenticated;
