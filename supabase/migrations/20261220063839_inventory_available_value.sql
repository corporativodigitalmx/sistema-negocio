-- Valuation uses the same availability rules as the store, including
-- sellable inventory that has not been published yet.
create or replace function private.inventory_available_value()
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog
as $function$
declare
  v_owner uuid := auth.uid();
  v_day date := (now() at time zone 'America/Mexico_City')::date;
  v_result jsonb;
begin
  if v_owner is null or not coalesce(public.has_permission('inventory_view'), false) then
    raise exception 'No tienes permiso para consultar el inventario' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'invested_mxn', case when count(*) = 0 then 0::numeric else
      round(sum(case when s.full_account_available then i.cost
        else i.cost * s.available_profiles / nullif(s.profile_capacity, 0) end), 2)
      end,
    'missing_cost_accounts', count(*) filter (where i.cost is null)
  )
  into v_result
  from private.store_inventory_stock(v_owner, v_day, false, true) s
  join public.inventario_cuentas i on i.id = s.inventory_id and i.user_id = v_owner
  where s.full_account_available or s.available_profiles > 0;

  return v_result;
end;
$function$;

revoke all on function private.inventory_available_value() from public, anon, authenticated;
grant execute on function private.inventory_available_value() to authenticated;

create or replace function public.inventory_available_value()
returns jsonb
language sql
stable
security invoker
set search_path = pg_catalog
as $function$ select private.inventory_available_value(); $function$;

revoke all on function public.inventory_available_value() from public, anon, authenticated;
grant execute on function public.inventory_available_value() to authenticated;
