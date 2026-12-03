-- One staff checkout, one transaction; the existing sale and assignment ledgers
-- retain one row per delivery so reporting and individual cancellations stay intact.
create table private.inventory_sale_operations (
  user_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table private.inventory_sale_operations enable row level security;
revoke all on private.inventory_sale_operations from public, anon, authenticated;

alter table public.sales add column inventory_operation_id uuid;
create index sales_inventory_operation_idx on public.sales(user_id, inventory_operation_id)
  where inventory_operation_id is not null;

create function private.create_inventory_sale_operation(
  p_operation_id uuid, p_client_id uuid, p_client_name text, p_client_phone text,
  p_sale_date date, p_payment_status text, p_notes text, p_lines jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $function$
declare
  v_user uuid := auth.uid();
  v_client_id uuid := p_client_id;
  v_line jsonb;
  v_item record;
  v_result jsonb;
  v_results jsonb := '[]'::jsonb;
  v_count integer := 0;
  v_total numeric := 0;
begin
  if v_user is null or not public.has_permission('sales_edit') then
    raise exception 'No tienes permiso para registrar ventas' using errcode = '42501';
  end if;
  if p_operation_id is null or p_sale_date is null
    or p_payment_status is null or p_payment_status not in ('pending', 'paid')
    or char_length(coalesce(p_notes, '')) > 400 then
    raise exception 'Revisa la fecha, el estado del pago y las notas de la venta';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' then
    raise exception 'Agrega al menos un artículo a la venta';
  end if;
  if jsonb_array_length(p_lines) not between 1 and 20 then
    raise exception 'Agrega entre 1 y 20 artículos a la venta';
  end if;
  if octet_length(p_lines::text) > 16384 then
    raise exception 'Los artículos de la venta superan el tamaño permitido';
  end if;

  insert into private.inventory_sale_operations(user_id, id) values (v_user, p_operation_id)
    on conflict (user_id, id) do nothing;
  if not found then
    return jsonb_build_object('operation_id', p_operation_id, 'already_registered', true);
  end if;

  for v_line in select value from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(v_line) is distinct from 'object'
      or jsonb_typeof(v_line->'quantity') is distinct from 'number'
      or coalesce(v_line->>'quantity', '') !~ '^([1-9]|1[0-9]|20)$'
      or jsonb_typeof(v_line->'unit_amount') is distinct from 'number'
      or coalesce(v_line->>'unit_amount', '') !~ '^[0-9]{1,10}(\.[0-9]{1,2})?$'
      or coalesce(char_length(btrim(v_line->>'service')), 0) not between 1 and 100
      or coalesce(v_line->>'delivery_type', '') not in ('profile', 'full_account')
      or ((v_line->>'inventory_account_id') is not null
        and (v_line->>'inventory_account_id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
      or ((v_line->>'inventory_account_id') is not null
        and v_line->>'delivery_type' = 'full_account' and v_line->>'quantity' <> '1') then
      raise exception 'Revisa plataforma, tipo de entrega, cantidad e importe de cada artículo';
    end if;
    v_count := v_count + (v_line->>'quantity')::integer;
    v_total := v_total + (v_line->>'quantity')::integer * (v_line->>'unit_amount')::numeric;
  end loop;
  if v_count > 20 then
    raise exception 'La operación admite hasta 20 entregas en total';
  end if;

  -- Take explicit account locks first, in a stable order. The existing RPCs
  -- still validate availability, ownership, credentials and overlapping use.
  perform i.id from public.inventario_cuentas i
    where i.user_id = v_user and i.id in (
      select (l.value->>'inventory_account_id')::uuid from jsonb_array_elements(p_lines) l
      where l.value->>'inventory_account_id' is not null
    )
    order by i.id for update;

  for v_item in
    select l.value as line, l.ordinality as position, u.unit
    from jsonb_array_elements(p_lines) with ordinality as l(value, ordinality)
    cross join lateral generate_series(1, (l.value->>'quantity')::integer) u(unit)
    order by (l.value->>'inventory_account_id') is null,
      case when l.value->>'delivery_type' = 'full_account' then 0 else 1 end,
      l.ordinality, u.unit
  loop
    v_line := v_item.line;
    begin
      if v_line->>'inventory_account_id' is null then
        v_result := public.create_inventory_sale_with_payment(
          v_client_id, p_client_name, p_client_phone, v_line->>'service', v_line->>'delivery_type',
          p_sale_date, (v_line->>'unit_amount')::numeric, coalesce(p_notes, ''), p_payment_status
        );
      else
        v_result := public.create_inventory_sale_with_selected_account(
          v_client_id, p_client_name, p_client_phone, v_line->>'service', v_line->>'delivery_type',
          p_sale_date, (v_line->>'unit_amount')::numeric, coalesce(p_notes, ''), p_payment_status,
          (v_line->>'inventory_account_id')::uuid
        );
      end if;
    exception when raise_exception then
      raise exception 'Artículo % (%): %', v_item.position, btrim(v_line->>'service'), sqlerrm;
    end;
    v_client_id := (v_result->>'client_id')::uuid;
    update public.sales set inventory_operation_id = p_operation_id
      where id = (v_result->>'sale_id')::uuid and user_id = v_user;
    if not found then
      raise exception 'No se pudo vincular una entrega a la operación';
    end if;
    v_results := v_results || jsonb_build_array(v_result || jsonb_build_object('position', v_item.position, 'unit', v_item.unit));
  end loop;

  return jsonb_build_object(
    'operation_id', p_operation_id, 'total', v_total,
    'deliveries', (select jsonb_agg(x - 'position' - 'unit' order by (x->>'position')::integer, (x->>'unit')::integer)
       from jsonb_array_elements(v_results) x)
  );
end;
$function$;

revoke all on function private.create_inventory_sale_operation(uuid, uuid, text, text, date, text, text, jsonb) from public, anon;
grant execute on function private.create_inventory_sale_operation(uuid, uuid, text, text, date, text, text, jsonb) to authenticated;

create function public.create_inventory_sale_operation(
  p_operation_id uuid, p_client_id uuid, p_client_name text, p_client_phone text,
  p_sale_date date, p_payment_status text, p_notes text, p_lines jsonb
)
returns jsonb language sql security invoker set search_path = pg_catalog
as $function$
  select private.create_inventory_sale_operation(
    p_operation_id, p_client_id, p_client_name, p_client_phone,
    p_sale_date, p_payment_status, p_notes, p_lines
  );
$function$;

revoke all on function public.create_inventory_sale_operation(uuid, uuid, text, text, date, text, text, jsonb) from public, anon;
grant execute on function public.create_inventory_sale_operation(uuid, uuid, text, text, date, text, text, jsonb) to authenticated;
