-- Let administration publish current sellable stock before setting a price.
-- Checkout still rejects a product without a positive price.

create or replace function private.guard_store_inventory_admin_fields()
returns trigger
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare
  v_protected_change boolean;
begin
  if tg_op = 'INSERT' then
    v_protected_change := new.store_published
      or new.store_public_profile_price is not null
      or new.store_reseller_profile_price is not null
      or new.store_public_account_price is not null
      or new.store_reseller_account_price is not null;
  else
    v_protected_change := new.store_published is distinct from old.store_published
      or new.store_public_profile_price is distinct from old.store_public_profile_price
      or new.store_reseller_profile_price is distinct from old.store_reseller_profile_price
      or new.store_public_account_price is distinct from old.store_public_account_price
      or new.store_reseller_account_price is distinct from old.store_reseller_account_price;
  end if;

  if v_protected_change and (auth.uid() is null or not public.is_superadmin()) then
    raise exception 'Solo administración puede publicar inventario o cambiar sus precios'
      using errcode = '42501';
  end if;
  return new;
end
$function$;
revoke all on function private.guard_store_inventory_admin_fields() from public, anon, authenticated;
drop trigger if exists guard_store_inventory_admin_fields on public.inventario_cuentas;
create trigger guard_store_inventory_admin_fields
  before insert or update on public.inventario_cuentas
  for each row execute function private.guard_store_inventory_admin_fields();

create or replace function private.audit_store_inventory_base_prices()
returns trigger
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare
  v_actor uuid := auth.uid();
begin
  if v_actor is null then return null; end if;
  insert into private.store_portal_audit(actor_id, action, details)
  select v_actor, 'store_base_prices_changed',
    jsonb_build_object('service', changed.service, 'fields', to_jsonb(changed.fields),
      'inventory_count', changed.inventory_count)
  from (
    select diff.service, array_agg(distinct diff.field order by diff.field) as fields,
      count(distinct diff.inventory_id)::integer as inventory_count
    from (
      select n.id as inventory_id, n.service, fields.field
      from new_rows n
      join old_rows o using (id)
      cross join lateral unnest(array_remove(array[
        case when n.store_public_profile_price is distinct from o.store_public_profile_price then 'public_profile' end,
        case when n.store_reseller_profile_price is distinct from o.store_reseller_profile_price then 'reseller_profile' end,
        case when n.store_public_account_price is distinct from o.store_public_account_price then 'public_account' end,
        case when n.store_reseller_account_price is distinct from o.store_reseller_account_price then 'reseller_account' end
      ], null)) as fields(field)
    ) diff
    group by diff.service
  ) changed;
  return null;
end
$function$;
revoke all on function private.audit_store_inventory_base_prices() from public, anon, authenticated;
drop trigger if exists store_portal_inventory_base_prices_audit on public.inventario_cuentas;
create trigger store_portal_inventory_base_prices_audit
  after update on public.inventario_cuentas
  referencing old table as old_rows new table as new_rows
  for each statement execute function private.audit_store_inventory_base_prices();

-- Allow $0/$0 as an explicit pause for both buyer levels, while keeping a
-- strict reseller discount whenever either level has a positive price.
alter table public.inventario_cuentas
  drop constraint if exists inventario_cuentas_store_reseller_discount_check;
alter table public.inventario_cuentas
  add constraint inventario_cuentas_store_reseller_discount_check check (
    (store_reseller_profile_price is null or store_public_profile_price is null
      or store_reseller_profile_price < store_public_profile_price
      or (store_reseller_profile_price = 0 and store_public_profile_price = 0)) and
    (store_reseller_account_price is null or store_public_account_price is null
      or store_reseller_account_price < store_public_account_price
      or (store_reseller_account_price = 0 and store_public_account_price = 0))
  );

