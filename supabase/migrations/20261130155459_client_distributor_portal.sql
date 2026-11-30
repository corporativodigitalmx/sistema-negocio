-- Secure, additive customer and distributor portal extensions.
-- Existing published inventory remains the sole source for automatic fulfillment.

create table if not exists private.store_portal_customer_prices (
  customer_user_id uuid not null references public.store_customer_profiles(user_id) on delete cascade,
  service text not null check (char_length(btrim(service)) between 1 and 100),
  delivery_type text not null check (delivery_type in ('profile', 'full_account')),
  price numeric(12,2) not null check (price >= 0),
  updated_by uuid not null references auth.users(id),
  updated_at timestamptz not null default now(),
  primary key (customer_user_id, service, delivery_type)
);

create table if not exists private.store_portal_batch_purchases (
  request_id uuid primary key,
  customer_user_id uuid not null references public.store_customer_profiles(user_id) on delete cascade,
  payload jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);

create table if not exists private.store_portal_renewal_requests (
  id uuid primary key,
  customer_user_id uuid not null references public.store_customer_profiles(user_id) on delete cascade,
  assignment_id uuid not null references public.client_account_assignments(id) on delete restrict,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'completed')),
  notes text not null default '' check (char_length(notes) <= 1000),
  response text not null default '' check (char_length(response) <= 4000),
  reviewed_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists store_portal_one_open_renewal_per_assignment
  on private.store_portal_renewal_requests (assignment_id)
  where status in ('pending', 'approved');
create index if not exists store_portal_renewals_customer_created
  on private.store_portal_renewal_requests (customer_user_id, created_at desc);

