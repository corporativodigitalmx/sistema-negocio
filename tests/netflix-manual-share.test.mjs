import { strict as assert } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";

if (!process.env.PGLITE_MODULE) throw new Error("Set PGLITE_MODULE to the local, isolated PGlite package entry point.");
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const read = (path) => readFileSync(new URL(path, import.meta.url),"utf8");
const db = new PGlite();
const migrations = new URL("../supabase/migrations/",import.meta.url);
const migrationName = readdirSync(migrations).find(name=>name.endsWith("_netflix_manual_shared_delivery.sql"));
const stock = read("../supabase/migrations/20261130155459_client_distributor_portal.sql")
  .match(/create or replace function private\.store_inventory_stock\([\s\S]*?\$function\$;/i)[0];
const id = (n) => "11111111-1111-4111-8111-"+String(n).padStart(12,"0");
const q = async (sql, params=[]) => (await db.query(sql,params)).rows;
const [owner,other,newClient,secondClient] = [1,2,10,11].map(id);
const businessDate = "(now() at time zone 'America/Mexico_City')::date";
const [account,account2,storeAccount,vixAccount,openAccount] = [200,201,202,203,204].map(id);
const suggestion = async (c) => (await q("select public.suggest_netflix_manual_shared_profile($1) as result",[c]))[0].result;
const create = async (request,c,source,consent=true) =>
  (await q("select public.create_netflix_manual_shared_sale($1,$2,$3,"+businessDate+",55.5,'pending',$4) as result",[request,c,source,consent]))[0].result;
const setting = (key,value) => q("select set_config($1,$2,false)",[key,value]);
try {
  await db.exec(read("./netflix-manual-share-fixture.sql"));
  await db.exec(stock);
  await db.exec(readFileSync(new URL(migrationName,migrations),"utf8"));
  await q("insert into auth.users values($1),($2)",[owner,other]);
  for(const n of [10,11,12,13,14,15,16]) await q("insert into public.clients values($1,$2,$3,'5550000000')",[id(n),owner,"Test "+n]);
  await q("insert into public.clients values($1,$2,'Otro usuario','5550000001')",[id(17),other]);
  for(const [idx,item,service,count] of [[0,account,"Netflix",5],[1,account2,"Netflix",5],[2,storeAccount,"Netflix",5],[3,vixAccount,"ViX",5],[4,openAccount,"Netflix",4]]) {
    await q("insert into public.inventario_cuentas values($1,$2,$3,5,'available',"+businessDate+",28,'days','[]',$4,$3,'',40,45,80,90,true,now())",[item,owner,service,"Account "+idx]);
    await q("insert into private.inventory_account_credentials values($1,$2,'fixture-only')",[item,"test-"+idx+"@example.test"]);
    for(let n=1;n<=count;n++) {
      const sale=id(1000+idx*10+n), client=id(11+n), profile="Perfil "+n;
      await q("insert into public.sales(id,user_id,client_id,inventory_account_id,delivery_type,client_name,service,profile_name,sale_date,amount,status,notes) values($1,$2,$3,$4,'profile','Cliente viejo',$5,$6,"+businessDate+",45,'paid','')",[sale,owner,client,item,service,profile]);
      await q("insert into public.client_account_assignments(id,user_id,client_id,inventory_account_id,delivery_type,profile_name,starts_on,duration_days,sale_id) values($1,$2,$3,$4,'profile',$5,"+businessDate+",28,$6)",[id(1100+idx*10+n),owner,client,item,profile,sale]);
      if(idx===2) await q("insert into private.store_wallet_entries values($1,'purchase_balance')",[sale]);
    }
  }
  await setting("test.auth_uid",owner); await setting("test.sales_edit","yes");
  await db.exec("set role authenticated");
  const s=await suggestion(newClient);
  assert.match(s.profile_name,/^Perfil [345]$/);
  assert.equal(s.access_password,undefined);
  await assert.rejects(()=>create(id(500),newClient,s.source_assignment_id,false),/consentimiento/);
  const result=await create(id(500),newClient,s.source_assignment_id);
  assert.equal(result.profile_name,s.profile_name);
  assert.equal(result.client_name,"Test 10");
  assert.equal(result.access_password,"fixture-only");
  assert.equal(result.is_manual_shared_profile,true);
  assert.equal((await create(id(500),newClient,s.source_assignment_id)).sale_id,result.sale_id);
  await assert.rejects(()=>create(id(501),secondClient,s.source_assignment_id),/disponible/);
  await assert.rejects(()=>create(id(502),newClient,id(1123)),/disponible/);
  await assert.rejects(()=>create(id(503),newClient,id(1133)),/disponible/);
  await assert.rejects(()=>create(id(504),newClient,id(1143)),/disponible/);
  const next=await suggestion(secondClient);
  assert.notEqual(next.profile_name,s.profile_name);
  const second=await create(id(505),secondClient,next.source_assignment_id);
  assert.notEqual(second.sale_id,result.sale_id);
  assert.equal(await suggestion(newClient),null);
  await setting("test.sales_edit","no");
  await assert.rejects(()=>suggestion(newClient),/permiso/);
  await setting("test.sales_edit","yes"); await setting("test.auth_uid",other);
  await assert.rejects(()=>suggestion(newClient),/cliente registrado/);
  assert.equal(await suggestion(id(17)),null);
  await assert.rejects(()=>q("select * from private.netflix_manual_shares"),/permission denied/);
  await db.exec("reset role");
  const affected=await q("select inventory_account_id, profile_name from public.sales where is_manual_shared_profile");
  assert.equal(affected.length,2);
  for(const {inventory_account_id,profile_name} of affected){
    assert.equal((await q("select count(*)::integer as n from public.client_account_assignments where inventory_account_id=$1 and profile_name=$2 and assignment_status='active'",[inventory_account_id,profile_name]))[0].n,2);
    assert.equal((await q("select available_profiles from private.store_inventory_stock($1,"+businessDate+",false,true,'Netflix',$2)",[owner,inventory_account_id]))[0].available_profiles,0);
  }
  await q("update public.client_account_assignments set assignment_status='ended' where sale_id=$1",[result.sale_id]);
  await q("update public.sales set status='cancelled' where id=$1",[result.sale_id]);
  await setting("test.auth_uid",owner);
  await db.exec("set role authenticated");
  assert.ok(await suggestion(newClient));
  await assert.rejects(()=>create(id(500),newClient,s.source_assignment_id),/confirmar los accesos/);
  console.log("SQL: consent, tenant permissions, shop exclusion, one extra slot, rotation, retry and cancellation all pass.");
} finally { await db.close(); }
