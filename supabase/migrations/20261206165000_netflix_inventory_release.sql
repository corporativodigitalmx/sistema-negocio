-- Renew in inventory only after the owner confirms supplier activation.
-- No backfill: the job consumes explicit confirmations, not all expired rows.
create or replace function private.release_confirmed_netflix_cycle(
  p_account_id uuid, p_owner uuid, p_expected_updated_at timestamptz,
  p_confirmed_start date, p_confirmed_duration integer, p_confirmed_unit text, p_actor uuid
) returns text language plpgsql set search_path = pg_catalog as $$
declare
  local_day date := (statement_timestamp() at time zone 'America/Mexico_City')::date;
  old_row public.inventario_cuentas%rowtype;
  old_end date;
  new_end date;
  ended_ids uuid[];
begin
  select * into old_row from public.inventario_cuentas
  where id = p_account_id and user_id = p_owner for update;
  if not found or p_expected_updated_at is null or
     old_row.updated_at is distinct from p_expected_updated_at then
    return 'stale';
  end if;
  if lower(btrim(old_row.service)) is distinct from 'netflix' or
     old_row.inventory_operational_status is distinct from 'available' then
    return 'ineligible';
  end if;
  old_end := (old_row.purchase_date + old_row.duration * case old_row.unit
    when 'months' then interval '1 month' when 'years' then interval '1 year'
    when 'days' then interval '1 day' end)::date;
  if old_end is null or old_end > local_day then return 'not_due'; end if;
  -- Fixed opt-in window: do not backfill older cycles, even after rollout.
  if old_end < date '2026-12-05' then return 'before_cutoff'; end if;
  if p_confirmed_start is null or p_confirmed_start > local_day or
     p_confirmed_duration is null or p_confirmed_duration not between 1 and 3650 or
     p_confirmed_unit is null or p_confirmed_unit not in ('days','months','years') then
    return 'unconfirmed_cycle';
  end if;
  new_end := (p_confirmed_start + p_confirmed_duration * case p_confirmed_unit
    when 'months' then interval '1 month' when 'years' then interval '1 year'
    when 'days' then interval '1 day' end)::date;
  if new_end <= local_day or new_end <= old_end then return 'unconfirmed_cycle'; end if;
  if old_end = local_day then return 'waiting_last_day'; end if;

  -- Checkout and assignment take the same inventory row lock. Protect the
  -- inclusive last day and future starts, even when inventory expired first.
  -- Client renewal requests also lock their assignment. Check for requests
  -- only once concurrent submissions on the affected rows have finished.
  perform a.id from public.client_account_assignments a
    where a.inventory_account_id = old_row.id and a.assignment_status = 'active'
    order by a.id for update;
  if exists(select 1 from public.client_account_assignments
    where inventory_account_id = old_row.id and assignment_status = 'active'
      and (expires_on is null or expires_on >= local_day))
  then return 'client_still_current'; end if;

  if exists(select 1 from private.store_portal_renewal_requests r
    join public.client_account_assignments a on a.id = r.assignment_id
    where a.inventory_account_id = old_row.id and r.status in ('pending','approved'))
  then return 'client_renewal_open'; end if;

  if not exists(select 1 from private.inventory_account_credentials
    where inventory_account_id = old_row.id and user_id = old_row.user_id)
  then return 'missing_access'; end if;

  with ended as (
    update public.client_account_assignments set assignment_status = 'ended'
    where inventory_account_id = old_row.id and assignment_status = 'active'
    returning id
  ) select coalesce(array_agg(id),array[]::uuid[]) into ended_ids from ended;
  update public.inventario_cuentas set purchase_date = p_confirmed_start,
    duration = p_confirmed_duration, unit = p_confirmed_unit, customers = '[]'::jsonb
    where id = old_row.id;
  insert into private.inventory_account_renewals
    (inventory_account_id,actor_id,previous_cycle,new_cycle,ended_assignment_ids)
    values(old_row.id,p_actor,
      jsonb_build_object('purchase_date',old_row.purchase_date,'duration',old_row.duration,'unit',old_row.unit),
      jsonb_build_object('purchase_date',p_confirmed_start,'duration',p_confirmed_duration,'unit',p_confirmed_unit,
                         'source','confirmed_netflix_cycle'),
      ended_ids);
  return 'renewed';