create table if not exists private.store_portal_audit (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references auth.users(id),
  customer_user_id uuid references public.store_customer_profiles(user_id) on delete set null,
  action text not null check (char_length(action) between 1 and 80),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists store_portal_audit_created on private.store_portal_audit (created_at desc);

create table if not exists private.store_portal_credit_allowlist (
  customer_user_id uuid primary key references public.store_customer_profiles(user_id) on delete cascade,
  authorized_by uuid not null references auth.users(id),
  authorized_at timestamptz not null default now()
);

-- The existing internal Genderson client has no portal identity. Seed its
-- canonical row only when the name resolves to exactly one unlinked client.
create table if not exists private.store_portal_genderson_identity (
  internal_client_id uuid primary key references public.clients(id) on delete restrict,
  customer_user_id uuid unique references public.store_customer_profiles(user_id) on delete set null,
  verified_by uuid references auth.users(id),
  verified_at timestamptz
);
do $seed_genderson$
declare v_matches integer;
begin
  select count(*) into v_matches from public.clients c
    where lower(btrim(coalesce(c.full_name, ''))) = 'genderson' and c.auth_user_id is null;
  if v_matches = 1 then
    insert into private.store_portal_genderson_identity(internal_client_id)
      select c.id from public.clients c
      where lower(btrim(coalesce(c.full_name, ''))) = 'genderson' and c.auth_user_id is null
      on conflict (internal_client_id) do nothing;
  end if;
end
$seed_genderson$;

-- Customer type is assigned only by administration. Auth metadata is user
-- editable and must never grant reseller pricing.
create or replace function public.create_user_access_for_auth_user()
returns trigger
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
begin
  if exists (select 1 from public.store_customer_profiles where user_id = new.id)
     or new.raw_user_meta_data ->> 'buyer_type' = 'store_customer' then
    insert into public.store_customer_profiles(user_id, full_name, email, whatsapp, tier)
    values (new.id, coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), 'Cliente'),
      lower(coalesce(new.email, '')), coalesce(new.raw_user_meta_data ->> 'whatsapp', ''), 'consumer')
    on conflict (user_id) do update set full_name = excluded.full_name,
      email = excluded.email, whatsapp = excluded.whatsapp;
    update public.clients set full_name = coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), 'Cliente'),
      email = lower(coalesce(new.email, '')), phone = coalesce(new.raw_user_meta_data ->> 'whatsapp', ''), updated_at = now()
      where auth_user_id = new.id;
    if not found then
      insert into public.clients(user_id, auth_user_id, full_name, email, phone, notes)
      select ua.user_id, new.id, coalesce(nullif(trim(new.raw_user_meta_data ->> 'full_name'), ''), 'Cliente'),
        lower(coalesce(new.email, '')), coalesce(new.raw_user_meta_data ->> 'whatsapp', ''),
        'Cliente registrado desde la tienda en línea'
      from public.user_access ua where ua.role = 'superadmin' order by ua.created_at limit 1;
    end if;
    return new;
  end if;
  insert into public.user_access (user_id, email, full_name)
  values (new.id, lower(coalesce(new.email, '')), coalesce(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (user_id) do update set email = excluded.email,
    full_name = case when excluded.full_name = '' then public.user_access.full_name else excluded.full_name end,
    updated_at = now();
  return new;
end
$function$;

alter table private.store_portal_customer_prices enable row level security;
alter table private.store_portal_batch_purchases enable row level security;
alter table private.store_portal_renewal_requests enable row level security;
alter table private.store_portal_audit enable row level security;
alter table private.store_portal_credit_allowlist enable row level security;
alter table private.store_portal_genderson_identity enable row level security;
revoke all on private.store_portal_customer_prices, private.store_portal_batch_purchases,
  private.store_portal_renewal_requests, private.store_portal_audit,
  private.store_portal_credit_allowlist, private.store_portal_genderson_identity
  from public, anon, authenticated;

create or replace function private.audit_store_wallet_entry()
returns trigger
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare v_actor uuid := coalesce(new.created_by, auth.uid());
begin
  if v_actor is not null then
    insert into private.store_portal_audit(actor_id, customer_user_id, action, details)
      values (v_actor, new.customer_user_id, 'wallet_entry_recorded',
        jsonb_build_object('entry_id', new.id, 'kind', new.kind, 'amount', new.amount, 'sale_id', new.sale_id));
  end if;
  return new;
end
$function$;
revoke all on function private.audit_store_wallet_entry() from public, anon, authenticated;
drop trigger if exists store_portal_wallet_entry_audit on private.store_wallet_entries;
create trigger store_portal_wallet_entry_audit after insert on private.store_wallet_entries
  for each row execute function private.audit_store_wallet_entry();

create or replace function private.audit_store_wallet_request_resolution()
returns trigger
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare v_actor uuid := coalesce(new.resolved_by, auth.uid());
begin
  if new.status is distinct from old.status and v_actor is not null then
    insert into private.store_portal_audit(actor_id, customer_user_id, action, details)
      values (v_actor, new.customer_user_id, 'wallet_request_resolved',
        jsonb_build_object('request_id', new.id, 'kind', new.kind, 'amount', new.amount, 'status', new.status));
  end if;
  return new;
end
$function$;
revoke all on function private.audit_store_wallet_request_resolution() from public, anon, authenticated;
drop trigger if exists store_portal_wallet_request_audit on private.store_wallet_requests;
create trigger store_portal_wallet_request_audit after update of status on private.store_wallet_requests
  for each row execute function private.audit_store_wallet_request_resolution();

create or replace function private.audit_store_support_ticket_update()
returns trigger
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare v_actor uuid := auth.uid(); v_report_id uuid;
begin
  if (new.status is distinct from old.status or new.response is distinct from old.response) and v_actor is not null then
    select r.id into v_report_id from private.store_account_reports r where r.ticket_id = new.id limit 1;
    if v_report_id is not null then
      insert into private.store_portal_audit(actor_id, customer_user_id, action, details)
        select v_actor, r.customer_user_id, 'warranty_report_updated',
          jsonb_build_object('report_id', r.id, 'status', new.status)
        from private.store_account_reports r where r.id = v_report_id;
    end if;
  end if;
  return new;
end
$function$;
revoke all on function private.audit_store_support_ticket_update() from public, anon, authenticated;
drop trigger if exists store_portal_support_ticket_audit on public.support_tickets;
create trigger store_portal_support_ticket_audit after update of status, response on public.support_tickets
  for each row execute function private.audit_store_support_ticket_update();

create or replace function private.audit_store_inventory_publication()
returns trigger
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare v_actor uuid := auth.uid();
begin
  if new.store_published is distinct from old.store_published and v_actor is not null then
    insert into private.store_portal_audit(actor_id, action, details)
      values (v_actor, 'store_inventory_publication_changed',
        jsonb_build_object('inventory_id', new.id, 'service', new.service, 'published', new.store_published));
  end if;
  return new;
end
$function$;
revoke all on function private.audit_store_inventory_publication() from public, anon, authenticated;
drop trigger if exists store_portal_inventory_publication_audit on public.inventario_cuentas;
create trigger store_portal_inventory_publication_audit after update of store_published on public.inventario_cuentas
  for each row execute function private.audit_store_inventory_publication();

-- Custom customer prices are reflected in both the displayed catalog and the
-- locked stock re-check used by the existing atomic checkout.
create or replace function private.store_inventory_stock(
  p_owner uuid,
  p_day date,
  p_reseller boolean,
  p_include_unpublished boolean default false,
  p_service text default null,
  p_inventory_id uuid default null
)
returns table (
  inventory_id uuid, service text, store_title text, store_description text,
  profile_capacity integer, available_profiles integer, full_account_available boolean,
  profile_price numeric, account_price numeric, free_slots integer[],
  purchase_date date, created_at timestamptz, published boolean
)
language sql
stable
set search_path = 'pg_catalog'
as $function$
  select i.id, i.service, i.store_title, i.store_description, i.profile_capacity,
    case when used.full_account then 0
      else least(greatest(i.profile_capacity - used.occupied, 0), cardinality(slots.free)) end,
    used.occupied = 0,
    coalesce(customer_profile.price,
      case when p_reseller then i.store_reseller_profile_price else i.store_public_profile_price end),
    coalesce(customer_account.price,
      case when p_reseller then i.store_reseller_account_price else i.store_public_account_price end),
    slots.free, i.purchase_date, i.created_at, i.store_published
  from public.inventario_cuentas i
  join private.inventory_account_credentials c on c.inventory_account_id = i.id
  left join private.store_portal_customer_prices customer_profile
    on customer_profile.customer_user_id = auth.uid()
    and customer_profile.service = i.service
    and customer_profile.delivery_type = 'profile'
  left join private.store_portal_customer_prices customer_account
    on customer_account.customer_user_id = auth.uid()
    and customer_account.service = i.service
    and customer_account.delivery_type = 'full_account'
  cross join lateral (
    select count(*)::integer as occupied,
      coalesce(bool_or(a.delivery_type = 'full_account'), false) as full_account,
      array_agg(lower(btrim(a.profile_name))) as names
    from public.client_account_assignments a
    where a.inventory_account_id = i.id
      and a.assignment_status = 'active'
      and a.starts_on <= p_day + public.client_delivery_duration_days(i.service)
      and a.expires_on >= p_day
  ) used
  cross join lateral (
    select array(
      select g.slot
      from generate_series(1, i.profile_capacity) g(slot)
      where not coalesce(('perfil ' || g.slot) = any(used.names), false)
      order by g.slot
    ) free
  ) slots
  where i.user_id = p_owner
    and (p_include_unpublished or i.store_published)
    and (p_service is null or i.service = p_service)
    and (p_inventory_id is null or i.id = p_inventory_id)
    and i.inventory_operational_status = 'available'
    and i.purchase_date <= p_day
    and (i.purchase_date + i.duration * case i.unit
      when 'months' then interval '1 month'
      when 'years' then interval '1 year'
      else interval '1 day' end)::date >= p_day
    and btrim(c.username) <> ''
    and btrim(c.password) <> ''
    and case when jsonb_typeof(i.customers) = 'array' then jsonb_array_length(i.customers) else 0 end = 0
$function$;
revoke all on function private.store_inventory_stock(uuid, date, boolean, boolean, text, uuid) from public, anon, authenticated;

create or replace function private.update_store_profile(p_full_name text, p_whatsapp text)
returns jsonb
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare
  v_user uuid := auth.uid();
  v_name text := btrim(coalesce(p_full_name, ''));
  v_whatsapp text := btrim(coalesce(p_whatsapp, ''));
begin
  if v_user is null then raise exception 'Inicia sesión para editar tu perfil' using errcode = '42501'; end if;
  if char_length(v_name) not between 2 and 120 then raise exception 'El nombre debe tener entre 2 y 120 caracteres'; end if;
  if char_length(v_whatsapp) not between 8 and 24 then raise exception 'Escribe un WhatsApp válido'; end if;
  update public.store_customer_profiles
    set full_name = v_name, whatsapp = v_whatsapp
    where user_id = v_user;
  if not found then raise exception 'No se encontró tu perfil de tienda'; end if;
  update public.clients
    set full_name = v_name, phone = v_whatsapp, updated_at = now()
    where auth_user_id = v_user;
  insert into private.store_portal_audit(actor_id, customer_user_id, action, details)
    values (v_user, v_user, 'customer_profile_changed',
      jsonb_build_object('full_name', v_name, 'whatsapp', v_whatsapp));
  return jsonb_build_object('full_name', v_name, 'whatsapp', v_whatsapp);
end
$function$;
revoke all on function private.update_store_profile(text, text) from public, anon;
grant execute on function private.update_store_profile(text, text) to authenticated;

create or replace function public.update_store_profile(p_full_name text, p_whatsapp text)
returns jsonb
language sql
set search_path = 'pg_catalog'
as $function$ select private.update_store_profile(p_full_name, p_whatsapp); $function$;
revoke all on function public.update_store_profile(text, text) from public, anon;
grant execute on function public.update_store_profile(text, text) to authenticated;

create or replace function private.admin_get_store_portal_customers()
returns jsonb
language plpgsql
stable
security definer
set search_path = 'pg_catalog'
as $function$
begin
  if auth.uid() is null or not public.is_superadmin() then
    raise exception 'Solo administración puede consultar clientes del portal' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(r) order by r.created_at desc, r.user_id)
    from (
      select p.user_id, p.full_name, coalesce(u.email, p.email) as email,
        p.whatsapp, p.tier, p.created_at, u.email_confirmed_at is not null as email_confirmed,
        coalesce(w.balance, 0) as balance,
        coalesce(w.credit_limit, 0) as credit_limit,
        private.store_credit_debt(p.user_id) as credit_used,
        coalesce(w.credit_enabled, false) as credit_enabled,
        exists(select 1 from private.store_portal_genderson_identity x
          where x.customer_user_id = p.user_id and x.verified_by is not null) as genderson_verified,
        exists(select 1 from private.store_portal_credit_allowlist x where x.customer_user_id = p.user_id) as credit_exception,
        stats.purchase_count,
        stats.sales_total
      from public.store_customer_profiles p
      join auth.users u on u.id = p.user_id
      left join private.store_wallet_accounts w on w.customer_user_id = p.user_id
      left join lateral (
        select count(distinct s.id)::integer as purchase_count,
          coalesce(sum(s.amount), 0)::numeric(12,2) as sales_total
        from public.clients c
        join public.sales s on s.client_id = c.id and s.status <> 'cancelled'
        where c.auth_user_id = p.user_id
      ) stats on true
    ) r
  ), '[]'::jsonb);
