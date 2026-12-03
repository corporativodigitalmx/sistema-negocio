import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, Boxes, CircleAlert, CreditCard, RefreshCw, ShoppingBag, Users } from "lucide-react";
import { Link } from "react-router-dom";
import { supabase } from "../lib/supabaseClient";
import { accountExpiry, dashboardPeriods, isStoreSale, shiftDay, summarizePerformance } from "../lib/dashboardPerformance";
import "./Operational.css";
import "./Dashboard.css";

const currency = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
const money = (n) => currency.format(n);
const dateLabel = (day) => new Date(day + "T12:00:00Z").toLocaleDateString("es-MX", { day: "numeric", month: "short", timeZone: "UTC" });
const dateRange = ([start,end]) => start === end ? dateLabel(start) : dateLabel(start) + " al " + dateLabel(end);
const percent = (n) => new Intl.NumberFormat("es-MX", { style: "percent", maximumFractionDigits: 0 }).format(n);
const PAGE_SIZE = 500;

async function dashboardRows(table, columns, userId, signal) {
  const rows = [];
  let cursor;
  while (true) {
    let query = supabase.from(table).select(columns).eq("user_id",userId).order("id").limit(PAGE_SIZE);
    if (cursor) query = query.gt("id",cursor);
    const { data,error } = await query.abortSignal(signal);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE_SIZE) return rows;
    cursor = data.at(-1).id;
  }
}

