import { useState } from "react";
import {
  ArrowRight, Bell, CalendarDays, CheckCircle2, CircleMinus, Clapperboard, Crown,
  Gamepad2, Grid2X2, Headphones, Laptop, LayoutDashboard, Music, Package, Play,
  ShieldCheck, ShoppingCart, Smartphone, Tv, UserRound, WalletCards, Zap
} from "lucide-react";
import { revealActionTarget } from "../lib/actionFocus";
import "./CatalogShowcase.css";

const categories = [
  ["Todos", Grid2X2], ["Streaming", Play], ["Música", Music], ["Productividad", Laptop],
  ["Video", Clapperboard], ["Juegos", Gamepad2], ["Telefonía (eSIM)", Smartphone], ["IPTV", Tv]
];
const brands = [
  [/netflix/, "netflix", "Streaming"], [/disney/, "disney", "Streaming"],
  [/\b(hbo|max)\b/, "max", "Streaming"], [/prime|amazon.*video/, "prime", "Streaming"],
  [/spotify/, "spotify", "Música"], [/youtube|you tube/, "youtube", "Video"],
  [/canva/, "canva", "Productividad"], [/microsoft|office\s*365/, "microsoft", "Productividad"]
];
const otherCategories = [
  [/iptv/, "IPTV"], [/esim|telefon|recarga/, "Telefonía (eSIM)"],
  [/game|juego|xbox|playstation|nintendo|steam\b/, "Juegos"],
  [/music|tidal|deezer/, "Música"], [/adobe|office|antivirus|productiv/, "Productividad"],
  [/video|vimeo/, "Video"], [/stream|paramount|crunchyroll|vix|apple tv|peacock|plex/, "Streaming"]
];
const currency = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN", minimumFractionDigits: 0, maximumFractionDigits: 2 });
const positive = (value) => Number.isFinite(Number(value)) && Number(value) > 0;

function presentation(item) {
  const text = (item.service + " " + (item.store_title || "")).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  const rank = brands.findIndex(([pattern]) => pattern.test(text));
  const brand = brands[rank];
  const category = brand?.[2] || otherCategories.find(([pattern]) => pattern.test(text))?.[1];
  const art = brand?.[1];
  if (item.manual) {
    return { item, art, category, rank: rank < 0 ? brands.length : rank,
      options: [{ delivery: "whatsapp", price: item.price, stock: 10 }] };
  }
  const profile = { delivery: "profile", label: "Perfil", price: item.profile_price, stock: Number(item.available_profiles || 0) };
  const account = { delivery: "full_account", label: "Cuenta completa", price: item.account_price, stock: Number(item.available_full_accounts ?? (item.full_account_available ? 1 : 0)) };
  const single = ["spotify", "youtube", "canva", "microsoft"].includes(art) || category === "Telefonía (eSIM)";
  const split = !single && ((rank >= 0 && rank < 4) || Number(item.profile_capacity) > 1 || (positive(profile.price) && positive(account.price)));
  const options = split ? [profile, account] : [[account, profile].find((option) => option.stock > 0 && positive(option.price)) || [account, profile].find((option) => option.stock > 0) || account];
  return { item, art, category, rank: rank < 0 ? brands.length : rank, options };
}

export function CatalogNavigation({ navigate, cartCount, notifications, supportUrl }) {
  return <header className="catalog-nav">
    <button className="catalog-brand" onClick={() => navigate("home")}>
      <span className="catalog-mark" aria-hidden="true" />
      <span><strong>Gestión <b>Multimedia</b></strong><small>Plataformas y servicios digitales</small></span>
    </button>
    <nav aria-label="Navegación de la tienda">
      <button className="catalog-current" aria-current="page" onClick={() => revealActionTarget("catalog-options")}><ShoppingCart />Tienda</button>
      <button onClick={() => navigate("home")}><LayoutDashboard />Resumen</button>
      <button onClick={() => navigate("wallet")}><WalletCards />Monedero</button>
      <button onClick={() => navigate("products")}><Package />Mis pedidos</button>
      {supportUrl && <a href={supportUrl} target="_blank" rel="noreferrer"><Headphones />Soporte</a>}
    </nav>
    <div className="catalog-nav-tools">
      <button onClick={() => navigate("notifications")} aria-label={`Avisos (${notifications})`}><Bell />{notifications > 0 && <i />}</button>
      <button onClick={() => navigate("profile")} aria-label="Mi perfil"><UserRound /></button>
      <button className="catalog-cart-link" onClick={() => revealActionTarget("portal-cart-heading")} aria-label={`Ver carrito, ${cartCount} productos`}><ShoppingCart /><span aria-live="polite">{cartCount}</span></button>
    </div>
  </header>;
}

