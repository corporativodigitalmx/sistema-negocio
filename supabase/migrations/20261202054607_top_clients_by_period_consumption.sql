create function private.top_clients_by_consumption(p_start date, p_end date)
returns table (client_id uuid, client_name text, purchase_count bigint, total_amount numeric)
language plpgsql stable security definer
set search_path = pg_catalog
as $$
declare
  workspace_id uuid := auth.uid();
begin
  if workspace_id is null or not (public.has_permission('clients_view') or public.has_permission('clients_edit')) then
    raise exception 'No tienes permiso para consultar el consumo de clientes.' using errcode = '42501';
  end if;
  if p_start is null or p_end is null or p_end < p_start or p_end - p_start > 30 then
    raise exception 'Elige un periodo de 1 a 31 días.' using errcode = '22023';
  end if;

  return query
  with purchases as (
    select s.client_id, s.amount
    from public.sales as s
    where s.user_id = workspace_id and s.sale_date between p_start and p_end
      and s.status <> 'cancelled' and s.procedure_order_id is null
    union all
    select o.client_id, o.amount
    from public.client_procedure_orders as o
    where o.user_id = workspace_id and o.order_date between p_start and p_end
      and o.status <> 'cancelled'
  )
  select c.id, c.full_name::text, count(*), sum(p.amount)::numeric
  from purchases as p
  join public.clients as c on c.id = p.client_id and c.user_id = workspace_id
  group by c.id, c.full_name
  having sum(p.amount) > 0
  order by sum(p.amount) desc, c.full_name, c.id
  limit 5;
end;
$$;

create function public.top_clients_by_consumption(p_start date, p_end date)
returns table (client_id uuid, client_name text, purchase_count bigint, total_amount numeric)
language sql stable security invoker
set search_path = pg_catalog
as $$
  select * from private.top_clients_by_consumption(p_start, p_end);
$$;

revoke all on function private.top_clients_by_consumption(date, date) from public, anon;
revoke all on function public.top_clients_by_consumption(date, date) from public, anon;
grant execute on function private.top_clients_by_consumption(date, date) to authenticated;
grant execute on function public.top_clients_by_consumption(date, date) to authenticated;