export default function Dashboard({ user, can }) {
  const [period,setPeriod] = useState("month"), [reload,setReload] = useState(0), [state,setState] = useState({loading:true,data:null,error:false});
  const requestNumber = useRef(0);
  useEffect(() => {
    const controller = new AbortController(), version = ++requestNumber.current;
    async function load() {
      try {
        const get = (table,fields) => dashboardRows(table,fields,user.id,controller.signal);
        const [clients,accounts,sales,payments,supplierPayments] = await Promise.all([
          get("clients","id"),
          get("inventario_cuentas","id,service,account_label,purchase_date,duration,unit,inventory_operational_status,cost,profile_capacity"),
          get("sales","id,created_at,client_name,service,amount,status,sale_date,inventory_account_id,delivery_type,profile_name,notes"),
          get("payments","id,amount,sale_id"),
          get("procedure_supplier_payments","id,amount,paid_at"),
        ]);
        sales.sort((a,b) => b.sale_date.localeCompare(a.sale_date) || b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
        if (version === requestNumber.current && !controller.signal.aborted) setState({loading:false,error:false,data:{clients,accounts,sales,payments,supplierPayments}});
      } catch {
        if (version === requestNumber.current && !controller.signal.aborted) setState((old) => ({...old,loading:false,error:true}));
      }
    }
    void load();
    return () => controller.abort();
  },[user.id,reload]);
  const dates = dashboardPeriods();
  const [start,end] = dates[period];
  const { loading,data,error } = state;
  const summary = useMemo(() => data ? summarizePerformance(data.sales,data.accounts,data.supplierPayments,[start,end]) : null,[data,start,end]);
  function refresh() { setState((old) => ({...old,loading:true,error:false})); setReload((n) => n+1); }
  const payMap = new Map();
  let paid = 0;
  for (const row of data?.payments || []) { const value = Number(row.amount); paid += value; payMap.set(row.sale_id,(payMap.get(row.sale_id)||0)+value); }
  const outstanding = data?.sales.reduce((sum,sale) => sale.status === "pending" ? sum+Math.max(0,Number(sale.amount)-(payMap.get(sale.id)||0)) : sum,0);
  const today = dates.today[0], nextWeek = shiftDay(today,7);
  const expiring = (data?.accounts || []).map((account) => ({...account,expires:accountExpiry(account)}))
    .filter((account) => account.expires && account.expires>=today && account.expires<=nextWeek).sort((a,b)=>a.expires.localeCompare(b.expires));
  const who = user.user_metadata?.full_name || user.email?.split("@")[0] || "tu cuenta";
  return <main className="op-page dashboard-live dash-performance">
    <header className="dash-header">
      <div><p className="dash-kicker">RESUMEN DEL NEGOCIO</p><h1>Rendimiento del negocio</h1><p>Hola, {who}. Revisa qué vendes, cuánto ganas y de dónde vienen tus ventas.</p></div>
      <div className="dash-tools">
        <div className="dash-period" role="group" aria-label="Periodo de ventas">{[["today","Hoy"],["week","Semana"],["month","Mes"]].map(([id,label])=>
          <button type="button" key={id} aria-pressed={period===id} onClick={()=>setPeriod(id)}>{label}</button>)}</div>
        <button type="button" className="dash-refresh" onClick={refresh} disabled={loading}><RefreshCw size={16}/><span>{loading?"Actualizando…":"Actualizar"}</span></button>
      </div>
    </header>
    <p className="dash-range">{dateRange([start,end])} · MXN</p>
    {error && <p className="op-notice error" role="alert">{data?"No se pudieron actualizar los datos. Se muestra la última carga.":"No se pudieron cargar los datos del Dashboard."} <button type="button" onClick={refresh}>Reintentar</button></p>}
    {!summary && !error && <p className="op-notice" role="status">Cargando ventas e indicadores…</p>}
    {summary && <>
      <div className="dash-metrics">
        <Metric label="Ventas totales" value={money(summary.salesTotal)} detail="Directas + tienda en línea" tone="sales"/>
        <Metric label="Ganancia estimada" value={money(summary.gain)} detail={summary.missingCount ? summary.missingCount===1 ? "1 venta con costo pendiente" : summary.missingCount+" ventas con costo pendiente" : "Después de los costos registrados"} tone={summary.gain<0?"loss":"gain"}/>
        <Metric label="Ventas de la tienda" value={money(summary.storeTotal)} detail={summary.storeRows.length+(summary.storeRows.length===1 ? " venta registrada" : " ventas registradas")+" · Incluidas en el total"}/>
      </div>
      <div className="dash-overview">
        <Platforms rows={summary.platforms}/>
        <StorePerformance summary={summary}/>
      </div>
      <p className="dash-finance-note">Las ventas canceladas no se cuentan. La ganancia por plataforma descuenta el costo de la cuenta completa o la parte proporcional del perfil. {summary.supplierCost!==0 && <>La ganancia total también resta {money(summary.supplierCost)} en pagos a proveedores de trámites del periodo, sin asignarlos a plataformas. </>}{summary.missingCount>0 && <strong>La ganancia es provisional: hay ventas sin un costo registrado.</strong>}</p>
      <div className="dash-operational" aria-label="Indicadores operativos">
        <Metric label="Por cobrar" value={money(outstanding)} detail="Saldo pendiente de ventas" tone="attention"/>
        <Metric label="Clientes" value={data.clients.length} detail="Registrados"/>
        <Metric label="Cuentas" value={data.accounts.length} detail="En inventario"/>
        <Metric label="Pagos registrados" value={money(paid)} detail="Histórico"/>
      </div>
      <div className="op-dashboard-grid">
        <section className="op-table-card"><header><h2>Ventas recientes</h2>{can("sales_view")&&<Link to="/ventas">Ver ventas <ArrowUpRight size={14}/></Link>}</header>
          {data.sales.length ? <SalesTable rows={data.sales.slice(0,8)}/> : <p className="op-empty">Todavía no hay ventas registradas.</p>}
        </section>
        <section className="op-table-card"><header><h2>Cuentas por vencer</h2>{can("accounts_view")&&<Link to="/cuentas">Ver cuentas <ArrowUpRight size={14}/></Link>}</header>
          {expiring.length ? <ul className="dash-expiry">{expiring.slice(0,8).map((a)=><li key={a.id}><span><b>{a.service}</b><small>{a.account_label}</small></span><time dateTime={a.expires}>{dateLabel(a.expires)}</time></li>)}</ul>:<p className="op-empty">No hay cuentas por vencer en los próximos 7 días.</p>}
          {expiring.length>8&&<p className="dash-finance-note">{expiring.length} cuentas por vencer en total.</p>}
        </section>
      </div>
    </>}
    <nav className="op-quick-links" aria-label="Atajos del Dashboard">
      {can("clients_view")&&<Link to="/clientes"><Users/> Clientes</Link>}
      {can("inventory_view")&&<Link to="/inventario"><Boxes/> Inventario</Link>}
      {can("sales_view")&&<Link to="/ventas"><ArrowUpRight/> {can("sales_edit")?"Registrar venta":"Ventas"}</Link>}
      {can("payments_view")&&<Link to="/pagos"><CreditCard/> {can("payments_edit")?"Capturar pago":"Pagos"}</Link>}
    </nav>
  </main>;
}

function Metric({label,value,detail,tone=""}) {
  return <article className={"dash-metric "+tone}><small>{label}</small><strong>{value}</strong>{detail&&<p>{detail}</p>}</article>;
}

function Platforms({ rows }) {
  const max = Math.max(1,...rows.flatMap((row)=>[Math.abs(row.sales),Math.abs(row.gain)]));
  return <section className="dash-card dash-platforms" aria-labelledby="dash-platform-title">
    <p className="dash-kicker">RENDIMIENTO · TODOS LOS CANALES</p><h2 id="dash-platform-title">Ventas y ganancia por plataforma</h2>
    <p className="dash-sub">Comparación en pesos mexicanos</p>
    {!rows.length ? <p className="op-empty">No hay ventas registradas en este periodo.</p> : <>
      <div className="dash-legend"><span>Ventas</span><span>Ganancia estimada</span></div>
      <ul className="dash-platform-list">{rows.map((row)=><li key={row.label} className="dash-platform-row">
        <div className="dash-platform-brand"><span className={"dash-brand "+row.tone} aria-hidden="true">{row.glyph}</span><strong>{row.label}</strong></div>
        <div className="dash-bars">
          <Bar label="Ventas" value={row.sales} max={max} tone="sales"/>
          <Bar label="Ganancia estimada" value={row.gain} max={max} tone={row.gain<0?"loss":"gain"}/>
          {row.missing>0&&<span className="dash-cost-warning"><CircleAlert size={12}/> {row.missing} {row.missing===1?"venta sin costo":"ventas sin costo"}</span>}
        </div>
      </li>)}</ul>
    </>}
  </section>;
}

function Bar({ label,value,max,tone }) {
  return <div className={"dash-bar "+tone}><span className="dash-bar-track" aria-hidden="true"><i style={{width:(Math.abs(value)/max*100)+"%"}}/></span><span><span className="dash-sr">{label}: </span>{money(value)}</span></div>;
}

function StorePerformance({ summary }) {
  const {salesTotal,storeTotal,directTotal,storeRows,storePlatforms} = summary;
  const validShare = salesTotal>0 && storeTotal>=0 && directTotal>=0;
  const share = validShare ? storeTotal/salesTotal : null;
  return <section className="dash-card dash-store" aria-labelledby="dash-store-title">
    <p className="dash-kicker"><ShoppingBag size={14}/> CANAL EN LÍNEA</p><h2 id="dash-store-title">Ventas de la tienda</h2>
    <strong className="dash-store-total">{money(storeTotal)}</strong><p className="dash-sub">{storeRows.length} {storeRows.length===1?"venta registrada":"ventas registradas"} en el periodo</p>
    <section className="dash-channel" aria-labelledby="dash-channel-title">
      <h3 id="dash-channel-title">Ventas por canal</h3>
      <div className="dash-channel-body">
        <div className={"dash-ring"+(share===null?" empty":"")} style={{"--share":((share??0)*100)+"%"}} aria-hidden="true"><div><b>{share===null?"—":percent(share)}</b><small>en línea</small></div></div>
        <dl>
          <div className="dash-channel-direct"><dt>Ventas directas</dt><dd>{money(directTotal)} {share!==null&&<small>{percent(1-share)}</small>}</dd></div>
          <div className="dash-channel-store"><dt>Tienda en línea</dt><dd>{money(storeTotal)} {share!==null&&<small>{percent(share)}</small>}</dd></div>
        </dl>
      </div>
    </section>
    {storePlatforms.length ? <>
      <h3 className="dash-store-platform-title">Ventas en línea por plataforma</h3>
      <ul className="dash-store-list">{storePlatforms.map((item)=><li key={item.label}><span>{item.label}</span><b>{money(item.storeSales)}</b></li>)}</ul>
      <details className="dash-store-details"><summary>Ver ventas de la tienda</summary><ul className="dash-store-list">
        {storeRows.map((sale)=><li key={sale.id}><span>{sale.service}<small>{dateLabel(sale.sale_date)} · {statusLabel(sale.status)}</small></span><b>{money(Number(sale.amount))}</b></li>)}
      </ul></details>
    </> : <p className="dash-no-store">Todavía no hay ventas de la tienda en este periodo.</p>}
  </section>;
}

const statusLabel = (status) => ({pending:"Por cobrar",paid:"Pagada",cancelled:"Cancelada"})[status]||status;
function SalesTable({ rows }) {
  return <div className="op-table-wrap"><table><thead><tr><th>Fecha</th><th>Cliente</th><th>Servicio</th><th>Importe</th><th>Estado</th></tr></thead><tbody>
    {rows.map((s)=><tr key={s.id}><td data-label="Fecha">{dateLabel(s.sale_date)}</td><td data-label="Cliente">{s.client_name}</td><td data-label="Servicio">{s.service}<small>{isStoreSale(s)?"Tienda en línea":"Directa"}</small></td><td data-label="Importe">{money(Number(s.amount))}</td><td data-label="Estado"><span className={"op-status "+s.status}>{statusLabel(s.status)}</span></td></tr>)}
  </tbody></table></div>;
}