end
$function$;
revoke all on function private.admin_get_store_portal_customers() from public, anon;
grant execute on function private.admin_get_store_portal_customers() to authenticated;

create or replace function public.admin_get_store_portal_customers()
returns jsonb
language sql
stable
set search_path = 'pg_catalog'
as $function$ select private.admin_get_store_portal_customers(); $function$;
revoke all on function public.admin_get_store_portal_customers() from public, anon;
grant execute on function public.admin_get_store_portal_customers() to authenticated;

create or replace function private.admin_update_store_customer_tier(p_customer_user_id uuid, p_tier text)
returns jsonb
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare v_previous text;
begin
  if auth.uid() is null or not public.is_superadmin() then
    raise exception 'Solo administración puede cambiar el nivel de precio' using errcode = '42501';
  end if;
  if p_tier not in ('consumer', 'reseller') then raise exception 'El nivel seleccionado no es válido'; end if;
  insert into private.store_wallet_accounts(customer_user_id) values (p_customer_user_id) on conflict do nothing;
  perform 1 from private.store_wallet_accounts where customer_user_id = p_customer_user_id for update;
  select tier into v_previous from public.store_customer_profiles where user_id = p_customer_user_id for update;
  if not found then raise exception 'No se encontró el cliente del portal'; end if;
  update public.store_customer_profiles set tier = p_tier where user_id = p_customer_user_id;
  insert into private.store_portal_audit(actor_id, customer_user_id, action, details)
    values (auth.uid(), p_customer_user_id, 'customer_tier_changed',
      jsonb_build_object('from', v_previous, 'to', p_tier));
  return jsonb_build_object('customer_user_id', p_customer_user_id, 'tier', p_tier);
