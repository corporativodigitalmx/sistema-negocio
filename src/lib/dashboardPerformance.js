const storeMarkers = new Set([
  "Compra de tienda a crédito autorizado.", "Compra de tienda pagada con saldo.",
  "Solicitud de compra en tienda: pendiente de pago.",
  "Solicitud de compra en tienda: pago confirmado y entrega asignada.",
]);
// Checkout writes an exact marker; the customer or payment method alone does not identify the channel.
export const isStoreSale = (sale) => storeMarkers.has(sale.notes);

const dateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Mexico_City", year: "numeric", month: "2-digit", day: "2-digit",
});
const iso = (d) => d.toISOString().slice(0, 10);
const dateAt = (day) => new Date(day + "T12:00:00Z");
export const shiftDay = (day, offset) => {
  const date = dateAt(day);
  date.setUTCDate(date.getUTCDate() + offset);
  return iso(date);
};
export function dashboardPeriods(now = new Date()) {
  const { year, month, day: digit } = Object.fromEntries(dateFormatter.formatToParts(now).map(({ type, value }) => [type, value]));
  const day = year + "-" + month + "-" + digit;
  const monday = shiftDay(day, -((dateAt(day).getUTCDay() + 6) % 7));
  return { today: [day, day], week: [monday, shiftDay(monday, 6)],
    month: [day.slice(0, 7) + "-01", iso(new Date(Date.UTC(Number(year), Number(month), 0)))],
  };
}

const known = {
  netflix: ["Netflix", "N", "rose"], disney: ["Disney+", "D+", "violet"], "disney+": ["Disney+", "D+", "violet"],
  prime: ["Prime Video", "P", "blue"], "prime video": ["Prime Video", "P", "blue"],
  "amazon prime": ["Prime Video", "P", "blue"], "amazon prime video": ["Prime Video", "P", "blue"],
  spotify: ["Spotify", "S", "green"], max: ["Max", "M", "violet"], "hbo max": ["Max", "M", "violet"],
  "youtube premium": ["YouTube Premium", "Y", "rose"], vix: ["ViX", "V", "amber"], "vix+": ["ViX", "V", "amber"],
};
const normalize = (name) => String(name || "").trim().replace(/\s+/g, " ");
const platform = (name) => {
  const label = normalize(name) || "Sin plataforma", key = label.toLowerCase();
  return Object.hasOwn(known, key) ? known[key] : [label, label[0].toUpperCase(), "blue"];
};
const amount = (n) => Number.isFinite(Number(n)) ? Number(n) : 0;
const within = (day, [start, end]) => day >= start && day <= end;
function allocatedCost(sale, account) {
  if (!account || account.cost == null || account.cost === "" || !Number.isFinite(Number(account.cost)) || Number(account.cost) < 0) return null;
  const type = sale.delivery_type || (normalize(sale.profile_name).toLowerCase() === "cuenta completa" ? "full_account" : "profile");
  const capacity = Number(account.profile_capacity);
  if (type === "full_account") return Number(account.cost);
  if (type === "profile" && Number.isInteger(capacity) && capacity > 0) return Number(account.cost) / capacity;
  return null;
}

export function summarizePerformance(sales, accounts, supplierPayments, period) {
  const accountById = new Map(accounts.map((item) => [item.id, item]));
  const groups = new Map(), storeRows = [];
  let salesTotal = 0, storeTotal = 0, missingCount = 0, costsTotal = 0;
  for (const sale of sales) {
    if (sale.status === "cancelled" || !within(sale.sale_date, period)) continue;
    const account = accountById.get(sale.inventory_account_id);
    const [label, glyph, tone] = platform(account?.service || sale.service);
    const key = label.toLowerCase();
    const group = groups.get(key) || { label, glyph, tone, sales: 0, costs: 0, missing: 0, storeSales: 0, storeCount: 0 };
    const price = amount(sale.amount), cost = allocatedCost(sale, account);
    salesTotal += price;
    group.sales += price;
    if (cost === null) { missingCount += 1; group.missing += 1; }
    else { costsTotal += cost; group.costs += cost; }
    if (isStoreSale(sale)) {
      storeTotal += price; group.storeSales += price; group.storeCount += 1;
      storeRows.push(sale);
    }
    groups.set(key, group);
  }
  const supplierCost = supplierPayments.filter((p) => within(p.paid_at, period)).reduce((sum,p) => sum + amount(p.amount), 0);
  const platforms = [...groups.values()].map((g) => ({ ...g, gain: g.sales - g.costs })).sort((a,b) => b.sales-a.sales || a.label.localeCompare(b.label,"es-MX"));
  return { salesTotal, storeTotal, directTotal: salesTotal-storeTotal, gain: salesTotal-costsTotal-supplierCost, supplierCost,
    missingCount, platforms, storeRows, storePlatforms: platforms.filter((g) => g.storeCount).sort((a,b) => b.storeSales-a.storeSales) };
}

export function accountExpiry(account) {
  if (account.inventory_operational_status === "replaced" || !account.purchase_date) return null;
  const purchase = dateAt(account.purchase_date);
  const duration = Number(account.duration ?? 28);
  if (!Number.isFinite(purchase.getTime()) || !Number.isInteger(duration) || duration < 0) return null;
  if (account.unit !== "months" && account.unit !== "years") return shiftDay(account.purchase_date,duration);
  const originalDay = purchase.getUTCDate();
  purchase.setUTCDate(1);
  purchase.setUTCMonth(purchase.getUTCMonth() + duration * (account.unit === "years" ? 12 : 1));
  const end = new Date(Date.UTC(purchase.getUTCFullYear(),purchase.getUTCMonth()+1,0)).getUTCDate();
  purchase.setUTCDate(Math.min(originalDay,end));
  return iso(purchase);
}
