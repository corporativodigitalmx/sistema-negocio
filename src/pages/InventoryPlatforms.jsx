import { AlertTriangle, ArrowRight, Boxes } from "lucide-react";
import "./InventoryPlatforms.css";

const platformLooks = {
  netflix: ["N", "netflix"], max: ["max", "max"], spotify: ["≋", "spotify"],
  "prime video": ["▸", "prime"], "disney+": ["D+", "disney"], vix: ["V", "vix"],
};
const format = new Intl.NumberFormat("es-MX");

export default function InventoryPlatforms({ summaries, totals, loading, error, onRetry, onPlatform, onExpired, onSoon }) {
  if (error) return <section className="inventory-panel ips-state" aria-label="Resumen de inventario">
    <AlertTriangle size={22} aria-hidden="true"/><h2>No se pudo cargar el resumen</h2><p>{error}</p>
    <button type="button" className="inv-button secondary" onClick={onRetry}>Reintentar</button>
  </section>;
  if (loading) return <div className="inventory-panel ips-state" role="status"><Boxes size={22} aria-hidden="true"/> Cargando plataformas…</div>;
  return <>
    <div className="ips-summary" aria-label="Resumen de inventario">
      <span><strong>{format.format(totals.accounts)}</strong> {totals.accounts===1?"cuenta registrada":"cuentas registradas"}</span>
      <button type="button" onClick={onExpired}><strong>{format.format(totals.expired)}</strong> {totals.expired===1?"vencida":"vencidas"}</button>
      <button type="button" onClick={onSoon}><strong>{format.format(totals.soon)}</strong> por vencer en 7 días</button>
      <span className="ips-platform-count">{summaries.length} {summaries.length === 1 ? "plataforma" : "plataformas"}</span>
    </div>
    {summaries.length ? <section className="ips-grid" aria-label="Plataformas de inventario">
      {summaries.map(({service, account_count, expired_count, soon_count})=>{
        const [glyph, look]=platformLooks[service.toLocaleLowerCase("es-MX")] ?? [service.slice(0,1) || "?", "generic"];
        return <button type="button" className={`ips-card ips-${look}`} key={service} onClick={()=>onPlatform(service)} aria-label={`Abrir plataforma ${service}`}>
          <span className="ips-card-head">
            <span className="ips-mark" aria-hidden="true">{glyph}</span>
            <span className="ips-card-title"><strong>{service}</strong><small>{format.format(account_count)} {Number(account_count)===1?"cuenta":"cuentas"}</small></span>
            <ArrowRight size={19} aria-hidden="true"/>
          </span>
          <span className="ips-status"><span className="ips-expired">{format.format(expired_count)} {Number(expired_count)===1?"vencida":"vencidas"}</span><span className="ips-soon">{format.format(soon_count)} por vencer</span></span>
          <span className="ips-foot"><strong>Abrir plataforma</strong><small>Hasta 20 por página</small></span>
        </button>;
      })}
      <button type="button" className="ips-card ips-expired-card" onClick={onExpired} aria-label="Revisar cuentas vencidas de todas">
        <span className="ips-card-head">
          <span className="ips-mark"><AlertTriangle size={22} aria-hidden="true"/></span>
          <span className="ips-card-title"><strong>Vencidas de todas</strong><small>{format.format(totals.expired)} por revisar</small></span>
          <ArrowRight size={19} aria-hidden="true"/>
        </span>
        <span className="ips-card-description">Renueva sin pasar por cada plataforma.</span>
        <span className="ips-foot"><strong>Revisar vencidas</strong><small>Hasta 20 por página</small></span>
      </button>
    </section>:<section className="inventory-panel ips-state"><Boxes size={24} aria-hidden="true"/><h2>Tu inventario empieza aquí</h2><p>Cuando agregues cuentas, verás aquí sus plataformas y vencimientos.</p></section>}
  </>;
}