create or replace function private.admin_get_store_inventory_management()
returns table (
  service text,
  store_title text,
  published_accounts integer,
  unpublished_accounts integer,
  unpublished_profiles integer,
  unpublished_full_accounts integer,
  published_profiles integer,
  published_full_accounts integer,
  public_profile_price numeric,
  public_profile_price_mixed boolean,
  reseller_profile_price numeric,
  reseller_profile_price_mixed boolean,
  public_account_price numeric,
  public_account_price_mixed boolean,
  reseller_account_price numeric,
  reseller_account_price_mixed boolean
)
language plpgsql
stable
security definer
set search_path = 'pg_catalog'
as $function$
begin
  if auth.uid() is null or not public.is_superadmin() then
    raise exception 'Solo administración puede consultar el inventario de la tienda'
      using errcode = '42501';
  end if;

  return query
  with inventory as (
    select i.service, i.store_title, i.store_published,
      i.store_public_profile_price, i.store_reseller_profile_price,
      i.store_public_account_price, i.store_reseller_account_price
    from public.inventario_cuentas i
    where i.user_id = auth.uid()
  ), base as (
    select i.service,
      coalesce(max(nullif(btrim(i.store_title), '')), i.service) as store_title,
      (count(*) filter (where i.store_published))::integer as published_accounts,
      (count(*) filter (where not i.store_published))::integer as unpublished_accounts,
      min(i.store_public_profile_price) as public_profile_min,
      max(i.store_public_profile_price) as public_profile_max,
      bool_or(i.store_public_profile_price is null) as public_profile_has_null,
      bool_or(i.store_public_profile_price is not null) as public_profile_has_value,
      min(i.store_reseller_profile_price) as reseller_profile_min,
      max(i.store_reseller_profile_price) as reseller_profile_max,
      bool_or(i.store_reseller_profile_price is null) as reseller_profile_has_null,
      bool_or(i.store_reseller_profile_price is not null) as reseller_profile_has_value,
      min(i.store_public_account_price) as public_account_min,
      max(i.store_public_account_price) as public_account_max,
      bool_or(i.store_public_account_price is null) as public_account_has_null,
      bool_or(i.store_public_account_price is not null) as public_account_has_value,
      min(i.store_reseller_account_price) as reseller_account_min,
      max(i.store_reseller_account_price) as reseller_account_max,
      bool_or(i.store_reseller_account_price is null) as reseller_account_has_null,
      bool_or(i.store_reseller_account_price is not null) as reseller_account_has_value
    from inventory i
    group by i.service
  ), stock as (
    select s.service, s.available_profiles, s.full_account_available, s.published
    from private.store_inventory_stock(
      auth.uid(), (now() at time zone 'America/Mexico_City')::date,
      false, true, null, null
    ) s
  ), availability as (
    select s.service,
      coalesce(sum(s.available_profiles) filter (where not s.published), 0)::integer as unpublished_profiles,
      count(*) filter (where not s.published and s.full_account_available)::integer as unpublished_full_accounts,
      coalesce(sum(s.available_profiles) filter (where s.published), 0)::integer as published_profiles,
      count(*) filter (where s.published and s.full_account_available)::integer as published_full_accounts
    from stock s
    group by s.service
  )
  select b.service, b.store_title, b.published_accounts, b.unpublished_accounts,
    coalesce(a.unpublished_profiles, 0), coalesce(a.unpublished_full_accounts, 0),
    coalesce(a.published_profiles, 0), coalesce(a.published_full_accounts, 0),
    case when b.public_profile_min is not distinct from b.public_profile_max
      and not (b.public_profile_has_null and b.public_profile_has_value) then b.public_profile_min end,
    (b.public_profile_min is distinct from b.public_profile_max
      or (b.public_profile_has_null and b.public_profile_has_value)),
    case when b.reseller_profile_min is not distinct from b.reseller_profile_max
      and not (b.reseller_profile_has_null and b.reseller_profile_has_value) then b.reseller_profile_min end,
    (b.reseller_profile_min is distinct from b.reseller_profile_max
      or (b.reseller_profile_has_null and b.reseller_profile_has_value)),
    case when b.public_account_min is not distinct from b.public_account_max
      and not (b.public_account_has_null and b.public_account_has_value) then b.public_account_min end,
    (b.public_account_min is distinct from b.public_account_max
      or (b.public_account_has_null and b.public_account_has_value)),
    case when b.reseller_account_min is not distinct from b.reseller_account_max
      and not (b.reseller_account_has_null and b.reseller_account_has_value) then b.reseller_account_min end,
    (b.reseller_account_min is distinct from b.reseller_account_max
      or (b.reseller_account_has_null and b.reseller_account_has_value))
  from base b
  left join availability a on a.service = b.service
  order by b.service;
end
$function$;
revoke all on function private.admin_get_store_inventory_management() from public, anon;
grant execute on function private.admin_get_store_inventory_management() to authenticated;

