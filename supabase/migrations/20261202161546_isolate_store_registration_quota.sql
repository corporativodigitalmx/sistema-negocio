create schema store_registration;
revoke all on schema store_registration from public, anon, authenticated;
grant usage on schema store_registration to service_role;
alter table private.store_signup_rate set schema store_registration;
create or replace function public.reserve_store_signup(p_email_hash text)
returns boolean language plpgsql security invoker
set search_path = pg_catalog
as $$
declare
  current_bucket timestamptz := date_trunc('hour', now());
  hits integer;
begin
  if p_email_hash is null or p_email_hash !~ '^[a-f0-9]{64}$' then return false; end if;
  delete from store_registration.store_signup_rate where bucket < current_bucket - interval '1 day';
  if exists (select 1 from store_registration.store_signup_rate where bucket=current_bucket and scope=p_email_hash and attempts>=6) then
    return false;
  end if;
  insert into store_registration.store_signup_rate as r values(current_bucket, 'all', 1)
    on conflict (bucket, scope) do update set attempts=r.attempts+1 where r.attempts < 180
    returning attempts into hits;
  if not found then return false; end if;
  insert into store_registration.store_signup_rate as r values(current_bucket, p_email_hash, 1)
    on conflict (bucket, scope) do update set attempts=r.attempts+1 where r.attempts < 6
    returning attempts into hits;
  return found;
end;
$$;
