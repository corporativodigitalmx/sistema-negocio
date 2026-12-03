import { useEffect, useState } from "react";
import { ArrowLeft, ArrowRight, Check, ChevronDown, Info, Minus, Plus, Search, ShoppingCart, Trash2 } from "lucide-react";
import { supabase } from "../lib/supabaseClient";
import "./SalesCheckout.css";

const labels = { profile: "Perfil", full_account: "Cuenta completa" };
const formats = ["profile", "full_account"];
const currency = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
const money = (value) => currency.format(value);
const normalize = (value) => value?.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLocaleLowerCase("es-MX");
const identities = {
  netflix: ["N", "netflix"], max: ["max", "max"], spotify: ["≋", "spotify"],
  "prime video": ["▸", "prime"], "disney+": ["D+", "disney"],
  vix: ["V", "vix"], crunchyroll: ["C", "vix"],
};
function identity(service) { return identities[normalize(service)] ?? [service.slice(0, 1), "generic"]; }

function PlatformMark({ service }) {
  const [glyph, style] = identity(service);
  return <span className={`sc-platform-mark sc-${style}`} aria-hidden="true">{glyph}</span>;
}

function Catalog({ availability, prices, loading, error, priceWarning, onAdd, capacityLeft, canAdd }) {
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const term = normalize(search);
  const platformMap = new Map();
  for (const format of formats) {
    for (const item of availability[format]) {
      if (!platformMap.has(item.service)) platformMap.set(item.service, {});
      platformMap.get(item.service)[format] = Number(item.accounts_with_credentials) || 0;
    }
  }
  const visible = [...platformMap].filter(([service, modes]) =>
    (!term || normalize(service).includes(term)) && (filter === "all" || modes[filter] > 0)
  ).sort(([a], [b]) => a.localeCompare(b, "es-MX"));
  return <section className="sc-panel sc-catalog" aria-labelledby="sales-catalog-title">
    <header className="sc-catalog-head"><div><span className="sc-kicker">CATÁLOGO</span><h2 id="sales-catalog-title" tabIndex={-1}>Agrega artículos</h2></div><span className="sc-stock-label"><i /> Disponibilidad</span></header>
    <label className="sc-search"><Search size={19} aria-hidden="true" /><input type="search" aria-label="Buscar plataforma" placeholder="Buscar plataforma" value={search} onKeyDown={event=>{if(event.key==="Enter")event.preventDefault();}} onChange={event=>setSearch(event.target.value)} /></label>
    <div className="sc-filter" role="group" aria-label="Filtrar tipos de entrega">
      {[["all", "Todas"], ["profile", "Perfiles"], ["full_account", "Cuentas completas"]].map(([key,title])=><button key={key} type="button" aria-pressed={filter===key} onClick={()=>setFilter(key)}>{title}</button>)}
    </div>
    {error && <p className="op-notice error" role="alert">No se pudo consultar toda la disponibilidad: {error}</p>}
    {priceWarning && <p className="sc-hint">No se pudieron consultar los precios de la tienda. Puedes capturar el precio en el carrito.</p>}
    {loading ? <p className="sc-empty" role="status">Consultando inventario…</p> : !visible.length ? <p className="sc-empty">{term || filter!=="all" ? "No hay plataformas con ese filtro." : "No hay plataformas disponibles para esa fecha."}</p> :
      <div className="sc-products">{visible.map(([service,modes])=>{
        const [, style] = identity(service);
        return <article key={service} className={`sc-product sc-${style}`}>
          <header><PlatformMark service={service}/><h3>{service}</h3></header>
          <div className="sc-product-options">{formats.filter(format=>modes[format]!==undefined&&(filter==="all"||filter===format)).map(format=>{
            const price=prices.get(normalize(service))?.[format] ?? "";
            const ready=modes[format];
            return <button key={format} type="button" aria-label={`Agregar ${labels[format]} de ${service}`} disabled={!ready||!capacityLeft||!canAdd(service,format)} onClick={()=>onAdd(service,format,price)}>
              <span><strong>{labels[format]}</strong><small>{ready?`${ready} ${ready===1?"cuenta disponible":"cuentas disponibles"}`:"Sin accesos disponibles"}</small></span>
              {!!ready&&<><span className="sc-price-reference">{price!==""?money(Number(price)):"Sin precio"}{price!==""&&<small>Precio tienda</small>}</span><b><Plus size={17} aria-hidden="true"/></b></>}
            </button>;
          })}</div>
        </article>;
      })}</div>}
    {!capacityLeft&&<p className="sc-hint">Llegaste al máximo de 20 entregas por operación.</p>}
  </section>;
}