create or replace function public.admin_get_store_inventory_management()
returns table (
  service text,
  store_title text,
  published_accounts integer,
  unpublished_accounts integer,
  unpublished_profiles integer,
  unpublished_full_accounts integer,
  published_profiles integer,
  published_full_accounts integer,
  public_profile_price numeric,
  public_profile_price_mixed boolean,
  reseller_profile_price numeric,
  reseller_profile_price_mixed boolean,
  public_account_price numeric,
  public_account_price_mixed boolean,
  reseller_account_price numeric,
  reseller_account_price_mixed boolean
)
language sql
stable
set search_path = 'pg_catalog'
as $function$ select * from private.admin_get_store_inventory_management(); $function$;
revoke all on function public.admin_get_store_inventory_management() from public, anon;
grant execute on function public.admin_get_store_inventory_management() to authenticated;

create or replace function private.admin_set_store_inventory(p_service text, p_publish boolean)
returns integer
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare
  v_count integer;
  v_service text := btrim(coalesce(p_service, ''));
begin
  if auth.uid() is null or not public.is_superadmin() then
    raise exception 'Solo administración puede publicar inventario' using errcode = '42501';
  end if;
  if p_publish is null or char_length(v_service) not between 1 and 100 then
    raise exception 'Selecciona una plataforma válida';
  end if;

  if p_publish then
    update public.inventario_cuentas i
      set store_published = true, updated_at = now()
      from private.store_inventory_stock(
        auth.uid(), (now() at time zone 'America/Mexico_City')::date,
        false, true, v_service, null
      ) s
      where i.id = s.inventory_id and i.user_id = auth.uid()
        and i.service = v_service and not i.store_published
        and (s.available_profiles > 0 or s.full_account_available);
  else
    update public.inventario_cuentas i
      set store_published = false, updated_at = now()
      where i.user_id = auth.uid() and i.service = v_service and i.store_published;
  end if;

  get diagnostics v_count = row_count;
  return v_count;
end
$function$;
revoke all on function private.admin_set_store_inventory(text, boolean) from public, anon;
grant execute on function private.admin_set_store_inventory(text, boolean) to authenticated;

create or replace function private.admin_set_store_base_prices(p_service text, p_prices jsonb)
returns integer
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare
  v_service text := btrim(coalesce(p_service, ''));
  v_entry record;
  v_price numeric;
  v_count integer;
  v_allowed_keys text[] := array['public_profile', 'reseller_profile', 'public_account', 'reseller_account'];
