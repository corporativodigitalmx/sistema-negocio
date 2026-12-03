-- A sixth manual delivery reuses exactly one known profile. Capacity remains five;
-- the original numerical profile name keeps regular and shop stock from reusing it.
alter table public.sales add column is_manual_shared_profile boolean not null default false;

create table private.netflix_manual_shares (
  owner_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  source_assignment_id uuid references public.client_account_assignments(id) on delete set null,
  sale_id uuid not null unique references public.sales(id) on delete cascade,
  slot smallint not null check (slot in (3,4,5)),
  consent_recorded_at timestamptz not null default now(),
  payload jsonb not null,
  primary key(owner_id,request_id)
);
alter table private.netflix_manual_shares enable row level security;
revoke all on private.netflix_manual_shares from public, anon, authenticated;

create function private.netflix_manual_share_candidates(p_owner uuid,p_client uuid,p_day date,p_source uuid default null)
returns table(assignment_id uuid,inventory_id uuid,profile_name text,slot smallint,current_client text,account_label text,prior_uses bigint)
language sql stable set search_path=pg_catalog as $$
  select a.id,i.id,trim(a.profile_name),(case lower(trim(a.profile_name)) when 'perfil 3' then 3 when 'perfil 4' then 4 when 'perfil 5' then 5 end)::smallint,c.full_name,i.account_label,
    (select count(*) from private.netflix_manual_shares h where h.owner_id=p_owner and h.slot=(case lower(trim(a.profile_name)) when 'perfil 3' then 3 when 'perfil 4' then 4 when 'perfil 5' then 5 end)::smallint)
  from public.client_account_assignments a
  join public.inventario_cuentas i on i.id=a.inventory_account_id and i.user_id=p_owner
  join public.clients c on c.id=a.client_id and c.user_id=p_owner
  join public.sales s on s.id=a.sale_id and s.user_id=p_owner and s.inventory_account_id=i.id
  join private.inventory_account_credentials k on k.inventory_account_id=i.id
  where a.user_id=p_owner and a.client_id<>p_client
    and (p_source is null or a.id=p_source)
    and a.delivery_type='profile' and lower(trim(a.profile_name)) in ('perfil 3','perfil 4','perfil 5')
    and a.assignment_status='active' and a.starts_on<=p_day and a.expires_on>=p_day
    and s.status<>'cancelled' and not s.is_manual_shared_profile
    and not exists(select 1 from private.netflix_manual_shares h where h.sale_id=s.id)
    and coalesce(s.notes,'') not in ('Compra de tienda a crédito autorizado.','Compra de tienda pagada con saldo.',
      'Solicitud de compra en tienda: pendiente de pago.','Solicitud de compra en tienda: pago confirmado y entrega asignada.')
    and not exists(select 1 from private.store_wallet_entries w where w.sale_id=s.id and w.kind in ('purchase_balance','purchase_credit'))
    and lower(trim(i.service))='netflix' and i.profile_capacity=5 and i.inventory_operational_status='available'
    and i.purchase_date<=p_day
    and (i.purchase_date+i.duration*case i.unit when 'years' then interval '1 year' when 'months' then interval '1 month' else interval '1 day' end)::date>=p_day
    and case when jsonb_typeof(i.customers)='array' then jsonb_array_length(i.customers)=0 else true end
    and trim(coalesce(k.username,''))<>'' and trim(coalesce(k.password,''))<>''
    and (select count(*)=5 and count(distinct lower(trim(x.profile_name))) filter
      (where x.delivery_type='profile' and lower(trim(x.profile_name)) in ('perfil 1','perfil 2','perfil 3','perfil 4','perfil 5'))=5
      from public.client_account_assignments x
      where x.inventory_account_id=i.id and x.assignment_status='active'
        and x.starts_on<=p_day and x.expires_on>=p_day)
    and not exists (
      select 1 from public.client_account_assignments x
      left join public.sales existing_sale on existing_sale.id=x.sale_id
      left join private.netflix_manual_shares h on h.sale_id=x.sale_id
      where x.inventory_account_id=i.id and x.id<>a.id and x.assignment_status='active'
        and x.starts_on<=p_day+28 and x.expires_on>=p_day
        and (x.delivery_type='full_account' or existing_sale.is_manual_shared_profile or h.sale_id is not null
          or lower(trim(x.profile_name))=lower(trim(a.profile_name)))
    );
$$;
revoke all on function private.netflix_manual_share_candidates(uuid,uuid,date,uuid) from public,anon,authenticated;