end
$function$;
revoke all on function private.admin_update_store_customer_tier(uuid, text) from public, anon;
grant execute on function private.admin_update_store_customer_tier(uuid, text) to authenticated;

create or replace function public.admin_update_store_customer_tier(p_customer_user_id uuid, p_tier text)
returns jsonb
language sql
set search_path = 'pg_catalog'
as $function$ select private.admin_update_store_customer_tier(p_customer_user_id, p_tier); $function$;
revoke all on function public.admin_update_store_customer_tier(uuid, text) from public, anon;
grant execute on function public.admin_update_store_customer_tier(uuid, text) to authenticated;

create or replace function private.admin_get_store_customer_prices(p_customer_user_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = 'pg_catalog'
as $function$
begin
  if auth.uid() is null or not public.is_superadmin() then
    raise exception 'Solo administración puede consultar precios personalizados' using errcode = '42501';
  end if;
  if not exists(select 1 from public.store_customer_profiles where user_id = p_customer_user_id) then
    raise exception 'No se encontró el cliente del portal';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object('service', service, 'delivery_type', delivery_type,
      'price', price, 'updated_at', updated_at) order by service, delivery_type)
    from private.store_portal_customer_prices where customer_user_id = p_customer_user_id
  ), '[]'::jsonb);
end
$function$;
revoke all on function private.admin_get_store_customer_prices(uuid) from public, anon;
grant execute on function private.admin_get_store_customer_prices(uuid) to authenticated;

create or replace function public.admin_get_store_customer_prices(p_customer_user_id uuid)
returns jsonb
language sql
stable
set search_path = 'pg_catalog'
as $function$ select private.admin_get_store_customer_prices(p_customer_user_id); $function$;
revoke all on function public.admin_get_store_customer_prices(uuid) from public, anon;
grant execute on function public.admin_get_store_customer_prices(uuid) to authenticated;

create or replace function private.admin_set_store_customer_price(
  p_customer_user_id uuid, p_service text, p_delivery_type text, p_price numeric
)
returns jsonb
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare v_service text := btrim(coalesce(p_service, '')); v_previous numeric;
begin
  if auth.uid() is null or not public.is_superadmin() then
    raise exception 'Solo administración puede cambiar precios personalizados' using errcode = '42501';
  end if;
  if char_length(v_service) not between 1 and 100
    or p_delivery_type is null or p_delivery_type not in ('profile', 'full_account') then
    raise exception 'Selecciona una plataforma y entrega válidas';
  end if;
  if p_price is not null and (p_price < 0 or p_price > 999999999.99 or p_price <> round(p_price, 2) or p_price::text = 'NaN') then
    raise exception 'El precio debe ser un importe válido con hasta dos decimales';
  end if;
  if not exists(select 1 from public.store_customer_profiles where user_id = p_customer_user_id) then
    raise exception 'No se encontró el cliente del portal';
  end if;
  if not exists(select 1 from public.inventario_cuentas where user_id = auth.uid() and service = v_service) then
    raise exception 'La plataforma no pertenece a tu inventario';
  end if;
  insert into private.store_wallet_accounts(customer_user_id) values (p_customer_user_id) on conflict do nothing;
  perform 1 from private.store_wallet_accounts where customer_user_id = p_customer_user_id for update;
  select price into v_previous from private.store_portal_customer_prices
    where customer_user_id = p_customer_user_id and service = v_service and delivery_type = p_delivery_type;
  if p_price is null then
    delete from private.store_portal_customer_prices
      where customer_user_id = p_customer_user_id and service = v_service and delivery_type = p_delivery_type;
  else
    insert into private.store_portal_customer_prices(customer_user_id, service, delivery_type, price, updated_by, updated_at)
      values (p_customer_user_id, v_service, p_delivery_type, p_price, auth.uid(), now())
      on conflict (customer_user_id, service, delivery_type) do update
        set price = excluded.price, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  end if;
  insert into private.store_portal_audit(actor_id, customer_user_id, action, details)
    values (auth.uid(), p_customer_user_id, 'customer_price_changed',
      jsonb_build_object('service', v_service, 'delivery_type', p_delivery_type,
        'from', v_previous, 'to', p_price));
  return jsonb_build_object('customer_user_id', p_customer_user_id, 'service', v_service,
    'delivery_type', p_delivery_type, 'price', p_price);
end
$function$;
revoke all on function private.admin_set_store_customer_price(uuid, text, text, numeric) from public, anon;
grant execute on function private.admin_set_store_customer_price(uuid, text, text, numeric) to authenticated;

create or replace function public.admin_set_store_customer_price(
  p_customer_user_id uuid, p_service text, p_delivery_type text, p_price numeric
)
returns jsonb
language sql
set search_path = 'pg_catalog'
as $function$ select private.admin_set_store_customer_price(p_customer_user_id, p_service, p_delivery_type, p_price); $function$;
revoke all on function public.admin_set_store_customer_price(uuid, text, text, numeric) from public, anon;
grant execute on function public.admin_set_store_customer_price(uuid, text, text, numeric) to authenticated;