begin
  if auth.uid() is null or not public.is_superadmin() then
    raise exception 'Solo administración puede cambiar los precios base' using errcode = '42501';
  end if;
  if char_length(v_service) not between 1 and 100 then
    raise exception 'Selecciona una plataforma válida';
  end if;
  if p_prices is null or jsonb_typeof(p_prices) <> 'object' or p_prices = '{}'::jsonb
    or p_prices - v_allowed_keys <> '{}'::jsonb then
    raise exception 'Indica al menos un precio válido';
  end if;

  for v_entry in select key, value from jsonb_each(p_prices) loop
    if jsonb_typeof(v_entry.value) not in ('number', 'null') then
      raise exception 'Los precios deben ser números o null';
    end if;
    if jsonb_typeof(v_entry.value) = 'null' then continue; end if;
    begin
      v_price := (v_entry.value #>> '{}')::numeric;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'El precio de % no es válido', v_entry.key;
    end;
    if v_price < 0 or v_price > 9999999999.99 or v_price <> round(v_price, 2) then
      raise exception 'Cada precio debe ser de $0 a $9,999,999,999.99 con hasta dos decimales';
    end if;
  end loop;

  if exists (
    select 1 from public.inventario_cuentas i
    where i.user_id = auth.uid() and i.service = v_service
      and (case when p_prices ? 'reseller_profile' then (p_prices->>'reseller_profile')::numeric else i.store_reseller_profile_price end) is not null
      and (case when p_prices ? 'public_profile' then (p_prices->>'public_profile')::numeric else i.store_public_profile_price end) is not null
      and (case when p_prices ? 'reseller_profile' then (p_prices->>'reseller_profile')::numeric else i.store_reseller_profile_price end)
        >= (case when p_prices ? 'public_profile' then (p_prices->>'public_profile')::numeric else i.store_public_profile_price end)
  ) or exists (
    select 1 from public.inventario_cuentas i
    where i.user_id = auth.uid() and i.service = v_service
      and (case when p_prices ? 'reseller_account' then (p_prices->>'reseller_account')::numeric else i.store_reseller_account_price end) is not null
      and (case when p_prices ? 'public_account' then (p_prices->>'public_account')::numeric else i.store_public_account_price end) is not null
      and (case when p_prices ? 'reseller_account' then (p_prices->>'reseller_account')::numeric else i.store_reseller_account_price end)
        >= (case when p_prices ? 'public_account' then (p_prices->>'public_account')::numeric else i.store_public_account_price end)
  ) then
    raise exception 'El precio de distribuidor debe ser menor que el precio público';
  end if;

  update public.inventario_cuentas i set
    store_public_profile_price = case when p_prices ? 'public_profile' then (p_prices->>'public_profile')::numeric else i.store_public_profile_price end,
    store_reseller_profile_price = case when p_prices ? 'reseller_profile' then (p_prices->>'reseller_profile')::numeric else i.store_reseller_profile_price end,
    store_public_account_price = case when p_prices ? 'public_account' then (p_prices->>'public_account')::numeric else i.store_public_account_price end,
    store_reseller_account_price = case when p_prices ? 'reseller_account' then (p_prices->>'reseller_account')::numeric else i.store_reseller_account_price end,
    updated_at = now()
  where i.user_id = auth.uid() and i.service = v_service;
  get diagnostics v_count = row_count;
  if v_count = 0 then raise exception 'No encontramos cuentas propias de esa plataforma'; end if;
  return v_count;
end
$function$;
revoke all on function private.admin_set_store_base_prices(text, jsonb) from public, anon;
grant execute on function private.admin_set_store_base_prices(text, jsonb) to authenticated;

create or replace function public.admin_set_store_base_prices(p_service text, p_prices jsonb)
returns integer
language sql
set search_path = 'pg_catalog'
as $function$ select private.admin_set_store_base_prices(p_service, p_prices); $function$;
revoke all on function public.admin_set_store_base_prices(text, jsonb) from public, anon;
grant execute on function public.admin_set_store_base_prices(text, jsonb) to authenticated;

-- A zero price is an unpublished price for sales. Keep availability visible,
-- but make the catalog return NULL so every existing checkout path rejects it.
create or replace function private._store_catalog_rows(p_reseller boolean)
returns table (
  item_id uuid,
  service text,
  store_title text,
  store_description text,
  profile_capacity integer,
  available_profiles integer,
  full_account_available boolean,
  profile_price numeric,
  account_price numeric,
  available_full_accounts integer
)
language sql
stable
security definer
set search_path = 'pg_catalog'
as $function$
  with owner as (
    select coalesce(
      (select c.user_id from public.clients c
       join public.user_access u on u.user_id = c.user_id and u.role = 'superadmin'
       where c.auth_user_id = auth.uid() order by c.created_at, c.id limit 1),
      (select u.user_id from public.user_access u where u.role = 'superadmin' order by u.created_at, u.user_id limit 1)
    ) as id
  ), stock as (
    select s.* from owner o
    cross join lateral private.store_inventory_stock(
      o.id, (now() at time zone 'America/Mexico_City')::date, p_reseller
    ) s
  ), prices as (
    select s.service,
      min(s.profile_price) filter (where s.available_profiles > 0) as profile_price,
      min(s.account_price) filter (where s.full_account_available) as account_price
    from stock s group by s.service
  )
  select null::uuid, s.service,
    coalesce(max(nullif(btrim(s.store_title), '')), s.service),
    coalesce(max(nullif(btrim(s.store_description), '')), 'Servicio digital disponible para entrega.'),
    max(s.profile_capacity),
    coalesce(sum(s.available_profiles) filter (where s.profile_price is not distinct from p.profile_price), 0)::integer,
    count(*) filter (where s.full_account_available and s.account_price is not distinct from p.account_price) > 0,
    case when p.profile_price > 0 then p.profile_price end,
    case when p.account_price > 0 then p.account_price end,
    count(*) filter (where s.full_account_available and s.account_price is not distinct from p.account_price)::integer
  from stock s
  join prices p on p.service = s.service
  group by s.service, p.profile_price, p.account_price;
$function$;
revoke all on function private._store_catalog_rows(boolean) from public, anon, authenticated;