create function public.suggest_netflix_manual_shared_profile(p_client_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_owner uuid:=auth.uid();
  v_today date:=(now() at time zone 'America/Mexico_City')::date;
  v_candidate record;
begin
  if v_owner is null or not coalesce(public.has_permission('sales_edit'),false) then
    raise exception 'No tienes permiso para registrar ventas' using errcode='42501';
  end if;
  if not exists(select 1 from public.clients where user_id=v_owner and id=p_client_id) then
    raise exception 'Selecciona un cliente registrado de tu negocio';
  end if;
  select c.* into v_candidate from private.netflix_manual_share_candidates(v_owner,p_client_id,v_today) c
    order by c.prior_uses,random() limit 1;
  if not found then return null; end if;
  return jsonb_build_object('source_assignment_id',v_candidate.assignment_id,'profile_name',v_candidate.profile_name,
    'current_client',v_candidate.current_client,'account_label',v_candidate.account_label,'delivery_date',v_today);
end;
$$;
revoke all on function public.suggest_netflix_manual_shared_profile(uuid) from public,anon;
grant execute on function public.suggest_netflix_manual_shared_profile(uuid) to authenticated;

create function public.create_netflix_manual_shared_sale(p_request_id uuid,p_client_id uuid,p_source_assignment_id uuid,
  p_delivery_date date,p_amount numeric,p_payment_status text,p_confirmed boolean)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_owner uuid:=auth.uid();
  v_today date:=(now() at time zone 'America/Mexico_City')::date;
  v_client public.clients%rowtype;
  v_account uuid;
  v_candidate record;
  v_request private.netflix_manual_shares%rowtype;
  v_sale uuid;
  v_payload jsonb;
  v_receipt jsonb;
begin
  if v_owner is null or not coalesce(public.has_permission('sales_edit'),false) then
    raise exception 'No tienes permiso para registrar ventas' using errcode='42501';
  end if;
  if p_confirmed is distinct from true or p_request_id is null or p_source_assignment_id is null
    or p_delivery_date is null or p_amount is null or not (p_amount between 0 and 9999999999.99)
    or p_amount<>round(p_amount,2) or p_payment_status is null or p_payment_status not in ('pending','paid') then
    raise exception 'Confirma el consentimiento de ambos clientes y revisa importe y estado';
  end if;
  select * into v_client from public.clients where user_id=v_owner and id=p_client_id;
  if not found then raise exception 'Selecciona un cliente registrado de tu negocio'; end if;
  v_payload:=jsonb_build_object('client',p_client_id,'source',p_source_assignment_id,'date',p_delivery_date,'amount',p_amount,'status',p_payment_status);
  perform pg_advisory_xact_lock(hashtextextended('netflix-manual:'||v_owner::text||':'||p_request_id::text,0));
  select * into v_request from private.netflix_manual_shares where owner_id=v_owner and request_id=p_request_id;
  if found then
    if v_request.payload<>v_payload then raise exception 'La solicitud ya se utilizó con otros datos'; end if;
    v_sale:=v_request.sale_id;
  else
    if p_delivery_date<>v_today then raise exception 'Cambió la fecha. Vuelve a sugerir un perfil'; end if;
    select inventory_account_id into v_account from public.client_account_assignments where id=p_source_assignment_id and user_id=v_owner;
    if v_account is null then raise exception 'Ese perfil ya no está disponible'; end if;
    -- Standard sales, store checkout, and cancellations lock the inventory row too.
    perform 1 from public.inventario_cuentas where id=v_account and user_id=v_owner for update;
    if not found then raise exception 'Esa cuenta ya no está disponible'; end if;
    select c.* into v_candidate from private.netflix_manual_share_candidates(v_owner,p_client_id,v_today,p_source_assignment_id) c
      where c.inventory_id=v_account;
    if not found then raise exception 'Ese perfil ya no está disponible. Vuelve a sugerir uno'; end if;
    insert into public.sales(user_id,client_id,inventory_account_id,delivery_type,client_name,service,profile_name,sale_date,amount,status,notes,is_manual_shared_profile)
      select v_owner,p_client_id,i.id,'profile',v_client.full_name,i.service,v_candidate.profile_name,v_today,p_amount,p_payment_status,'',true
      from public.inventario_cuentas i where i.id=v_account returning id into v_sale;
    insert into public.client_account_assignments(user_id,client_id,inventory_account_id,profile_name,starts_on,duration_days,notes,delivery_type,sale_id)
      values(v_owner,p_client_id,v_account,v_candidate.profile_name,v_today,28,'','profile',v_sale);
    insert into private.netflix_manual_shares(owner_id,request_id,source_assignment_id,sale_id,slot,payload)
      values(v_owner,p_request_id,p_source_assignment_id,v_sale,v_candidate.slot,v_payload);
  end if;
  select jsonb_build_object('sale_id',s.id,'client_name',s.client_name,'client_phone',v_client.phone,'service',s.service,
    'profile_name',a.profile_name,'delivery_type',s.delivery_type,'status',s.status,'expires_on',a.expires_on,'amount',s.amount,
    'access_username',k.username,'access_password',k.password,'is_manual_shared_profile',true)
    into v_receipt
    from public.sales s
    join public.client_account_assignments a on a.sale_id=s.id and a.user_id=v_owner and a.assignment_status='active'
    join private.inventory_account_credentials k on k.inventory_account_id=a.inventory_account_id
    where s.id=v_sale and s.user_id=v_owner and s.status<>'cancelled' and a.starts_on<=v_today and a.expires_on>=v_today
      and trim(coalesce(k.username,''))<>'' and trim(coalesce(k.password,''))<>''
    order by a.starts_on desc,a.id limit 1;
  if v_receipt is null then raise exception 'No se pudieron confirmar los accesos de la entrega'; end if;
  return v_receipt;
end;
$$;
revoke all on function public.create_netflix_manual_shared_sale(uuid,uuid,uuid,date,numeric,text,boolean) from public,anon;
grant execute on function public.create_netflix_manual_shared_sale(uuid,uuid,uuid,date,numeric,text,boolean) to authenticated;