create or replace function private.prevent_unapproved_store_credit()
returns trigger
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare v_credit_changed boolean;
begin
  if tg_table_name = 'store_wallet_entries' then
    if new.kind = 'purchase_credit' and not exists(
      select 1 from private.store_portal_credit_allowlist x where x.customer_user_id = new.customer_user_id
    ) then
      raise exception 'El crédito está reservado al acuerdo especial autorizado' using errcode = '42501';
    end if;
    return new;
  end if;
  if tg_op = 'INSERT' then
    v_credit_changed := coalesce(new.credit_limit, 0) > 0 or coalesce(new.credit_enabled, false);
  else
    v_credit_changed := new.credit_limit is distinct from old.credit_limit
      or new.credit_enabled is distinct from old.credit_enabled;
  end if;
  if v_credit_changed and (coalesce(new.credit_limit, 0) > 0 or coalesce(new.credit_enabled, false))
    and not exists(select 1 from private.store_portal_credit_allowlist x where x.customer_user_id = new.customer_user_id) then
    raise exception 'Solo el acuerdo especial autorizado puede tener crédito' using errcode = '42501';
  end if;
  return new;
end
$function$;
revoke all on function private.prevent_unapproved_store_credit() from public, anon, authenticated;
drop trigger if exists store_portal_credit_account_guard on private.store_wallet_accounts;
create trigger store_portal_credit_account_guard
  before insert on private.store_wallet_accounts
  for each row execute function private.prevent_unapproved_store_credit();
drop trigger if exists store_portal_credit_account_update_guard on private.store_wallet_accounts;
create trigger store_portal_credit_account_update_guard
  before update of credit_limit, credit_enabled on private.store_wallet_accounts
  for each row execute function private.prevent_unapproved_store_credit();
drop trigger if exists store_portal_credit_purchase_guard on private.store_wallet_entries;
create trigger store_portal_credit_purchase_guard
  before insert on private.store_wallet_entries
  for each row execute function private.prevent_unapproved_store_credit();

