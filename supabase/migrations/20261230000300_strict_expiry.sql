-- The API gateway can accept a token for a short interval after its exp.
-- Enforce the actual deadline for every RPC and both Storage policies.
create or replace function lite.actor() returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  claims jsonb := auth.jwt();
begin
  if jsonb_typeof(claims -> 'exp') is distinct from 'number'
    or (claims ->> 'exp')::numeric <= extract(epoch from statement_timestamp())
  then
    raise exception 'Token expired or missing' using errcode = '42501';
  end if;
  if not exists (
    select 1 from auth.sessions s
    where s.id = (claims ->> 'session_id')::uuid
      and s.user_id = uid
      and (s.not_after is null or s.not_after > statement_timestamp())
  ) then
    raise exception 'Session required' using errcode = '42501';
  end if;
  return uid;
end;
$$;

-- Exercise the boundary without creating a user or changing the clock.
-- A future deadline must still reach the independent session check.
do $$
declare
  before_claims text := current_setting('request.jwt.claims', true);
  instant numeric := extract(epoch from statement_timestamp());
  sample numeric;
  expected text;
begin
  foreach sample in array array[null::numeric, instant - 1, instant, instant + 1]
  loop
    expected := case when sample > instant then 'Session required'
                     else 'Token expired or missing' end;
    perform set_config('request.jwt.claims', jsonb_build_object('exp', sample)::text, true);
    begin
      perform lite.actor();
      raise exception 'Invalid claims were accepted';
    exception when insufficient_privilege then
      if sqlerrm <> expected then
        raise exception 'Unexpected session boundary behavior';
      end if;
    end;
  end loop;
  perform set_config('request.jwt.claims', coalesce(before_claims, '{}'), true);
end;
$$;
