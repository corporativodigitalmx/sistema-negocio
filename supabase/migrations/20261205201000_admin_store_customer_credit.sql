-- Credit stays opt-in per registered customer. Existing credit and ledger rows
-- are not changed. Reuse the same allowlist and accounting RPC that protect
-- single and batch checkout, so granting credit never tops up prepaid balance.

create function private.admin_set_store_customer_credit(
  p_customer_user_id uuid, p_limit numeric, p_enabled boolean, p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog
as $function$
declare
  v_actor uuid := auth.uid();
  v_amount numeric;
  v_limit numeric;
  v_existing private.store_wallet_entries%rowtype;
begin
  if v_actor is null or public.is_superadmin() is distinct from true then
    raise exception 'Solo administración puede configurar crédito' using errcode = '42501';
  end if;
  if p_request_id is null or p_customer_user_id is null or p_enabled is null
    or (not p_enabled and p_limit is not null) then
    raise exception 'Operación de crédito no válida';
  end if;
  if p_enabled and (p_limit is null or p_limit::text in ('NaN','Infinity','-Infinity')
    or p_limit <= 0 or p_limit > 999999999999.99 or p_limit <> round(p_limit,2)) then
    raise exception 'Escribe un límite mayor que cero con hasta dos decimales';
  end if;
  if not exists (select 1 from public.store_customer_profiles where user_id = p_customer_user_id) then
    raise exception 'No se encontró el cliente registrado en la tienda';
  end if;

  -- Same order as admin_update_store_wallet: operation key, then wallet row.
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text,0));
  select * into v_existing from private.store_wallet_entries where id = p_request_id;
  if found then
    -- The accounting RPC verifies the actor, customer and complete payload.
    -- Replaying an earlier grant must not recreate a removed authorization.
    return private.admin_update_store_wallet(p_customer_user_id, 'credit_limit',
      case when p_enabled then p_limit else v_existing.amount end,
      '', p_enabled, p_request_id, 'Crédito de tienda configurado por administración.');
  end if;
  insert into private.store_wallet_accounts(customer_user_id) values (p_customer_user_id) on conflict do nothing;
  select w.credit_limit into v_limit from private.store_wallet_accounts w
    where w.customer_user_id = p_customer_user_id for update;

  if p_enabled then
    insert into private.store_portal_credit_allowlist(customer_user_id, authorized_by)
      values (p_customer_user_id, v_actor) on conflict do nothing;
    v_amount := p_limit;
  else
    -- Pausing new purchases keeps the credit limit, debt and repayment history.
    v_amount := v_limit;
  end if;
  return private.admin_update_store_wallet(p_customer_user_id, 'credit_limit', v_amount,
    '', p_enabled, p_request_id, 'Crédito de tienda configurado por administración.');
end;
$function$;
revoke all on function private.admin_set_store_customer_credit(uuid,numeric,boolean,uuid) from public, anon, authenticated;
grant execute on function private.admin_set_store_customer_credit(uuid,numeric,boolean,uuid) to authenticated;

create function public.admin_set_store_customer_credit(
  p_customer_user_id uuid, p_limit numeric, p_enabled boolean, p_request_id uuid
)
returns jsonb
language sql
security invoker
set search_path = pg_catalog
as $function$
  select private.admin_set_store_customer_credit(p_customer_user_id, p_limit, p_enabled, p_request_id);
$function$;
revoke all on function public.admin_set_store_customer_credit(uuid,numeric,boolean,uuid) from public, anon, authenticated;
grant execute on function public.admin_set_store_customer_credit(uuid,numeric,boolean,uuid) to authenticated;
