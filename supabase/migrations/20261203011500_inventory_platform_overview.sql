-- The overview returns counts only. Account and client details are requested
-- separately, in fixed-size pages scoped to the authenticated workspace.
create or replace function public.inventory_platform_summary()
returns table(service text, account_count bigint, expired_count bigint, soon_count bigint)
language sql stable security invoker set search_path = pg_catalog
as $function$
  with owner_accounts as (
    select i.service, i.inventory_operational_status as operation_state,
      (i.purchase_date + i.duration * case i.unit when 'months' then interval '1 month'
        when 'years' then interval '1 year' else interval '1 day' end)::date as expires,
      (now() at time zone 'America/Mexico_City')::date as inventory_today
    from public.inventario_cuentas i
    where i.user_id = auth.uid() and public.has_permission('inventory_view')
  )
  select a.service, count(*) as account_count,
    count(*) filter (where a.operation_state <> 'replaced' and a.expires < a.inventory_today),
    count(*) filter (where a.operation_state <> 'replaced'
      and a.expires between a.inventory_today and a.inventory_today + 7)
  from owner_accounts a group by a.service order by account_count desc, a.service;
$function$;

revoke all on function public.inventory_platform_summary() from public, anon;
grant execute on function public.inventory_platform_summary() to authenticated;

create or replace function private.inventory_platform_page(p_service text, p_status text, p_query text, p_page integer)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog
as $function$
declare
  v_user uuid := auth.uid();
  v_can_edit boolean := coalesce(public.has_permission('inventory_edit'), false);
  v_today date := (now() at time zone 'America/Mexico_City')::date;
  v_query text := lower(btrim(coalesce(p_query, '')));
  v_result jsonb;
