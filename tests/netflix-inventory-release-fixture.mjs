// Optional integration fixture. Set PGLITE_MODULE to the absolute path to PGlite's index.js.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
const { PGlite }=await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const db = new PGlite();
const sql = (s) => db.exec(s);
const one = async (s) => (await db.query(s)).rows[0].value;
const account='00000000-0000-0000-0000-000000000001', owner='00000000-0000-0000-0000-000000000002';
const assignment='00000000-0000-0000-0000-000000000003', sale='00000000-0000-0000-0000-000000000004';
await sql(`
create schema private; create schema auth; create schema cron;
create role anon; create role authenticated; create role service_role;
grant usage on schema private to authenticated;
create function auth.uid() returns uuid language sql stable as $$
 select nullif(current_setting('test.actor',true),'')::uuid $$;
create function public.has_permission(p text) returns boolean language sql stable as $$
 select p='inventory_edit' and current_setting('test.allowed',true)='yes' $$;
create table cron.jobs(name text, cadence text, command text);
create function cron.schedule(text,text,text) returns bigint language plpgsql as $$
 begin insert into cron.jobs values ($1,$2,$3); return 1; end $$;
create table public.inventario_cuentas(
  id uuid primary key,user_id uuid not null,service text,inventory_operational_status text,
  purchase_date date,duration int,unit text,customers jsonb,updated_at timestamptz,
  cost numeric,store_published boolean
);
create function private.stamp() returns trigger language plpgsql as $$begin
  new.updated_at := clock_timestamp(); return new;
end$$;
create trigger stamp before update on public.inventario_cuentas for each row execute function private.stamp();
create table public.client_account_assignments(id uuid primary key,inventory_account_id uuid,assignment_status text,expires_on date,sale_id uuid);
create table private.inventory_account_credentials(inventory_account_id uuid,user_id uuid);
create table private.store_portal_renewal_requests(assignment_id uuid,status text);
create table private.inventory_account_renewals(inventory_account_id uuid,actor_id uuid,previous_cycle jsonb,new_cycle jsonb,ended_assignment_ids uuid[]);
create function public.test_day() returns date language sql stable as $$
 select coalesce(nullif(current_setting('test.day',true),''),'2026-12-06')::date $$;
set test.actor='${owner}'; set test.allowed='yes';
`);
const source=await readFile(new URL('../supabase/migrations/20261206165000_netflix_inventory_release.sql',import.meta.url),'utf8');
await sql(source.replace("(statement_timestamp() at time zone 'America/Mexico_City')::date","public.test_day()"));
assert.equal(await one("select cadence value from cron.jobs"),"*/5 * * * *");
const seed = (exp=-1,clientExp=-1,service='Netflix',status='available') => sql(`
 set test.day='2026-12-06';
 truncate public.inventario_cuentas,public.client_account_assignments,private.inventory_account_credentials,
   private.store_portal_renewal_requests,private.inventory_account_renewals,private.netflix_inventory_release_queue;
 insert into public.inventario_cuentas values ('${account}','${owner}','${service}','${status}',
   test_day()-28+(${exp}),28,'days','["legacy"]','2026-10-01 00:00Z',155,true);
 insert into public.client_account_assignments values ('${assignment}','${account}','active',${clientExp === null?'null':`test_day()+(${clientExp})`},'${sale}');
 insert into private.inventory_account_credentials values ('${account}','${owner}');
`);
const confirm = (start='test_day()',old='(select purchase_date from inventario_cuentas)') =>
 one(`select public.confirm_netflix_inventory_renewal('${account}',${old},28,'days',${start}) value`);
const queue = (cancel=false) => one(`select public.get_or_cancel_netflix_inventory_release('${account}',${cancel}) value`);
const cron = async (d) => {
 await sql(`set test.day = '${d}'; update private.netflix_inventory_release_queue set check_after=now(); reset test.actor; `);
 const n = await one("select private.process_netflix_inventory_release_queue() value");
 await sql(`set test.actor = '${owner}';`);
 return n;
};
const state = () => one(`select jsonb_build_object('status',a.assignment_status,'sale',a.sale_id,
  'customers',i.customers,'cost',i.cost,'published',i.store_published,
  'audits',(select count(*) from private.inventory_account_renewals)) value
  from client_account_assignments a join inventario_cuentas i on i.id=a.inventory_account_id`);
const original={status:'active',sale,customers:['legacy'],cost:155,published:true,audits:0};
const released={...original,status:'ended',customers:[],audits:1};

await seed(0,1);
assert.equal(await cron('2026-12-06'),0,'without supplier confirmation nothing releases');
assert.equal(await confirm(),'waiting_last_day');
assert.equal((await queue()).starts_on,'2026-12-06');
assert.equal(await confirm('test_day()-1'),'already_queued');
assert.deepEqual(await state(),original);
assert.equal(await cron('2026-12-07'),0,'the client has the whole expiry day');
assert.deepEqual(await state(),original);
assert.equal(await cron('2026-12-08'),1,'release after the last customer day');
assert.deepEqual(await state(),released);
assert.equal(await queue(),null);
assert.equal(await cron('2026-12-08'),0,'idempotent background rerun');
assert.equal(await one("select actor_id::text value from private.inventory_account_renewals"),owner);
assert.equal(await one("select purchase_date::text value from public.inventario_cuentas"),'2026-12-06');

