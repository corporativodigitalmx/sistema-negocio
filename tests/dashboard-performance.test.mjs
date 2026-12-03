import { test } from "node:test";
import assert from "node:assert/strict";
import { accountExpiry, dashboardPeriods, isStoreSale, summarizePerformance } from "../src/lib/dashboardPerformance.js";

test("splits the two channels once, groups platform aliases, and shows missing costs", () => {
  const date = "2026-12-02";
  const rows = [
    { id:"1", service:"NETFLIX", sale_date:date, status:"paid", amount:40, delivery_type:"profile", inventory_account_id:"a" },
    { id:"2", service:"Netflix", sale_date:date, status:"pending", amount:180, delivery_type:"full_account", inventory_account_id:"a", notes:"Compra de tienda a crédito autorizado." },
    { id:"3", service:"Spotify", sale_date:date, status:"paid", amount:55, notes:"Compra de tienda pagada con saldo." },
    { id:"4", service:"Netflix", sale_date:date, status:"cancelled", amount:90, notes:"Compra de tienda pagada con saldo." },
    { id:"5", service:"Netflix", sale_date:"2026-11-30", status:"paid", amount:99, notes:"Compra de tienda pagada con saldo." },
    { id:"6", service:"Spotify", sale_date:date, status:"paid", amount:10, notes:"Cliente menciona Compra de tienda pagada con saldo." },
    { id:"7", service:"Prime Video", sale_date:date, status:"paid", amount:20, inventory_account_id:"b" },
  ];
  const totals = summarizePerformance(rows,[{id:"a",service:"Netflix",cost:100,profile_capacity:5},{id:"b",service:"Prime Video",cost:0,profile_capacity:3}],[{amount:15,paid_at:date}],[date,date]);
  assert.equal(totals.salesTotal,305);
  assert.equal(totals.storeTotal,235);
  assert.equal(totals.directTotal,70);
  assert.equal(totals.gain,170);
  assert.equal(totals.missingCount,2);
  assert.deepEqual(totals.storeRows.map(r=>r.id),["2","3"]);
  assert.deepEqual(totals.platforms.map(({label,sales,gain,missing})=>[label,sales,gain,missing]), [["Netflix",220,100,0],["Spotify",65,65,2],["Prime Video",20,20,0]]);
  assert.equal(isStoreSale({notes:"Solicitud de compra en tienda: pago confirmado y entrega asignada."}),true);
});
test("business dates follow Mexico and expiration respects month boundaries", () => {
  assert.deepEqual(dashboardPeriods(new Date("2026-12-03T02:00:00Z")),{
    today:["2026-12-02","2026-12-02"], week:["2026-11-30","2026-12-06"], month:["2026-12-01","2026-12-31"],
  });
  assert.equal(accountExpiry({purchase_date:"2026-01-31",duration:1,unit:"months"}),"2026-02-28");
  assert.equal(accountExpiry({inventory_operational_status:"replaced",purchase_date:"2026-12-01",duration:5}),null);
});
