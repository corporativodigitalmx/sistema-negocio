-- Isolated database only. Models the fields and shop stock used by the migration.
create role anon;
create role authenticated;
create schema auth;
create schema private;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as
$$ select nullif(current_setting('test.auth_uid',true),'')::uuid $$;
create function public.has_permission(text) returns boolean language sql stable as
$$ select current_setting('test.sales_edit',true)='yes' and $1='sales_edit' $$;
create function public.client_delivery_duration_days(text) returns integer language sql immutable as $$select 28$$;
create table public.clients (id uuid primary key,user_id uuid not null,full_name text,phone text);
create table public.inventario_cuentas (id uuid primary key,user_id uuid not null,service text,
  profile_capacity integer,inventory_operational_status text,purchase_date date,duration integer,unit text,customers jsonb,account_label text,
  store_title text,store_description text,store_reseller_profile_price numeric,store_public_profile_price numeric,store_reseller_account_price numeric,
  store_public_account_price numeric,store_published boolean,created_at timestamptz);
create table public.sales (id uuid primary key default gen_random_uuid(),user_id uuid,client_id uuid,inventory_account_id uuid,
  delivery_type text,client_name text,service text,profile_name text,sale_date date,amount numeric,status text,notes text);
create table public.client_account_assignments (id uuid primary key default gen_random_uuid(),user_id uuid,client_id uuid,inventory_account_id uuid,
  profile_name text,starts_on date,duration_days integer,expires_on date generated always as (starts_on+duration_days) stored,
  notes text,delivery_type text,sale_id uuid,assignment_status text default 'active');
create table private.inventory_account_credentials (inventory_account_id uuid primary key,username text,password text);
create table private.store_wallet_entries(sale_id uuid,kind text);
create table private.store_portal_customer_prices(customer_user_id uuid,service text,delivery_type text,price numeric);
