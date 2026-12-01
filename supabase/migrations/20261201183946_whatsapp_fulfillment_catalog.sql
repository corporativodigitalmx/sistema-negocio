-- Always-available items fulfilled by support after an authenticated wallet purchase.
create table public.store_manual_offers (
  service text primary key,
  term text,
  price numeric(12,2) check (price > 0 and price < 'Infinity'::numeric)
);
alter table public.store_manual_offers enable row level security;
revoke all on public.store_manual_offers from public, anon, authenticated;
grant select on public.store_manual_offers to authenticated;
create policy read_manual_catalog on public.store_manual_offers
  for select to authenticated using (true);

insert into public.store_manual_offers (service, term, price) values
  ('Office 365 anual', '1 año', null),
  ('Canva Pro mensual', '1 mes', 25),
  ('Canva Pro anual', '1 año', 55),
  ('eSIM AT&T', null, null),
  ('eSIM BAIT', null, null);


CREATE OR REPLACE FUNCTION private.store_purchase_receipt(p_sale_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
declare v_purchase private.store_wallet_entries%rowtype;v_sale public.sales%rowtype;v_access record;
begin
 if auth.uid()is null then raise exception 'Inicia sesión para consultar la compra' using errcode='42501';end if;
 select * into v_purchase from private.store_wallet_entries where sale_id=p_sale_id and kind in('purchase_balance','purchase_credit');
 if not found or(v_purchase.customer_user_id<>auth.uid() and not public.is_superadmin())then raise exception 'No tienes acceso a esta compra' using errcode='42501';end if;
 select * into v_sale from public.sales where id=p_sale_id;
 if v_sale.status='cancelled' then return jsonb_build_object('sale_id',p_sale_id,'status','cancelled','amount',v_sale.amount);end if;
 if v_purchase.request_params->>'delivery' = 'whatsapp' then
   return jsonb_build_object('sale_id', p_sale_id, 'status', v_sale.status, 'service', v_sale.service,
     'amount', v_sale.amount, 'fulfillment', 'whatsapp');
 end if;
 select a.profile_name,a.expires_on,i.service,
 case when (now() at time zone 'America/Mexico_City')::date between a.starts_on and a.expires_on then c.username end as username,
 case when (now() at time zone 'America/Mexico_City')::date between a.starts_on and a.expires_on then c.password end as password into v_access from public.client_account_assignments a
 join public.inventario_cuentas i on i.id=a.inventory_account_id
 join private.inventory_account_credentials c on c.inventory_account_id=i.id
 where a.sale_id=p_sale_id and a.assignment_status='active' order by a.created_at desc,a.id desc limit 1;
 return jsonb_build_object('sale_id',p_sale_id,'status',v_sale.status,'service',v_sale.service,'amount',v_sale.amount,
 'payment_method',case when v_purchase.kind='purchase_credit' then 'credit' else 'balance' end,'profile_name',v_access.profile_name,
 'expires_on',v_access.expires_on,'access_username',v_access.username,'access_password',v_access.password);
end $function$;

CREATE OR REPLACE FUNCTION private.purchase_store_with_wallet(p_service text, p_delivery_type text, p_payment_method text, p_expected_amount numeric, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
declare v_actor uuid:=auth.uid();v_client public.clients%rowtype;v_wallet private.store_wallet_accounts%rowtype;
v_inventory public.inventario_cuentas%rowtype;v_amount numeric;v_params jsonb;v_previous private.store_wallet_entries%rowtype;
v_reseller boolean;v_sale uuid;v_profile text;v_status text;v_day date:=(now() at time zone 'America/Mexico_City')::date;
 v_candidate record;v_stock record;v_locked uuid;v_result jsonb;
begin
 if v_actor is null or not exists(select 1 from public.store_customer_profiles where user_id=v_actor)then raise exception 'Inicia sesión como cliente de tienda' using errcode='42501';end if;
 if p_delivery_type is null or p_delivery_type not in('profile','full_account','whatsapp') or p_payment_method is null or p_payment_method not in('balance','credit')
 or p_request_id is null or char_length(btrim(coalesce(p_service,'')))not between 1 and 100 then raise exception 'Selecciona una plataforma, entrega y forma de pago válidas';end if;
 select tier='reseller' into v_reseller from public.store_customer_profiles where user_id=v_actor;
 v_params:=jsonb_build_object('service',btrim(p_service),'delivery',p_delivery_type,'method',p_payment_method,'expected_amount',p_expected_amount);
 perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
 select * into v_previous from private.store_wallet_entries where id=p_request_id;
 if found then
 if v_previous.customer_user_id<>v_actor or v_previous.request_params<>v_params or v_previous.kind not in('purchase_balance','purchase_credit')then raise exception 'Esta solicitud de compra ya fue utilizada';end if;
 return private.store_purchase_receipt(v_previous.sale_id)||jsonb_build_object('already_recorded',true);end if;
 insert into private.store_wallet_accounts(customer_user_id)values(v_actor)on conflict do nothing;
 select * into v_wallet from private.store_wallet_accounts where customer_user_id=v_actor for update;
 v_wallet.credit_used:=private.store_credit_debt(v_actor);
 select c.* into v_client from public.clients c join public.user_access u on u.user_id=c.user_id and u.role='superadmin' where c.auth_user_id=v_actor order by c.created_at,c.id limit 1;
 if not found then raise exception 'No se encontró el cliente asociado a tu cuenta';end if;
 if p_delivery_type='whatsapp' then
   select price into v_amount from public.store_manual_offers where service=btrim(p_service) for share;
 else
 select case when p_delivery_type='profile' then profile_price else account_price end into v_amount
 from public.reseller_store_catalog where service=btrim(p_service);
 end if;
 if v_amount is null or v_amount <= 0 then raise exception 'El precio de esta opción todavía no está configurado';end if;
 if p_expected_amount is null or p_expected_amount<>v_amount then raise exception 'El precio cambió. Actualiza el catálogo antes de comprar';end if;
 if p_payment_method='balance' and v_wallet.balance<v_amount then raise exception 'Saldo insuficiente. Solicita una recarga desde tu cuenta';end if;
 if p_payment_method='credit' and(not v_wallet.credit_enabled or v_wallet.credit_limit-v_wallet.credit_used<v_amount)then raise exception 'Crédito no autorizado o disponible insuficiente';end if;
 if p_delivery_type <> 'whatsapp' then
 for v_candidate in
 select s.inventory_id from private.store_inventory_stock(v_client.user_id,v_day,v_reseller,false,btrim(p_service)) s
 where (p_delivery_type='profile' and s.available_profiles>0 and s.profile_price=v_amount)
 or (p_delivery_type='full_account' and s.full_account_available and s.account_price=v_amount)
 order by s.purchase_date,s.created_at,s.inventory_id
 loop
  select i.id into v_locked from public.inventario_cuentas i where i.id=v_candidate.inventory_id for update skip locked;
  if not found then continue;end if;
  -- The stock check takes a fresh snapshot after acquiring the inventory lock.
  select s.* into v_stock from private.store_inventory_stock(v_client.user_id,v_day,v_reseller,false,btrim(p_service),v_locked) s;
  if not found then continue;end if;
  if p_delivery_type='profile' and v_stock.available_profiles>0 and v_stock.profile_price=v_amount then
   v_profile:='Perfil '||v_stock.free_slots[1];
  elsif p_delivery_type='full_account' and v_stock.full_account_available and v_stock.account_price=v_amount then
   v_profile:='Cuenta completa';
  else continue;end if;
  select * into strict v_inventory from public.inventario_cuentas where id=v_locked;
  exit;
 end loop;
 if v_profile is null then raise exception 'No hay una cuenta disponible para esta opción. No se realizó ningún cargo';end if;
 else
   v_profile := 'Entrega por WhatsApp';
 end if;
 v_status:=case when p_payment_method='balance' or v_amount=0 then 'paid' else 'pending' end;
 insert into public.sales(user_id,client_id,inventory_account_id,delivery_type,client_name,service,profile_name,sale_date,amount,status,notes)
 values(v_client.user_id,v_client.id,v_inventory.id,nullif(p_delivery_type,'whatsapp'),v_client.full_name,btrim(p_service),v_profile,v_day,v_amount,v_status,
 case when p_payment_method='credit' then 'Compra de tienda a crédito autorizado.' else 'Compra de tienda pagada con saldo.' end)returning id into v_sale;
 if p_delivery_type <> 'whatsapp' then
 insert into public.client_account_assignments(user_id,client_id,inventory_account_id,profile_name,starts_on,duration_days,delivery_type,sale_id,notes)
 values(v_client.user_id,v_client.id,v_inventory.id,v_profile,v_day,public.client_delivery_duration_days(v_inventory.service),p_delivery_type,v_sale,'Compra desde la tienda.');
 end if;
 if p_payment_method='balance' then
 v_wallet.balance:=v_wallet.balance-v_amount;
 if v_amount>0 then insert into public.payments(user_id,sale_id,amount,method,reference,notes)values(v_client.user_id,v_sale,v_amount,'otro',p_request_id::text,'Pago con saldo previamente acreditado en tienda.');end if;
 else v_wallet.credit_used:=v_wallet.credit_used+v_amount;end if;
 update private.store_wallet_accounts set balance=v_wallet.balance,credit_used=v_wallet.credit_used,updated_at=now()where customer_user_id=v_actor;
 insert into private.store_wallet_entries(id,customer_user_id,kind,amount,balance_after,credit_used_after,sale_id,request_params,created_by)
 values(p_request_id,v_actor,'purchase_'||p_payment_method,v_amount,v_wallet.balance,v_wallet.credit_used,v_sale,v_params,v_actor);
 v_result:=private.store_purchase_receipt(v_sale);
 if p_delivery_type <> 'whatsapp' and (btrim(coalesce(v_result->>'access_username',''))='' or btrim(coalesce(v_result->>'access_password',''))='') then
  raise exception 'No se pudo entregar el acceso. No se realizó ningún cargo';
 end if;
 return v_result||jsonb_build_object('already_recorded',false);
end $function$;

CREATE OR REPLACE FUNCTION private.purchase_store_batch(p_items jsonb, p_request_id uuid, p_payment_method text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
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
      or v_delivery is null or v_delivery not in ('profile', 'full_account', 'whatsapp')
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
    if v_delivery = 'whatsapp' then
      select price into v_actual from public.store_manual_offers where service = v_service;
      if v_actual is null then raise exception 'Precio pendiente para %', v_service; end if;
    else
    select case when v_delivery = 'profile' then profile_price else account_price end
      into v_actual
      from public.reseller_store_catalog
      where service = v_service
        and case when v_delivery = 'profile' then available_profiles > 0 else full_account_available end;
    end if;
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

CREATE OR REPLACE FUNCTION private.get_store_purchases(p_notifications boolean DEFAULT false, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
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
      e.request_params->>'delivery' = 'whatsapp' as manual_delivery,
      case when s.status = 'cancelled' then 'cancelled'
        when e.request_params->>'delivery' = 'whatsapp' then 'manual'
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