end $$;
revoke all on function private.release_confirmed_netflix_cycle(uuid,uuid,timestamptz,date,integer,text,uuid)
  from public, anon, authenticated, service_role;

create table if not exists private.netflix_inventory_release_queue (
  inventory_account_id uuid primary key references public.inventario_cuentas(id) on delete cascade,
  owner_id uuid not null,
  confirmed_by uuid not null,
  old_purchase_date date not null,
  duration integer not null,
  unit text not null,
  confirmed_start date not null,
  check_after timestamptz not null default now(),
  state text not null default 'pending' check(state in ('pending','needs_review')),
  reason text not null
);
alter table private.netflix_inventory_release_queue enable row level security;
revoke all on private.netflix_inventory_release_queue from public, anon, authenticated, service_role;
create index if not exists netflix_inventory_release_pending
  on private.netflix_inventory_release_queue(check_after, inventory_account_id) where state = 'pending';

create or replace function private.confirm_netflix_inventory_renewal(
  p_account_id uuid, p_previous_start date, p_duration integer, p_unit text, p_new_start date
) returns text language plpgsql security definer set search_path = pg_catalog as $$
declare
  viewer uuid := auth.uid();
  account public.inventario_cuentas%rowtype;
  previous_confirmation private.netflix_inventory_release_queue%rowtype;
  outcome text;
begin
  if viewer is null or public.has_permission('inventory_edit') is distinct from true then
    raise exception 'No tienes permiso para renovar inventario' using errcode='42501';
  end if;
  select * into account from public.inventario_cuentas
  where id = p_account_id and user_id = viewer for update;
  if not found then raise exception 'La cuenta no existe o no tienes acceso' using errcode='42501'; end if;
  if (account.purchase_date,account.duration,account.unit) is distinct from (p_previous_start,p_duration,p_unit) then
    return 'stale';
  end if;
  select * into previous_confirmation from private.netflix_inventory_release_queue
  where inventory_account_id=account.id;
  if previous_confirmation.state = 'pending' and
    (previous_confirmation.old_purchase_date,previous_confirmation.duration,previous_confirmation.unit)
      is not distinct from (account.purchase_date,account.duration,account.unit) and
    previous_confirmation.confirmed_start is distinct from p_new_start then
    return 'already_queued';
  end if;

  outcome := private.release_confirmed_netflix_cycle(account.id,account.user_id,
    account.updated_at,p_new_start,account.duration,account.unit,viewer);
  if outcome = 'renewed' then
    delete from private.netflix_inventory_release_queue where inventory_account_id=account.id;
  elsif outcome in ('waiting_last_day','client_still_current','client_renewal_open','missing_access') then
    insert into private.netflix_inventory_release_queue
      (inventory_account_id,owner_id,confirmed_by,old_purchase_date,duration,unit,confirmed_start,reason)
    values (account.id,account.user_id,viewer,account.purchase_date,account.duration,account.unit,p_new_start,outcome)
    on conflict (inventory_account_id) do update set
      owner_id=excluded.owner_id, confirmed_by=excluded.confirmed_by,
      old_purchase_date=excluded.old_purchase_date,duration=excluded.duration,unit=excluded.unit,
      confirmed_start=excluded.confirmed_start, reason=excluded.reason, state='pending',check_after=now();
  end if;
  return outcome;
end $$;

create or replace function public.confirm_netflix_inventory_renewal(
  p_account_id uuid, p_previous_start date, p_duration integer, p_unit text, p_new_start date
) returns text language sql set search_path = pg_catalog as $$
 select private.confirm_netflix_inventory_renewal(p_account_id,p_previous_start,p_duration,p_unit,p_new_start);
$$;
revoke all on function private.confirm_netflix_inventory_renewal(uuid,date,integer,text,date)
  from public, anon, authenticated, service_role;
revoke all on function public.confirm_netflix_inventory_renewal(uuid,date,integer,text,date)
  from public, anon, authenticated, service_role;