await seed(0,0); assert.equal(await confirm(),'waiting_last_day');
assert.equal((await queue(true)).state,'pending');
assert.equal(await cron('2026-12-07'),0); assert.deepEqual(await state(),original);

await seed(-1,-1); assert.equal(await confirm(),'renewed'); assert.deepEqual(await state(),released);
await seed(-2,-2); assert.equal(await confirm(),'before_cutoff');
await seed(1,-1); assert.equal(await confirm(),'not_due');
await seed(-1,-1,'ViX'); assert.equal(await confirm(),'ineligible');
await seed(-1,-1,'Netflix','reported'); assert.equal(await confirm(),'ineligible');
await seed(-1,null); assert.equal(await confirm(),'client_still_current'); assert.deepEqual(await state(),original);
await seed(-1,-1); assert.equal(await confirm('null'),'unconfirmed_cycle');
assert.equal(await confirm('test_day()+1'),'unconfirmed_cycle');
assert.equal(await confirm('test_day()', 'test_day()-30'),'stale');
await sql(`insert into private.store_portal_renewal_requests values ('${assignment}','approved')`);
assert.equal(await confirm(),'client_renewal_open'); assert.equal(await cron('2026-12-07'),0);
await sql("delete from private.store_portal_renewal_requests");
assert.equal(await cron('2026-12-07'),1);
await seed(); await sql("delete from private.inventory_account_credentials");
assert.equal(await confirm(),'missing_access'); assert.deepEqual(await state(),original);
await sql("set test.allowed='no'"); await assert.rejects(confirm(), {code:'42501'});
await sql("set test.allowed='yes'; set test.actor='00000000-0000-0000-0000-000000000099'"); await assert.rejects(confirm(), {code:'42501'});
assert.equal(await queue(),null); assert.equal(await queue(true),null);
assert.equal(await one("select has_function_privilege('anon','public.confirm_netflix_inventory_renewal(uuid,date,integer,text,date)','execute') value"),false);
assert.equal(await one("select has_function_privilege('authenticated','private.process_netflix_inventory_release_queue()','execute') value"),false);
await sql(`set test.actor='${owner}'; set test.allowed='yes'`);
const overrideSource = await readFile(new URL('../supabase/migrations/20261206181500_netflix_inventory_full_release.sql',import.meta.url),'utf8');
await sql(overrideSource.replace("(statement_timestamp() at time zone 'America/Mexico_City')::date","public.test_day()"));
const full = (ack=true,start='test_day()',prior='(select purchase_date from inventario_cuentas)') =>
 one(`select public.confirm_netflix_inventory_full_release('${account}',${prior},28,'days',${start},${ack}) value`);

await seed(0, 3);
assert.equal(await confirm(),'waiting_last_day','old workflow queues');
assert.equal(await cron('2026-12-06'),0,'no existing confirmation is retroactively upgraded');
assert.deepEqual(await state(),original);
assert.equal(await full(false),'acknowledgment_required');
assert.equal(await full('null'),'acknowledgment_required');
assert.deepEqual(await state(),original);
assert.equal(await full(),'renewed','explicit full release on last day with active clients');
assert.deepEqual(await state(),released);
assert.equal(await queue(),null,'the previous queued authorization is consumed');
assert.equal(await cron('2026-12-07'),0,'old scheduler has no duplicate work');
assert.equal(await one("select expires_on::text value from public.client_account_assignments"),'2026-12-09');
assert.equal(await one("select new_cycle->>'source' value from private.inventory_account_renewals"),'confirmed_netflix_full_release');
assert.equal(await full(true,'test_day()',"date '2026-11-08'"),'stale');

await seed(-1,4);
assert.equal(await full(),'renewed'); assert.deepEqual(await state(),released);
await seed(-2,-2); assert.equal(await full(),'before_cutoff');
await seed(1,-1); assert.equal(await full(),'not_due');
await seed(-1,-1,'ViX'); assert.equal(await full(),'ineligible');
await seed(-1,-1,'Netflix','reported'); assert.equal(await full(),'ineligible');
await seed(); assert.equal(await full(true,'null'),'unconfirmed_cycle');
await sql(`insert into private.store_portal_renewal_requests values ('${assignment}','pending')`);
assert.equal(await full(),'client_renewal_open'); assert.deepEqual(await state(),original);
await seed(); await sql("delete from private.inventory_account_credentials");
assert.equal(await full(),'missing_access'); assert.deepEqual(await state(),original);
await sql("set test.allowed='no'"); await assert.rejects(full(), {code:'42501'});
await sql("set test.allowed='yes'; set test.actor='00000000-0000-0000-0000-000000000099'"); await assert.rejects(full(), {code:'42501'});
assert.equal(await one("select has_function_privilege('anon','public.confirm_netflix_inventory_full_release(uuid,date,integer,text,date,boolean)','execute') value"),false);
assert.equal(await one("select has_function_privilege('authenticated','private.release_confirmed_netflix_cycle_mode(uuid,uuid,timestamptz,date,integer,text,uuid,boolean)','execute') value"),false);
await db.close();
console.log('Verified full release: old queue preserved, explicit confirmation, live term closed, unchanged history, permissions and replay.');
