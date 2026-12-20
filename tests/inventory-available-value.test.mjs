import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { test } from "node:test";

if (!process.env.PGLITE_MODULE) throw new Error("Set PGLITE_MODULE to the local, isolated PGlite package entry point.");
const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
const stock = read("../supabase/migrations/20261130155459_client_distributor_portal.sql")
  .match(/create or replace function private\.store_inventory_stock\([\s\S]*?\$function\$;/i)[0];
const id = (n) => "11111111-1111-4111-8111-"+String(n).padStart(12,"0");
const [owner, other] = [id(1), id(2)];
const day = "(now() at time zone 'America/Mexico_City')::date";

test("values full and partial inventory, excludes unsellable stock and isolates owner", async () => {
  const db = new PGlite();
  const q = (sql, params = []) => db.query(sql, params);
  try {
    await db.exec(read("./netflix-manual-share-fixture.sql"));
    await db.exec(`
      alter table public.inventario_cuentas add column cost numeric;
      create or replace function public.has_permission(text) returns boolean language sql stable
        as $$ select current_setting('test.inventory_view',true)='yes' and $1='inventory_view' $$;
      grant usage on schema private to authenticated;
    `);
    await db.exec(stock);
    await db.exec(read("../supabase/migrations/20261220063839_inventory_available_value.sql"));
    const add = async (n, user, cost, status = "available", offset = 0, credential = true) => {
      await q(`insert into public.inventario_cuentas
        (id,user_id,service,profile_capacity,inventory_operational_status,purchase_date,duration,unit,customers,store_published,cost)
        values ($1,$2,'Netflix',5,$3,${day} + $4::integer,28,'days','[]',false,$5)`, [id(n),user,status,offset,cost]);
      if (credential) await q("insert into private.inventory_account_credentials values($1,$2,'fixture-only')", [id(n),n+"@example.test"]);
    };
    await add(10,owner,100);
    await add(11,owner,75);
    await add(12,owner,90);
    await add(13,owner,80,"reported");
    await add(14,owner,40,"available",-29);
    await add(15,owner,50,"available",1);
    await add(16,owner,25,"available",0,false);
    await add(17,owner,null);
    await add(18,other,999);
    await q(`insert into public.client_account_assignments
      (inventory_account_id,user_id,delivery_type,profile_name,starts_on,duration_days)
      values ($1,$3,'profile','Perfil 1',${day},28),
        ($1,$3,'profile','Perfil 2',${day},28),
        ($2,$3,'full_account','Cuenta completa',${day},28)`, [id(11),id(12),owner]);
    const auth = async (uid, allow) => q("select set_config('test.auth_uid',$1,false), set_config('test.inventory_view',$2,false)", [uid,allow]);
    const result = async () => (await q("select public.inventory_available_value() as value")).rows[0].value;
    await db.exec("set role authenticated");
    await auth(owner,"yes");
    assert.deepEqual(await result(), { invested_mxn: 145, missing_cost_accounts: 1 });
    await auth(other,"yes");
    assert.deepEqual(await result(), { invested_mxn: 999, missing_cost_accounts: 0 });
    await auth(id(999),"yes");
    assert.deepEqual(await result(), { invested_mxn: 0, missing_cost_accounts: 0 });
    await auth(owner,"no");
    await assert.rejects(result, { code: "42501" });
    await db.exec("reset role; set role anon");
    await assert.rejects(result, { code: "42501" });
  } finally {
    await db.close();
  }
});