function PlatformCard({ entry, cart, addToCart, busy }) {
  const { item, art, options } = entry;
  const title = item.store_title || item.service;
  const multi = options.length > 1;
  const purchasable = options.some((o) => positive(o.price) && o.stock > 0);
  const status = item.manual ? "Siempre disponible" : purchasable ? "Disponible" : options.some((o) => o.stock > 0) ? "Sin precio" : "Agotado";
  const StatusIcon = (purchasable || item.manual) ? CheckCircle2 : CircleMinus;
  const CategoryIcon = categories.find(([label]) => label === entry.category)?.[1] || Package;
  return <article className={"catalog-card" + (multi ? " multi" : "")}>
    <header className={"catalog-art " + (art || "other")} style={art ? { backgroundImage: `url(/catalog/${art}.jpg)` } : undefined}>
      <h2>{title}</h2>{!art && <CategoryIcon className="catalog-fallback-icon" aria-hidden="true" />}
      <span className={"catalog-status" + (purchasable || item.manual ? " available" : "")}><StatusIcon size={13} />{status}</span>
    </header>
    <div className="catalog-card-body">
      {(!item.manual || item.term) && <p className="catalog-duration"><CalendarDays size={15} /> Vigencia <b className={art === "spotify" ? "extended" : ""}>{item.manual ? item.term : art === "spotify" ? "3 meses" : "1 mes"}</b></p>}
      {item.included_credit_mxn > 0 && <p className="catalog-duration">Incluye <b>{currency.format(item.included_credit_mxn)} de saldo</b> en la línea</p>}
      {item.manual && <p className="catalog-duration"><Headphones size={15} />Entrega por WhatsApp tras la compra</p>}
      <div className="catalog-plans">{options.map((option) => {
        const { delivery, label, price, stock } = option;
        const quantity = cart.find((line) => line.key === item.service + ":" + delivery)?.quantity || 0;
        const limit = stock > 0 && quantity >= stock;
        const priced = positive(price);
        return <div className="catalog-plan" key={delivery}>
          {multi && <div className="catalog-plan-title">{delivery === "profile" ? <UserRound size={15} /> : <Crown size={15} />}<strong>{label}</strong></div>}
          {multi && <small className="catalog-detail">{delivery === "profile" ? "1 usuario" : Number(item.profile_capacity) > 0 ? `Hasta ${item.profile_capacity} perfiles` : "Acceso completo"}</small>}
          <strong className={"catalog-price" + (priced ? "" : " pending")}>{priced ? <>{currency.format(Number(price))} <small>MXN</small></> : "Precio por confirmar"}</strong>
          {multi && <small className="catalog-quantity">{stock > 0 ? stock + (stock === 1 ? " disponible" : " disponibles") : "Agotado"}</small>}
          <button className="catalog-add" disabled={busy || !priced || stock < 1 || limit} onClick={() => addToCart(item, delivery)}
            aria-label={`Agregar ${multi ? label + " de " : ""}${title} al carrito`}>
            <ShoppingCart size={16} />{limit ? "En carrito" : stock < 1 ? "Agotado" : multi ? "Agregar" : "Agregar al carrito"}
          </button>
          {quantity > 0 && <button type="button" className="catalog-view-cart" onClick={() => revealActionTarget("portal-cart-heading")}>Ver carrito · {quantity} en esta opción</button>}
        </div>;
      })}</div>
    </div>
  </article>;
}

export default function CatalogShowcase({ items, cart, addToCart, busy, supportUrl }) {
  const [filter, setFilter] = useState("Todos");
  const entries = items.map(presentation).filter((entry) => filter === "Todos" || entry.category === filter)
    .sort((a, b) => a.rank - b.rank || a.item.service.localeCompare(b.item.service, "es"));
  return <div className="catalog-showcase">
    <section className="catalog-hero">
      <div><h1 id="portal-catalog-heading" tabIndex={-1} data-action-target>Tus plataformas favoritas <em>en un solo lugar</em></h1>
        <p>Streaming, música, productividad y más…</p>
        <div className="catalog-benefits"><span><Zap />Activación rápida</span><span><ShieldCheck />Compra protegida</span>{supportUrl && <a href={supportUrl} target="_blank" rel="noreferrer"><Headphones />Soporte directo</a>}</div>
        <button className="catalog-explore" onClick={() => revealActionTarget("catalog-options")}><ShoppingCart />Explorar tienda <ArrowRight /></button>
      </div>
    </section>
    <div className="catalog-products" id="catalog-options" tabIndex={-1} data-action-target aria-label="Plataformas del catálogo">
      <div className="catalog-filters" role="group" aria-label="Filtrar por categoría">{categories.map(([label, Icon]) =>
        <button key={label} aria-pressed={filter === label} onClick={() => setFilter(label)}><Icon size={18} />{label}</button>)}</div>
      {entries.length ? <div className="catalog-grid">{entries.map((entry) => <PlatformCard key={entry.item.service} entry={entry} cart={cart} addToCart={addToCart} busy={busy} />)}</div>
        : <div className="catalog-empty" role="status"><Package /><p>{filter === "Todos" ? "Aún no hay productos publicados." : "Por ahora no hay productos en esta categoría."}</p>{filter !== "Todos" && <button onClick={() => setFilter("Todos")}>Ver todos</button>}</div>}
    </div>
  </div>;
}
