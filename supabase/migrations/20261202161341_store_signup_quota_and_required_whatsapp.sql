create table private.store_signup_rate (
  bucket timestamptz not null,
  scope text not null,
  attempts integer not null,
  primary key (bucket, scope)
);
alter table private.store_signup_rate enable row level security;
revoke all on private.store_signup_rate from public, anon, authenticated;
grant select, insert, update, delete on private.store_signup_rate to service_role;

create function public.reserve_store_signup(p_email_hash text)
returns boolean language plpgsql security invoker
set search_path = pg_catalog
as $$
declare
  current_bucket timestamptz := date_trunc('hour', now());
  hits integer;
begin
  if p_email_hash is null or p_email_hash !~ '^[a-f0-9]{64}$' then return false; end if;
  delete from private.store_signup_rate where bucket < current_bucket - interval '1 day';
  if exists (select 1 from private.store_signup_rate where bucket=current_bucket and scope=p_email_hash and attempts>=6) then
    return false;
  end if;
  insert into private.store_signup_rate as r values(current_bucket, 'all', 1)
    on conflict (bucket, scope) do update set attempts=r.attempts+1 where r.attempts < 180
    returning attempts into hits;
  if not found then return false; end if;
  insert into private.store_signup_rate as r values(current_bucket, p_email_hash, 1)
    on conflict (bucket, scope) do update set attempts=r.attempts+1 where r.attempts < 6
    returning attempts into hits;
  return found;
end;
$$;
revoke all on function public.reserve_store_signup(text) from public, anon, authenticated;
grant execute on function public.reserve_store_signup(text) to service_role;

create function private.require_new_store_whatsapp() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if new.whatsapp is null or length(btrim(new.whatsapp)) > 24
     or btrim(new.whatsapp) !~ '^\+?[0-9 ().-]+$'
     or length(regexp_replace(new.whatsapp, '[^0-9]', '', 'g')) not between 10 and 15 then
    raise exception 'Registra tu número de WhatsApp con 10 a 15 dígitos.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.require_new_store_whatsapp() from public, anon, authenticated;
create trigger require_new_store_whatsapp before insert on public.store_customer_profiles
for each row execute function private.require_new_store_whatsapp();