grant execute on function private.confirm_netflix_inventory_renewal(uuid,date,integer,text,date) to authenticated;
grant execute on function public.confirm_netflix_inventory_renewal(uuid,date,integer,text,date) to authenticated;

create or replace function private.process_netflix_inventory_release_queue()
returns integer language plpgsql set search_path = pg_catalog as $$
declare
  job_id uuid;
  account public.inventario_cuentas%rowtype;
  job private.netflix_inventory_release_queue%rowtype;
  outcome text;
  processed integer := 0;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('gestion-netflix-inventory-release',0)) then return 0; end if;
  for job_id in select inventory_account_id from private.netflix_inventory_release_queue
    where state='pending' and check_after<=now()
    order by check_after,inventory_account_id limit 30
  loop
    begin
      -- The inventory row always locks first, also on manual confirmation.
      select * into account from public.inventario_cuentas where id=job_id for update skip locked;
      if not found then continue; end if;
      select * into job from private.netflix_inventory_release_queue
      where inventory_account_id=job_id and state='pending' for update;
      if not found then continue; end if;
      if (account.user_id,account.purchase_date,account.duration,account.unit)
        is distinct from (job.owner_id,job.old_purchase_date,job.duration,job.unit) then
        outcome := 'stale';
      else
        outcome := private.release_confirmed_netflix_cycle(job_id,job.owner_id,account.updated_at,
          job.confirmed_start,job.duration,job.unit,job.confirmed_by);
      end if;
      if outcome = 'renewed' then
        delete from private.netflix_inventory_release_queue where inventory_account_id=job_id;
        processed := processed+1;
      else
        update private.netflix_inventory_release_queue set reason=outcome,
          state=case when outcome in ('waiting_last_day','client_still_current','client_renewal_open','missing_access')
                   then 'pending' else 'needs_review' end,
          check_after=now()+interval '10 minutes' where inventory_account_id=job_id;
      end if;
    exception when others then
      raise warning 'Netflix inventory release deferred: %', sqlstate;
      update private.netflix_inventory_release_queue set check_after=now()+interval '30 minutes'
        where inventory_account_id=job_id and state='pending';
    end;
  end loop;
  return processed;
end $$;
revoke all on function private.process_netflix_inventory_release_queue()
  from public, anon, authenticated, service_role;

-- Existing pg_cron extension, runs independently of the page being open.
select cron.schedule('gestion-netflix-inventory-release', '*/5 * * * *',
  'select private.process_netflix_inventory_release_queue();');

create or replace function private.get_or_cancel_netflix_inventory_release(p_account_id uuid,p_cancel boolean)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare
  viewer uuid := auth.uid();
  job private.netflix_inventory_release_queue%rowtype;
begin
  if viewer is null or public.has_permission('inventory_edit') is distinct from true then
    raise exception 'No tienes permiso para renovar inventario' using errcode='42501';
  end if;
  if p_cancel then
    perform 1 from public.inventario_cuentas where id=p_account_id and user_id=viewer for update;
    if not found then return null; end if;
    delete from private.netflix_inventory_release_queue where inventory_account_id=p_account_id and owner_id=viewer
      returning * into job;
  else
    select q.* into job from private.netflix_inventory_release_queue q
      join public.inventario_cuentas a on a.id=q.inventory_account_id and a.user_id=viewer
      where q.inventory_account_id=p_account_id and q.owner_id=viewer;
  end if;
  if job.inventory_account_id is null then return null; end if;
  return jsonb_build_object('state',job.state,'reason',job.reason,'starts_on',job.confirmed_start);
end $$;

create or replace function public.get_or_cancel_netflix_inventory_release(p_account_id uuid,p_cancel boolean)
returns jsonb language sql set search_path = pg_catalog as $$
 select private.get_or_cancel_netflix_inventory_release(p_account_id,p_cancel);
$$;

revoke all on function private.get_or_cancel_netflix_inventory_release(uuid,boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.get_or_cancel_netflix_inventory_release(uuid,boolean)
  from public, anon, authenticated, service_role;
grant execute on function private.get_or_cancel_netflix_inventory_release(uuid,boolean) to authenticated;
grant execute on function public.get_or_cancel_netflix_inventory_release(uuid,boolean) to authenticated;
