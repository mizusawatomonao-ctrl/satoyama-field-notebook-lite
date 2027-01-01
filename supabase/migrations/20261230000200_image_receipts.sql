-- Serialize a storage insert against a lost-response inquiry.
-- No object bytes or credentials are stored in the receipt.
create table lite.image_claims (
  actor uuid not null references auth.users(id),
  object_name text not null,
  accepted boolean not null,
  primary key(actor, object_name)
);
alter table lite.image_claims enable row level security;
revoke all on lite.image_claims from public, anon, authenticated;

create function lite.claim_image(object_name text) returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  uid uuid := lite.actor();
  allowed boolean;
begin
  insert into lite.image_claims as c values (uid,$1,true)
    on conflict on constraint image_claims_pkey do update set accepted = c.accepted
    returning c.accepted into allowed;
  return allowed;
end;
$$;
revoke all on function lite.claim_image(text) from public, anon, authenticated;
grant execute on function lite.claim_image(text) to authenticated;

alter policy views_insert on storage.objects
with check (
  bucket_id = 'views'
  and name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}[.]jpg$'
  and lite.view_access('object.upload', name, owner_id)
  and lite.claim_image(name)
);

create function public.resolve_image(photo uuid) returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  uid uuid := lite.actor();
  filename text := photo::text || '.jpg';
  exists_now boolean;
  accepted_now boolean;
begin
  select exists(select 1 from storage.objects o where o.bucket_id='views'
      and o.owner_id=uid::text and o.name=filename) into exists_now;
  insert into lite.image_claims as c values(uid,filename,exists_now)
    on conflict on constraint image_claims_pkey do update set accepted = c.accepted
    returning c.accepted into accepted_now;
  if accepted_now then return 'received'; end if;
  return 'absent';
end;
$$;
revoke all on function public.resolve_image(uuid) from public, anon, authenticated;
grant execute on function public.resolve_image(uuid) to authenticated;

-- Within a host's notebook each meeting has a distinct title.
create unique index unique_host_title on lite.events(host,title);
create or replace function public.create_event(title text) returns uuid
language plpgsql security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  uid uuid := lite.actor();
  eid uuid;
begin
  insert into lite.events as e(host,title) values(uid,$1)
    on conflict (host,title) do nothing returning id into eid;
  if eid is null then
    select e.id into strict eid from lite.events e where e.host=uid and e.title=$1;
  else
    insert into lite.members(event_id,actor) values(eid,uid);
  end if;
  return eid;
end;
$$;
