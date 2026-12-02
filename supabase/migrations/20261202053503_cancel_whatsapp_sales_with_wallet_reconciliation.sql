CREATE OR REPLACE FUNCTION private.cancel_inventory_sale(p_sale_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
declare v_sale public.sales%rowtype;v_purchase private.store_wallet_entries%rowtype;v_wallet private.store_wallet_accounts%rowtype;
v_paid numeric;v_debt numeric;v_refund numeric;v_count integer;
begin
 if auth.uid()is null or not public.has_permission('sales_edit')then raise exception 'No tienes permiso para cancelar ventas' using errcode='42501';end if;
 select * into v_sale from public.sales where id=p_sale_id and user_id=auth.uid();
 if not found then raise exception 'La venta no existe o no tienes acceso a ella';end if;
 select * into v_purchase from private.store_wallet_entries where sale_id=p_sale_id and kind in('purchase_balance','purchase_credit');
 if found then select * into v_wallet from private.store_wallet_accounts where customer_user_id=v_purchase.customer_user_id for update;v_wallet.credit_used:=private.store_credit_debt(v_purchase.customer_user_id);end if;
 select * into v_sale from public.sales where id=p_sale_id and user_id=auth.uid()for update;
 if v_sale.status='cancelled' then return jsonb_build_object('cancelled',true,'released',0);end if;
 if v_sale.procedure_order_id is not null then
   raise exception 'Gestiona esta venta desde el trámite del cliente';
 end if;
 if v_sale.inventory_account_id is null and (v_purchase.request_params->>'delivery') is distinct from 'whatsapp' then
   raise exception 'Esta venta no tiene una cuenta de inventario vinculada';
 end if;
 perform 1 from public.inventario_cuentas where id=v_sale.inventory_account_id for update;
 if v_purchase.id is not null then
 if v_purchase.kind='purchase_balance' then v_refund:=v_purchase.amount;v_debt:=0;
 else
 select least(v_purchase.amount,coalesce(sum(amount),0))into v_paid from public.payments where sale_id=p_sale_id;
 v_refund:=v_paid;v_debt:=v_purchase.amount-v_paid;end if;
 if v_debt>v_wallet.credit_used then raise exception 'La deuda no coincide con el saldo. Revisa el historial antes de cancelar';end if;
 update private.store_wallet_accounts set balance=balance+v_refund,credit_used=v_wallet.credit_used-v_debt,updated_at=now()where customer_user_id=v_purchase.customer_user_id
 returning * into v_wallet;
 insert into private.store_wallet_entries(id,customer_user_id,kind,amount,balance_after,credit_used_after,sale_id,notes,request_params,created_by)
 values(gen_random_uuid(),v_purchase.customer_user_id,'sale_refund',v_purchase.amount,v_wallet.balance,v_wallet.credit_used,p_sale_id,
 'Cancelación: se devuelve el saldo pagado y se libera la deuda pendiente; no se realiza devolución bancaria.',jsonb_build_object('sale_id',p_sale_id),auth.uid());
 end if;
 update public.client_account_assignments set assignment_status='ended' where sale_id=p_sale_id and assignment_status='active';
 get diagnostics v_count=row_count;
 update public.sales set status='cancelled',updated_at=now()where id=p_sale_id;
 return jsonb_build_object('cancelled',true,'released',v_count,'wallet_refund',coalesce(v_refund,0),'credit_released',coalesce(v_debt,0));
end $function$;
