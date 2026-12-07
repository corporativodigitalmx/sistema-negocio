-- Price and publish only the explicitly selected, fully unassigned accounts.
create function private.admin_publish_store_batch(
  p_service text, p_codes text[],
  p_public_profile numeric, p_reseller_profile numeric,
  p_public_account numeric, p_reseller_account numeric
) returns integer
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare
  v_actor uuid := auth.uid();
  v_day date := (now() at time zone 'America/Mexico_City')::date;
  v_service text := btrim(coalesce(p_service, ''));
  v_size integer := cardinality(p_codes);
  v_ids uuid[];
  v_count integer;
begin
  if v_actor is null or not public.is_superadmin() then
    raise exception 'Solo administración puede publicar inventario' using errcode = '42501';
  end if;
  if char_length(v_service) not between 1 and 100 or v_size is null or v_size not between 1 and 10
    or array_ndims(p_codes) <> 1
    or exists (select 1 from unnest(p_codes) c(code) where code is null or code !~ '^[A-Z0-9]{1,10}-[A-Z0-9]{8}$')
    or v_size <> (select count(distinct code) from unnest(p_codes) c(code)) then
    raise exception 'Indica de 1 a 10 códigos de cuenta distintos y válidos';
  end if;
  if exists (
    select 1 from unnest(array[p_public_profile, p_reseller_profile, p_public_account, p_reseller_account]) p(price)
    where price is null or price not between 0.01 and 9999999999.99 or price <> round(price, 2)
  ) or p_reseller_profile >= p_public_profile or p_reseller_account >= p_public_account then
    raise exception 'Introduce cuatro precios válidos; los de distribuidor deben ser menores que los de cliente';
  end if;

  select array_agg(locked.id)
    into v_ids
  from (
    select i.id, i.account_label
    from public.inventario_cuentas i
    where i.user_id = v_actor and i.service = v_service and i.account_label = any(p_codes)
    order by i.id
    for update
  ) locked
  having count(*) = v_size and count(distinct locked.account_label) = v_size;

  if v_ids is null then
    raise exception 'No se pudo identificar cada código de forma única en esta plataforma';
  end if;

  -- Recheck live stock after acquiring row locks; refuse the whole batch if any row is not eligible.
  select count(*) into v_count
  from private.store_inventory_stock(v_actor, v_day, false, true, v_service, null) s
  where s.inventory_id = any(v_ids)
    and not s.published and s.full_account_available and s.available_profiles > 0;
  if v_count <> v_size then
    raise exception 'Al menos una cuenta ya está publicada o no está completamente disponible. No se cambió ninguna.';
  end if;

  update public.inventario_cuentas i
    set store_public_profile_price = p_public_profile,
        store_reseller_profile_price = p_reseller_profile,
        store_public_account_price = p_public_account,
        store_reseller_account_price = p_reseller_account,
        store_published = true,
        updated_at = now()
    where i.id = any(v_ids) and i.user_id = v_actor and i.service = v_service and not i.store_published;
  get diagnostics v_count = row_count;
  if v_count <> v_size then
    raise exception 'Cambió el inventario antes de publicar. No se cambió ninguna cuenta.';
  end if;
  return v_count;
end
$function$;

create function public.admin_publish_store_batch(
  p_service text, p_codes text[],
  p_public_profile numeric, p_reseller_profile numeric,
  p_public_account numeric, p_reseller_account numeric
) returns integer
language sql
security invoker
set search_path = 'pg_catalog'
as $function$
  select private.admin_publish_store_batch(p_service, p_codes, p_public_profile, p_reseller_profile, p_public_account, p_reseller_account);
$function$;

revoke all on function private.admin_publish_store_batch(text,text[],numeric,numeric,numeric,numeric) from public, anon, authenticated;
revoke all on function public.admin_publish_store_batch(text,text[],numeric,numeric,numeric,numeric) from public, anon, authenticated;
grant execute on function private.admin_publish_store_batch(text,text[],numeric,numeric,numeric,numeric) to authenticated;
grant execute on function public.admin_publish_store_batch(text,text[],numeric,numeric,numeric,numeric) to authenticated;