begin
  if v_user is null or not coalesce(public.has_permission('inventory_view'), false) then
    raise exception 'No tienes permiso para consultar el inventario' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('all','active','soon','expired','suspended','unassigned','reportable')
    or p_page is null or p_page not between 1 and 100000
    or char_length(coalesce(p_service, '')) > 100 or char_length(v_query) > 500 then
    raise exception 'Los filtros o la página de inventario no son válidos' using errcode = '22023';
  end if;
  if p_status = 'reportable' and not v_can_edit then
    raise exception 'No tienes permiso para reportar cuentas' using errcode = '42501';
  end if;

  with scoped as (
    select i.id, i.created_at, i.inventory_operational_status as operation_state,
      (i.purchase_date + i.duration * case i.unit when 'months' then interval '1 month'
        when 'years' then interval '1 year' else interval '1 day' end)::date as expires,
      i.service, i.account_label, i.provider, i.customers
    from public.inventario_cuentas i
    where i.user_id = v_user and (p_service is null or i.service = p_service)
  ), matches as materialized (
    select a.id, a.expires, a.created_at
    from scoped a
    where (
      case p_status
        when 'active' then a.operation_state <> 'replaced' and a.expires > v_today + 7
        when 'soon' then a.operation_state <> 'replaced' and a.expires between v_today and v_today + 7
        when 'expired' then a.operation_state <> 'replaced' and a.expires < v_today
        when 'suspended' then a.operation_state = 'replaced'
        when 'reportable' then a.operation_state = 'available'
        when 'unassigned' then
          not exists (select 1 from jsonb_array_elements_text(
            case when jsonb_typeof(a.customers) = 'array' then a.customers else '[]'::jsonb end
          ) n(name) where nullif(btrim(n.name),'') is not null)
          and not exists (select 1 from public.client_account_assignments ca
            where ca.inventory_account_id = a.id and ca.user_id = v_user
              and ca.assignment_status = 'active' and ca.expires_on >= v_today)
        else true
      end
    ) and (
      v_query = ''
      or position(v_query in lower(concat_ws(' ',a.service,a.account_label,a.provider,a.id::text))) > 0
      or exists (select 1 from jsonb_array_elements_text(
          case when jsonb_typeof(a.customers) = 'array' then a.customers else '[]'::jsonb end
        ) n(name) where position(v_query in lower(n.name)) > 0)
      or exists (select 1 from public.client_account_assignments ca
        join public.clients c on c.id = ca.client_id and c.user_id = v_user
        where ca.inventory_account_id = a.id and ca.user_id = v_user
          and ca.assignment_status = 'active' and ca.expires_on >= v_today
          and position(v_query in lower(c.full_name)) > 0)
      or (v_can_edit and exists (select 1 from private.inventory_account_credentials cr
        where cr.inventory_account_id = a.id and cr.user_id = v_user and
          (position(v_query in lower(cr.username)) > 0 or position(v_query in lower(cr.password)) > 0)))
    )
  ), page_ids as (
    select m.id, m.expires, m.created_at from matches m
    order by case when p_status in ('expired','soon') then m.expires end asc,
      m.created_at desc, m.id
    limit 20 offset ((p_page - 1) * 20)
  ), page_rows as (
    select pg.id,pg.expires,pg.created_at,jsonb_build_object(
      'id',i.id,'user_id',i.user_id,'created_at',i.created_at,'service',i.service,
      'account_label',i.account_label,'provider',i.provider,'purchase_date',i.purchase_date,
      'duration',i.duration,'unit',i.unit,'customers',i.customers,'cost',i.cost,'notes',i.notes,
      'profile_capacity',i.profile_capacity,'inventory_operational_status',i.inventory_operational_status,
      'store_published',i.store_published,'store_title',i.store_title,'store_description',i.store_description,
      'store_public_profile_price',i.store_public_profile_price,
      'store_public_account_price',i.store_public_account_price,
      'store_reseller_profile_price',i.store_reseller_profile_price,
      'store_reseller_account_price',i.store_reseller_account_price,
      'expiration_date',pg.expires,'assigned_client_names',usage.client_names,
      'account_username',case when v_can_edit then coalesce(btrim(cred.username),'') else '' end,
      'account_occupied',i.inventory_operational_status <> 'available' or pg.expires < v_today
        or usage.full_account or usage.profile_count + case when jsonb_typeof(i.customers) = 'array'
          then jsonb_array_length(i.customers) else 0 end >= coalesce(i.profile_capacity,5)
    ) as entry
    from page_ids pg
    join public.inventario_cuentas i on i.id = pg.id and i.user_id = v_user
    left join private.inventory_account_credentials cred
      on v_can_edit and cred.inventory_account_id = i.id and cred.user_id = v_user
    cross join lateral (
      select coalesce(array_agg(distinct c.full_name order by c.full_name)
        filter (where c.id is not null), array[]::text[]) as client_names,
        count(*) filter (where ca.starts_on <= v_today and ca.delivery_type = 'profile') as profile_count,
        coalesce(bool_or(ca.starts_on <= v_today and ca.delivery_type = 'full_account'), false) as full_account
      from public.client_account_assignments ca
      left join public.clients c on c.id = ca.client_id and c.user_id = v_user
      where ca.inventory_account_id = pg.id and ca.user_id = v_user
        and ca.assignment_status = 'active' and ca.expires_on >= v_today
    ) usage
  )
  select jsonb_build_object(
    'total',(select count(*) from matches),
    'accounts',coalesce((select jsonb_agg(r.entry order by
      case when p_status in ('expired','soon') then r.expires end asc, r.created_at desc, r.id)
      from page_rows r),'[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$function$;

revoke all on function private.inventory_platform_page(text,text,text,integer) from public, anon;
grant execute on function private.inventory_platform_page(text,text,text,integer) to authenticated;

create or replace function public.inventory_platform_page(p_service text, p_status text, p_query text, p_page integer)
returns jsonb language sql stable security invoker set search_path = pg_catalog
as $function$
  select private.inventory_platform_page(p_service,p_status,p_query,p_page);
$function$;
revoke all on function public.inventory_platform_page(text,text,text,integer) from public, anon;
grant execute on function public.inventory_platform_page(text,text,text,integer) to authenticated;

notify pgrst, 'reload schema';