create or replace function private.admin_link_genderson_portal_account(
  p_customer_user_id uuid, p_verified boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare v_internal_client_id uuid;
begin
  if auth.uid() is null or not public.is_superadmin() then
    raise exception 'Solo administración puede verificar el vínculo de Genderson' using errcode = '42501';
  end if;
  if p_verified is distinct from true then
    raise exception 'Confirma que verificaste la identidad de Genderson' using errcode = '42501';
  end if;
  if not exists (
    select 1 from public.store_customer_profiles p join auth.users u on u.id = p.user_id
    where p.user_id = p_customer_user_id and lower(btrim(p.full_name)) = 'genderson'
      and u.email_confirmed_at is not null
  ) then
    raise exception 'La cuenta debe tener el nombre verificado y el correo confirmado' using errcode = '42501';
  end if;
  select x.internal_client_id into v_internal_client_id
    from private.store_portal_genderson_identity x
    where x.customer_user_id is null or x.customer_user_id = p_customer_user_id
    order by (x.customer_user_id = p_customer_user_id) desc
    limit 1 for update;
  if v_internal_client_id is null then
    raise exception 'No se encontró un registro interno único y disponible para Genderson' using errcode = '42501';
  end if;
  update private.store_portal_genderson_identity
    set customer_user_id = p_customer_user_id, verified_by = auth.uid(), verified_at = now()
    where internal_client_id = v_internal_client_id;
  insert into private.store_portal_audit(actor_id, customer_user_id, action, details)
    values (auth.uid(), p_customer_user_id, 'genderson_portal_identity_linked',
      jsonb_build_object('internal_client_id', v_internal_client_id));
  return jsonb_build_object('customer_user_id', p_customer_user_id,
    'internal_client_id', v_internal_client_id, 'verified', true);
end
$function$;
revoke all on function private.admin_link_genderson_portal_account(uuid, boolean) from public, anon;
grant execute on function private.admin_link_genderson_portal_account(uuid, boolean) to authenticated;

create or replace function public.admin_link_genderson_portal_account(
  p_customer_user_id uuid, p_verified boolean default false
)
returns jsonb
language sql
set search_path = 'pg_catalog'
as $function$ select private.admin_link_genderson_portal_account(p_customer_user_id, p_verified); $function$;
revoke all on function public.admin_link_genderson_portal_account(uuid, boolean) from public, anon;
grant execute on function public.admin_link_genderson_portal_account(uuid, boolean) to authenticated;

create or replace function private.admin_allow_genderson_credit(
  p_customer_user_id uuid, p_enabled boolean, p_verified boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
begin
  if auth.uid() is null or not public.is_superadmin() then
    raise exception 'Solo administración puede modificar el acuerdo especial' using errcode = '42501';
  end if;
  if p_enabled and p_verified is distinct from true then
    raise exception 'Confirma que verificaste la identidad de Genderson' using errcode = '42501';
  end if;
  if p_enabled is null then
    raise exception 'Indica si deseas conservar o quitar el acuerdo especial';
  end if;
  if p_enabled and not exists (
    select 1 from private.store_portal_genderson_identity x
    join public.store_customer_profiles p on p.user_id = x.customer_user_id
    where p.user_id = p_customer_user_id and x.verified_by is not null
      and lower(btrim(p.full_name)) = 'genderson'
  ) then
    raise exception 'Primero vincula y verifica la cuenta con el registro interno de Genderson' using errcode = '42501';
  end if;
  if p_enabled then
    insert into private.store_portal_credit_allowlist(customer_user_id, authorized_by)
      values (p_customer_user_id, auth.uid())
      on conflict (customer_user_id) do update set authorized_by = excluded.authorized_by, authorized_at = now();
  else
    delete from private.store_portal_credit_allowlist where customer_user_id = p_customer_user_id;
    update private.store_wallet_accounts set credit_enabled = false, credit_limit = 0, updated_at = now()
      where customer_user_id = p_customer_user_id;
  end if;
  insert into private.store_portal_audit(actor_id, customer_user_id, action, details)
    values (auth.uid(), p_customer_user_id, 'genderson_credit_exception_changed',
      jsonb_build_object('enabled', p_enabled));
  return jsonb_build_object('customer_user_id', p_customer_user_id, 'enabled', p_enabled);
end
$function$;
revoke all on function private.admin_allow_genderson_credit(uuid, boolean, boolean) from public, anon;
grant execute on function private.admin_allow_genderson_credit(uuid, boolean, boolean) to authenticated;

create or replace function public.admin_allow_genderson_credit(
  p_customer_user_id uuid, p_enabled boolean, p_verified boolean default false
)
returns jsonb
language sql
set search_path = 'pg_catalog'
as $function$ select private.admin_allow_genderson_credit(p_customer_user_id, p_enabled, p_verified); $function$;
revoke all on function public.admin_allow_genderson_credit(uuid, boolean, boolean) from public, anon;
grant execute on function public.admin_allow_genderson_credit(uuid, boolean, boolean) to authenticated;

create or replace function private.purchase_store_batch(
  p_items jsonb, p_request_id uuid, p_payment_method text
)
returns jsonb
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare
  v_actor uuid := auth.uid();
  v_item jsonb;
  v_payload jsonb := '[]'::jsonb;
  v_service text;
  v_delivery text;
  v_quantity integer;
  v_expected numeric;
  v_actual numeric;
  v_count integer := 0;
  v_units integer := 0;
  v_unit integer;
  v_existing private.store_portal_batch_purchases%rowtype;
  v_result jsonb;
  v_receipt jsonb;
  v_receipts jsonb := '[]'::jsonb;
  v_purchase_ids jsonb := '[]'::jsonb;
  v_sale_id uuid;
  v_total numeric(12,2) := 0;
begin
  if v_actor is null or not exists(select 1 from public.store_customer_profiles where user_id = v_actor) then
    raise exception 'Inicia sesión como cliente del portal' using errcode = '42501';
  end if;
  if p_request_id is null or p_payment_method is null or p_payment_method not in ('balance', 'credit')
    or jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_array_length(p_items) not between 1 and 20 then
    raise exception 'El lote de compra no es válido';
  end if;
  if p_payment_method = 'credit' and not exists(
    select 1 from private.store_portal_credit_allowlist where customer_user_id = v_actor
  ) then
    raise exception 'El crédito está reservado al acuerdo especial autorizado' using errcode = '42501';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) as item(value) loop
    v_service := btrim(coalesce(v_item->>'service', ''));
    v_delivery := v_item->>'delivery_type';
    begin
      v_quantity := (v_item->>'quantity')::integer;
      v_expected := (v_item->>'expected_amount')::numeric;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'La cantidad o el precio de una línea no es válido';
    end;
    if char_length(v_service) not between 1 and 100
      or v_delivery is null or v_delivery not in ('profile', 'full_account')
      or v_quantity is null or v_quantity not between 1 and 10
      or v_expected is null or v_expected::text = 'NaN'
      or v_expected < 0 or v_expected > 999999999.99
      or v_expected <> round(v_expected, 2) then
      raise exception 'La cantidad, plataforma, entrega o precio de una línea no es válido';
    end if;
    v_count := v_count + 1;
    v_units := v_units + v_quantity;
    if v_units > 25 then raise exception 'El lote no puede superar 25 productos'; end if;
    v_payload := v_payload || jsonb_build_array(jsonb_build_object(
      'service', v_service, 'delivery_type', v_delivery,
      'quantity', v_quantity, 'expected_amount', v_expected
    ));
  end loop;

  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select * into v_existing from private.store_portal_batch_purchases where request_id = p_request_id;
  if found then
    if v_existing.customer_user_id <> v_actor
      or v_existing.payload <> jsonb_build_object('items', v_payload, 'payment_method', p_payment_method) then
      raise exception 'Esta clave de compra ya se utilizó para otro lote';
    end if;
    for v_sale_id in
      select value::uuid from jsonb_array_elements_text(v_existing.result->'purchase_ids') as ids(value)
    loop
      v_receipts := v_receipts || jsonb_build_array(private.store_purchase_receipt(v_sale_id));
    end loop;
    return v_existing.result || jsonb_build_object('already_recorded', true, 'purchases', v_receipts);
  end if;

  for v_item in select value from jsonb_array_elements(v_payload) as item(value) loop
    v_service := v_item->>'service';
    v_delivery := v_item->>'delivery_type';
    v_quantity := (v_item->>'quantity')::integer;
    v_expected := (v_item->>'expected_amount')::numeric;
    select case when v_delivery = 'profile' then profile_price else account_price end
      into v_actual
      from public.reseller_store_catalog
      where service = v_service
        and case when v_delivery = 'profile' then available_profiles > 0 else full_account_available end;
    if v_actual is null then raise exception 'No hay inventario disponible para %', v_service; end if;
    if v_actual <> v_expected then raise exception 'El precio de % cambió. Actualiza el catálogo antes de comprar', v_service; end if;
    for v_unit in 1..v_quantity loop
      v_receipt := private.purchase_store_with_wallet(
        v_service, v_delivery, p_payment_method, v_actual, gen_random_uuid()
      );
      v_sale_id := (v_receipt->>'sale_id')::uuid;
      v_total := v_total + v_actual;
      v_purchase_ids := v_purchase_ids || jsonb_build_array(v_sale_id);
      v_receipts := v_receipts || jsonb_build_array(v_receipt);
    end loop;
  end loop;

  v_result := jsonb_build_object(
    'request_id', p_request_id,
    'already_recorded', false,
    'payment_method', p_payment_method,
    'purchase_count', jsonb_array_length(v_purchase_ids),
    'total', v_total,
    'purchase_ids', v_purchase_ids
  );
  insert into private.store_portal_batch_purchases(request_id, customer_user_id, payload, result)
    values (p_request_id, v_actor,
      jsonb_build_object('items', v_payload, 'payment_method', p_payment_method), v_result);
  return v_result || jsonb_build_object('purchases', v_receipts);
end
$function$;
revoke all on function private.purchase_store_batch(jsonb, uuid, text) from public, anon;
grant execute on function private.purchase_store_batch(jsonb, uuid, text) to authenticated;

create or replace function public.purchase_store_batch(
  p_items jsonb, p_request_id uuid, p_payment_method text default 'balance'
)
returns jsonb
language sql
set search_path = 'pg_catalog'
as $function$ select private.purchase_store_batch(p_items, p_request_id, p_payment_method); $function$;
revoke all on function public.purchase_store_batch(jsonb, uuid, text) from public, anon;
grant execute on function public.purchase_store_batch(jsonb, uuid, text) to authenticated;

create or replace function private.request_store_renewal(
  p_assignment_id uuid, p_request_id uuid, p_notes text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare
  v_actor uuid := auth.uid();
  v_today date := (now() at time zone 'America/Mexico_City')::date;
  v_notes text := btrim(coalesce(p_notes, ''));
  v_existing private.store_portal_renewal_requests%rowtype;
  v_service text;
begin
  if v_actor is null or p_request_id is null or p_assignment_id is null then
    raise exception 'Inicia sesión y selecciona un producto válido' using errcode = '42501';
  end if;
  if char_length(v_notes) > 1000 then raise exception 'La nota no puede superar 1000 caracteres'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select * into v_existing from private.store_portal_renewal_requests where id = p_request_id;
  if found then
    if v_existing.customer_user_id <> v_actor or v_existing.assignment_id <> p_assignment_id
      or v_existing.notes <> v_notes then raise exception 'Esta solicitud ya fue utilizada'; end if;
    return jsonb_build_object('id', v_existing.id, 'status', v_existing.status, 'already_recorded', true);
  end if;
  perform 1 from public.client_account_assignments a
    join public.clients c on c.id = a.client_id
    left join public.sales s on s.id = a.sale_id
    where a.id = p_assignment_id and c.auth_user_id = v_actor
      and a.assignment_status = 'active'
      and a.expires_on <= v_today + 30
      and (a.sale_id is null or s.status <> 'cancelled')
    for share of a;
  if not found then raise exception 'La renovación solo se puede solicitar para un producto propio que vence en 30 días o menos'; end if;
  select i.service into v_service
    from public.client_account_assignments a
    join public.inventario_cuentas i on i.id = a.inventory_account_id
    where a.id = p_assignment_id;
  if exists(select 1 from private.store_portal_renewal_requests r
    where r.assignment_id = p_assignment_id and r.status in ('pending', 'approved')) then
    raise exception 'Ya existe una solicitud de renovación abierta para este producto';
  end if;
  insert into private.store_portal_renewal_requests(id, customer_user_id, assignment_id, notes)
    values (p_request_id, v_actor, p_assignment_id, v_notes);
  insert into private.store_portal_audit(actor_id, customer_user_id, action, details)
    values (v_actor, v_actor, 'renewal_requested',
      jsonb_build_object('request_id', p_request_id, 'assignment_id', p_assignment_id, 'service', v_service));
  return jsonb_build_object('id', p_request_id, 'service', v_service, 'status', 'pending', 'already_recorded', false);
end
$function$;
revoke all on function private.request_store_renewal(uuid, uuid, text) from public, anon;
grant execute on function private.request_store_renewal(uuid, uuid, text) to authenticated;

create or replace function public.request_store_renewal(
  p_assignment_id uuid, p_request_id uuid, p_notes text default ''
)
returns jsonb
language sql
set search_path = 'pg_catalog'
as $function$ select private.request_store_renewal(p_assignment_id, p_request_id, p_notes); $function$;
revoke all on function public.request_store_renewal(uuid, uuid, text) from public, anon;
grant execute on function public.request_store_renewal(uuid, uuid, text) to authenticated;

create or replace function private.get_store_renewals()
returns jsonb
language plpgsql
stable
security definer
set search_path = 'pg_catalog'
as $function$
begin
  if auth.uid() is null then raise exception 'Inicia sesión para consultar renovaciones' using errcode = '42501'; end if;
  if public.is_superadmin() then
    return coalesce((
      select jsonb_agg(to_jsonb(r) order by r.created_at desc)
      from (
        select q.id, q.customer_user_id, p.full_name as customer_name, p.email, p.whatsapp,
          q.assignment_id, i.service, a.profile_name, a.expires_on,
          q.status, q.notes, q.response, q.created_at, q.updated_at
        from private.store_portal_renewal_requests q
        join public.store_customer_profiles p on p.user_id = q.customer_user_id
        join public.client_account_assignments a on a.id = q.assignment_id
        join public.inventario_cuentas i on i.id = a.inventory_account_id
        order by q.created_at desc limit 300
      ) r
    ), '[]'::jsonb);
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(r) order by r.created_at desc)
    from (
      select q.id, q.assignment_id, i.service, a.profile_name, a.expires_on,
        q.status, q.notes, q.response, q.created_at, q.updated_at
      from private.store_portal_renewal_requests q
      join public.client_account_assignments a on a.id = q.assignment_id
      join public.inventario_cuentas i on i.id = a.inventory_account_id
      where q.customer_user_id = auth.uid()
      order by q.created_at desc limit 100
    ) r
  ), '[]'::jsonb);
