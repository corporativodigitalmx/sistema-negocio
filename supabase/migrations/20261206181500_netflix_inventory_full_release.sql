-- Full release is an explicit, single-account confirmation, not a change
-- to already queued authorizations or to the automatic job.
create or replace function private.release_confirmed_netflix_cycle_mode(
  p_account_id uuid, p_owner uuid, p_expected_updated_at timestamptz,
  p_confirmed_start date, p_confirmed_duration integer, p_confirmed_unit text, p_actor uuid, p_release_all boolean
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
  if p_release_all is distinct from true and old_end = local_day then return 'waiting_last_day'; end if;

  -- Checkout and assignment take the same inventory row lock. Protect the
  -- inclusive last day and future starts, even when inventory expired first.
  -- Client renewal requests also lock their assignment. Check for requests
  -- only once concurrent submissions on the affected rows have finished.
  perform a.id from public.client_account_assignments a
    where a.inventory_account_id = old_row.id and a.assignment_status = 'active'
    order by a.id for update;
  if p_release_all is distinct from true and exists(select 1 from public.client_account_assignments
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
                         'source',case when p_release_all is true then 'confirmed_netflix_full_release' else 'confirmed_netflix_cycle' end),
      ended_ids);
  return 'renewed';
end $$;
revoke all on function private.release_confirmed_netflix_cycle_mode(uuid,uuid,timestamptz,date,integer,text,uuid,boolean)
  from public, anon, authenticated, service_role;

create or replace function private.release_confirmed_netflix_cycle(
  p_account_id uuid, p_owner uuid, p_expected_updated_at timestamptz,
  p_confirmed_start date, p_confirmed_duration integer, p_confirmed_unit text, p_actor uuid
) returns text language sql set search_path=pg_catalog as $$
  select private.release_confirmed_netflix_cycle_mode(p_account_id,p_owner,p_expected_updated_at,
    p_confirmed_start,p_confirmed_duration,p_confirmed_unit,p_actor,false);
$$;
revoke all on function private.release_confirmed_netflix_cycle(uuid,uuid,timestamptz,date,integer,text,uuid)
  from public, anon, authenticated, service_role;

create or replace function private.confirm_netflix_inventory_full_release(
  p_account_id uuid, p_previous_start date, p_duration integer, p_unit text,
  p_new_start date, p_acknowledge_active_clients boolean
) returns text language plpgsql security definer set search_path=pg_catalog as $$
declare
  viewer uuid := auth.uid();
  account public.inventario_cuentas%rowtype;
  outcome text;
begin
  if viewer is null or public.has_permission('inventory_edit') is distinct from true then
    raise exception 'No tienes permiso para renovar inventario' using errcode='42501';
  end if;
  if p_acknowledge_active_clients is distinct from true then return 'acknowledgment_required'; end if;
  select * into account from public.inventario_cuentas where id=p_account_id and user_id=viewer for update;
  if not found then raise exception 'La cuenta no existe o no tienes acceso' using errcode='42501'; end if;
  if (account.purchase_date,account.duration,account.unit) is distinct from (p_previous_start,p_duration,p_unit) then
    return 'stale';
  end if;
  outcome := private.release_confirmed_netflix_cycle_mode(account.id,account.user_id,
    account.updated_at,p_new_start,account.duration,account.unit,viewer,true);
  if outcome = 'renewed' then
    delete from private.netflix_inventory_release_queue where inventory_account_id=account.id;
  end if;
  return outcome;
end $$;

create or replace function public.confirm_netflix_inventory_full_release(
  p_account_id uuid, p_previous_start date, p_duration integer, p_unit text,
  p_new_start date, p_acknowledge_active_clients boolean
) returns text language sql set search_path=pg_catalog as $$
  select private.confirm_netflix_inventory_full_release(p_account_id,p_previous_start,p_duration,p_unit,
    p_new_start,p_acknowledge_active_clients);
$$;
revoke all on function private.confirm_netflix_inventory_full_release(uuid,date,integer,text,date,boolean)
  from public, anon, authenticated, service_role;
revoke all on function public.confirm_netflix_inventory_full_release(uuid,date,integer,text,date,boolean)
  from public, anon, authenticated, service_role;
grant execute on function private.confirm_netflix_inventory_full_release(uuid,date,integer,text,date,boolean) to authenticated;
grant execute on function public.confirm_netflix_inventory_full_release(uuid,date,integer,text,date,boolean) to authenticated;