function CartLine({ line, saleDate, availabilityVersion, capacityLeft, canSplit, onChange, onRemove, onSplit }) {
  const { service, delivery_type:format, manual } = line;
  const [options,setOptions] = useState({key:"",accounts:[],error:""});
  const optionsKey = JSON.stringify([service,saleDate,format,availabilityVersion]);
  useEffect(()=>{
    if (!manual || !saleDate) return;
    let active=true;
    supabase.rpc("available_inventory_accounts",{p_service:service,p_sale_date:saleDate,p_delivery_type:format})
      .then(({data,error})=>{if(active) setOptions({key:optionsKey,accounts:data||[],error:error?.message||""});});
    return ()=>{active=false;};
  },[manual,service,saleDate,format,optionsKey]);
  const current=options.key===optionsKey;
  const optionsList=current?options.accounts:[];
  const selected=optionsList.find(item=>item.inventory_account_id===line.inventory_account_id);
  const maximum=manual ? (format==="full_account" ? 1 : Number(selected?.available_profiles||0)) : 20;
  const quantity=Number(line.quantity);
  const total=Math.round(Number(line.amount||0)*100)*quantity/100;
  return <article className="sc-cart-line" aria-label={`${service}, ${labels[format]}`}>
    <header><PlatformMark service={service}/><div><h3>{service}</h3><small>{labels[format]}</small></div><button type="button" className="sc-icon-button" onClick={onRemove} aria-label={`Quitar ${labels[format]} de ${service}`}><Trash2 size={17} aria-hidden="true"/></button></header>
    <div className="sc-line-controls">
      <div className="sc-quantity" role="group" aria-label={`Cantidad de ${labels[format]} de ${service}`}>
        <button type="button" aria-label={`Reducir cantidad de ${service}`} disabled={quantity<=1} onClick={()=>onChange({quantity:quantity-1})}><Minus size={16}/></button>
        <span aria-live="polite">{quantity}</span>
        <button type="button" aria-label={`Aumentar cantidad de ${service}`} disabled={!capacityLeft||quantity>=maximum} onClick={()=>onChange({quantity:quantity+1})}><Plus size={16}/></button>
      </div>
      <label className="sc-unit-price"><span>Precio unitario</span><div><span aria-hidden="true">$</span><input type="number" inputMode="decimal" min="0" max="9999999999.99" step="0.01" aria-label={`Precio unitario de ${labels[format]} de ${service}`} placeholder="0.00" value={line.amount} onChange={event=>onChange({amount:event.target.value})}/></div></label>
      <strong className="sc-line-total">{line.amount===""?"—":money(total)}</strong>
    </div>
    <details className="sc-line-options">
      <summary><ChevronDown size={15} aria-hidden="true"/> {manual?"Cuenta específica":"Asignación automática"}</summary>
      <label className="sc-manual-toggle"><input type="checkbox" checked={manual} disabled={!manual&&format==="full_account"&&quantity>1} onChange={event=>onChange({manual:event.target.checked,inventory_account_id:""})}/> Elegir cuenta específica</label>
      {!manual&&format==="full_account"&&quantity>1&&<p className="sc-hint">Separa una unidad si quieres elegir una cuenta para esa entrega.</p>}
      {canSplit&&quantity>1&&!manual&&<button type="button" className="sc-secondary" onClick={onSplit}>Separar una unidad</button>}
      {manual&&<label className="sc-account-picker">Cuenta disponible<select value={line.inventory_account_id} onChange={event=>{
        const account=optionsList.find(item=>item.inventory_account_id===event.target.value);
        if(account&&format==="profile"&&Number(account.available_profiles)<quantity) return;
        onChange({inventory_account_id:event.target.value});
      }} disabled={!current||!optionsList.length}>
        <option value="">{current?"Selecciona una cuenta libre":"Buscando cuentas…"}</option>
        {optionsList.map(account=><option key={account.inventory_account_id} value={account.inventory_account_id} disabled={format==="profile"&&Number(account.available_profiles)<quantity}>{account.account_username||"Cuenta disponible"}{format==="profile"?` · ${account.available_profiles} perfiles libres`:""}</option>)}
      </select>{current&&(!optionsList.length||options.error)&&<small className="sc-hint">{options.error||"No hay cuentas disponibles para esta entrega."}</small>}{selected&&maximum<quantity&&<small className="sc-hint">Reduce la cantidad al cupo de la cuenta elegida.</small>}</label>}
    </details>
  </article>;
}