end
$function$;
revoke all on function private.get_store_renewals() from public, anon;
grant execute on function private.get_store_renewals() to authenticated;

create or replace function public.get_store_renewals()
returns jsonb
language sql
stable
set search_path = 'pg_catalog'
as $function$ select private.get_store_renewals(); $function$;
revoke all on function public.get_store_renewals() from public, anon;
grant execute on function public.get_store_renewals() to authenticated;

create or replace function private.admin_update_store_renewal(
  p_request_id uuid, p_status text, p_response text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = 'pg_catalog'
as $function$
declare v_request private.store_portal_renewal_requests%rowtype; v_response text := btrim(coalesce(p_response, ''));
begin
  if auth.uid() is null or not public.is_superadmin() then
    raise exception 'Solo administración puede actualizar renovaciones' using errcode = '42501';
  end if;
  if p_status not in ('approved', 'rejected', 'completed') or char_length(v_response) > 4000 then
    raise exception 'Estado o respuesta de renovación no válidos';
  end if;
  select * into v_request from private.store_portal_renewal_requests where id = p_request_id for update;
  if not found then raise exception 'No se encontró la solicitud de renovación'; end if;
  if v_request.status in ('rejected', 'completed') and v_request.status <> p_status then
    raise exception 'La solicitud ya fue cerrada';
  end if;
  if v_request.status = 'approved' and p_status = 'approved' then
    return jsonb_build_object('id', v_request.id, 'status', v_request.status, 'already_recorded', true);
  end if;
  update private.store_portal_renewal_requests set status = p_status, response = v_response,
    reviewed_by = auth.uid(), updated_at = now() where id = p_request_id;
  insert into private.store_portal_audit(actor_id, customer_user_id, action, details)
    values (auth.uid(), v_request.customer_user_id, 'renewal_request_updated',
      jsonb_build_object('request_id', p_request_id, 'from', v_request.status, 'to', p_status));
  return jsonb_build_object('id', p_request_id, 'status', p_status, 'already_recorded', false);
end
$function$;
revoke all on function private.admin_update_store_renewal(uuid, text, text) from public, anon;
grant execute on function private.admin_update_store_renewal(uuid, text, text) to authenticated;

create or replace function public.admin_update_store_renewal(
  p_request_id uuid, p_status text, p_response text default ''
)
returns jsonb
language sql
set search_path = 'pg_catalog'
as $function$ select private.admin_update_store_renewal(p_request_id, p_status, p_response); $function$;
revoke all on function public.admin_update_store_renewal(uuid, text, text) from public, anon;
grant execute on function public.admin_update_store_renewal(uuid, text, text) to authenticated;

create or replace function private.admin_get_store_portal_audit(p_limit integer default 100)
returns jsonb
language plpgsql
stable
security definer
set search_path = 'pg_catalog'
as $function$
begin
  if auth.uid() is null or not public.is_superadmin() then
    raise exception 'Solo administración puede consultar la auditoría del portal' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(r) order by r.created_at desc)
    from (
      select a.id, a.actor_id, a.customer_user_id, p.full_name as customer_name,
        a.action, a.details, a.created_at
      from private.store_portal_audit a
      left join public.store_customer_profiles p on p.user_id = a.customer_user_id
      order by a.created_at desc
      limit greatest(1, least(coalesce(p_limit, 100), 300))
    ) r
  ), '[]'::jsonb);