export default function SalesCheckout({ customer, dateControl, form, onFormChange, onSubmit, lines, prices, availability,
  loading, error, priceWarning, saving, issue, quantity, total, remaining, maxLines, onAdd, canAdd,
  onChange, onRemove, onSplit, view, onView, availabilityVersion }) {
  const platforms=new Set(lines.map(line=>line.service)).size;
  const missingPrices=lines.some(line=>line.amount==="");
  const missingAccount=lines.some(line=>line.manual&&!line.inventory_account_id);
  function changeView(next) {
    onView(next);
    requestAnimationFrame(()=>{
      const heading=document.getElementById(next==="cart"?"sales-cart-title":"sales-catalog-title");
      heading?.focus({preventScroll:true});
      heading?.scrollIntoView({block:"start"});
    });
  }
  return <form className="sc-form" onSubmit={onSubmit}>
    <fieldset className="sc-fieldset" disabled={saving}>
      <legend className="sc-legend">Nueva venta</legend>
      <div className="sc-customer-row"><div>{customer}</div>{dateControl}</div>
      <div className="sc-columns" data-mobile-view={view}>
        <Catalog availability={availability} prices={prices} loading={loading} error={error} priceWarning={priceWarning} onAdd={onAdd} canAdd={canAdd} capacityLeft={remaining}/>
        <section className="sc-panel sc-cart" aria-labelledby="sales-cart-title">
          <button type="button" className="sc-back sc-secondary" onClick={()=>changeView("catalog")}><ArrowLeft size={16}/> Seguir agregando</button>
          <header className="sc-cart-head"><span className="sc-cart-mark"><ShoppingCart size={20} aria-hidden="true"/></span><div><h2 id="sales-cart-title" tabIndex={-1}>Carrito de venta</h2><p>{quantity} {quantity===1?"entrega":"entregas"} en {platforms} {platforms===1?"plataforma":"plataformas"}</p></div></header>
          {lines.length?<div className="sc-cart-lines">{lines.map(line=><CartLine key={line.key} line={line} saleDate={form.sale_date} availabilityVersion={availabilityVersion} capacityLeft={remaining} canSplit={lines.length<maxLines} onChange={patch=>onChange(line.key,patch)} onRemove={()=>onRemove(line.key)} onSplit={()=>onSplit(line.key)}/>)}</div>:<p className="sc-empty">Tu carrito está vacío. Agrega un perfil o una cuenta completa para empezar.</p>}
          <details className="sc-notes"><summary><ChevronDown size={16} aria-hidden="true"/> Notas de la operación</summary><label><span className="sc-hint">Opcionales</span><textarea rows="2" maxLength={400} value={form.notes} onChange={event=>onFormChange({notes:event.target.value})}/></label></details>
          <div className="sc-pay"><span id="sc-payment-label">Estado de pago</span><div role="group" aria-labelledby="sc-payment-label">
            <button type="button" aria-pressed={form.payment_status==="pending"} onClick={()=>onFormChange({payment_status:"pending"})}>Pendiente</button>
            <button type="button" aria-pressed={form.payment_status==="paid"} onClick={()=>onFormChange({payment_status:"paid"})}>Pagado</button>
          </div></div>
          <div className="sc-total"><span>{missingPrices?"Subtotal capturado":"Total de la venta"} <small>MXN</small></span><strong aria-live="polite">{money(total)}</strong></div>
          {missingPrices&&<p className="sc-hint">Captura los precios pendientes. Si un artículo no tiene costo, escribe 0.</p>}
          {missingAccount&&<p className="sc-hint">Selecciona la cuenta específica en el artículo antes de registrar.</p>}
          {issue&&<p className="op-notice error sc-error" role="alert">{issue}</p>}
          <button type="submit" className="sc-register" disabled={loading||!lines.length||missingPrices||missingAccount}><Check size={19} aria-hidden="true"/> {saving?"Registrando venta…":"Registrar operación"}</button>
          <p className="sc-message-hint"><Info size={15} aria-hidden="true"/> Podrás copiar todos los accesos en un solo mensaje.</p>
        </section>
      </div>
      {view==="catalog"&&<div className="sc-mobile-footer"><div><small>{quantity} {quantity===1?"entrega":"entregas"} · {missingPrices?"Subtotal":"Total"} MXN</small><strong aria-live="polite">{money(total)}</strong></div><button type="button" className="sc-register" disabled={!quantity} onClick={()=>changeView("cart")}>Ver carrito <ArrowRight size={17} aria-hidden="true"/></button></div>}
    </fieldset>
  </form>;
}