end
$function$;
revoke all on function private.admin_get_store_portal_audit(integer) from public, anon;
grant execute on function private.admin_get_store_portal_audit(integer) to authenticated;

create or replace function public.admin_get_store_portal_audit(p_limit integer default 100)
returns jsonb
language sql
stable
set search_path = 'pg_catalog'
as $function$ select private.admin_get_store_portal_audit(p_limit); $function$;
revoke all on function public.admin_get_store_portal_audit(integer) from public, anon;
grant execute on function public.admin_get_store_portal_audit(integer) to authenticated;

-- Existing purchase history is augmented with the assignment id needed by
-- warranty and renewal actions; existing response fields are unchanged.
create or replace function private.get_store_purchases(p_notifications boolean default false, p_offset integer default 0)
returns jsonb
language plpgsql
stable
security definer
set search_path = 'pg_catalog'
as $function$
declare
  v_today date := (now() at time zone 'America/Mexico_City')::date;
  v_rows jsonb;
begin
  if auth.uid() is null then raise exception 'Inicia sesión para consultar tus compras' using errcode = '42501'; end if;
  select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc, r.sale_id desc), '[]'::jsonb)
    into v_rows
  from (
    select s.id as sale_id, s.service, s.amount, s.delivery_type, e.created_at,
      a.assignment_id, a.profile_name, a.expires_on,
      case when s.status = 'cancelled' then 'cancelled'
        when a.assignment_status is distinct from 'active' then 'inactive'
        when a.expires_on < v_today then 'expired'
        when a.expires_on <= v_today + 7 then 'expiring'
        else 'active' end as state
    from private.store_wallet_entries e
    join public.sales s on s.id = e.sale_id
    left join lateral (
      select x.id as assignment_id, x.profile_name, x.expires_on, x.assignment_status
      from public.client_account_assignments x
      where x.sale_id = s.id order by x.created_at desc, x.id desc limit 1
    ) a on true
    where e.customer_user_id = auth.uid() and e.kind in ('purchase_balance', 'purchase_credit')
      and (not coalesce(p_notifications, false)
        or (s.status <> 'cancelled' and a.assignment_status = 'active'
          and a.expires_on between v_today and v_today + 7))
    order by e.created_at desc, s.id desc
    limit case when coalesce(p_notifications, false) then 500 else 50 end
    offset greatest(coalesce(p_offset, 0), 0)
  ) r;
  return v_rows;
end
$function$;
revoke all on function private.get_store_purchases(boolean, integer) from public, anon;
grant execute on function private.get_store_purchases(boolean, integer) to authenticated;


