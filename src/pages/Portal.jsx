import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity, ArrowDownLeft, ArrowRight, BadgeCheck, Bell, Boxes, Check, ChevronRight,
  CircleAlert, Clock3, Copy, CreditCard, Headphones, History, LayoutDashboard,
  LifeBuoy, LogOut, Menu, Package, Plus, RefreshCw, Search, Send, ShieldCheck,
  ShoppingBag, ShoppingCart, UserRound, WalletCards, X
} from "lucide-react";
import { supabase, supabasePreviewConfigMissing } from "../lib/supabaseClient";
import { useActionFocus } from "../lib/actionFocus";
import { storeCreditState } from "../lib/storeCredit";
import StoreCreditAdmin from "./StoreCreditAdmin";
import PendingStoreEmail from "./PendingStoreEmail";
import { accessStore, readPendingEmail, rememberPendingEmail, storeAuthError } from "../lib/storefrontAuth";
import "./Portal.css";
import "./PortalHome.css";
import CatalogShowcase, { CatalogNavigation } from "./CatalogShowcase";

const money = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
const cash = (value) => money.format(Number(value || 0));
const date = (value) => value ? new Intl.DateTimeFormat("es-MX", { dateStyle: "medium" }).format(new Date(String(value).slice(0, 10) + "T12:00:00")) : "—";
const requestId = () => globalThis.crypto?.randomUUID?.() || "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
  const random = Math.floor(Math.random() * 16);
  return (c === "x" ? random : (random & 3) | 8).toString(16);
});
const supportNumber = String(import.meta.env.VITE_SUPPORT_WHATSAPP || "").replace(/\D/g, "") || "527442630170";
const supportUrl = supportNumber ? "https://wa.me/" + supportNumber + "?text=" + encodeURIComponent("Hola, necesito ayuda con mi portal de clientes.") : "";

const nav = [
  ["home", "Resumen", LayoutDashboard], ["catalog", "Catálogo", ShoppingBag],
  ["wallet", "Monedero", WalletCards], ["products", "Mis productos", Package],
  ["renewals", "Renovaciones", RefreshCw], ["warranty", "Garantías", LifeBuoy],
  ["notifications", "Avisos", Bell], ["profile", "Mi perfil", UserRound],
];
const adminNav = [
  ["overview", "Resumen", LayoutDashboard, "Revisa la actividad y las solicitudes que requieren atención."],
  ["customers", "Clientes, precios y crédito", UserRound, "Administra precios, crédito y abonos de clientes y distribuidores registrados."],
  ["wallet", "Recargas", WalletCards, "Revisa las solicitudes de saldo antes de acreditar una transferencia."],
  ["reports", "Garantías", LifeBuoy, "Atiende los reportes de acceso que envían los clientes desde la tienda."],
  ["renewals", "Renovaciones", RefreshCw, "Da seguimiento a las solicitudes enviadas desde la tienda. Las cuentas vencidas del negocio se gestionan en Inventario."],
  ["inventory", "Disponibilidad", Boxes, "Revisa las existencias, publica cuentas disponibles y configura precios."],
  ["audit", "Auditoría", Activity, "Consulta el historial de cambios administrativos de la tienda."],
];
const adminResults = { customers: [], walletRequests: [], reports: [], renewals: [], audit: [], catalog: [], inventory: [] };
const adminSources = { customers: "customers", wallet: "walletRequests", reports: "reports", renewals: "renewals", inventory: "inventory", audit: "audit" };
const readAdminTab = () => {
  const requested = new URLSearchParams(window.location.search).get("modulo");
  return adminNav.some(([id]) => id === requested) ? requested : "overview";
};
const movementNames = { deposit: "Recarga aprobada", purchase_balance: "Compra con saldo", purchase_credit: "Compra a crédito", credit_limit: "Cambio de límite de crédito", credit_payment: "Abono a crédito" };
const requestNames = { pending: "En revisión", approved: "Aprobada", rejected: "Rechazada" };
const reportNames = { "CONTRASEÑA INCORRECTA": "La contraseña no funciona", "PIDE PAGO": "La plataforma pide un pago", SUSPENDIDA: "La cuenta está suspendida", BLOQUEADA: "La cuenta está bloqueada", OTRO: "Otro problema" };
const renewalNames = { pending: "Pendiente", approved: "En atención", rejected: "Rechazada", completed: "Atendida" };

async function rpc(name, args = {}) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
}

export default function Portal() {
  const [session, setSession] = useState(null), [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(""), [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [pendingEmail, setPendingEmail] = useState(readPendingEmail);
  const [authMode, setAuthMode] = useState(() => window.location.hash.includes("type=recovery") ? "recovery" : "login");
  const [authForm, setAuthForm] = useState({ name: "", whatsapp: "", email: "", password: "" });
  const [authMessage, setAuthMessage] = useState(""), [authError, setAuthError] = useState("");
  const [isAdmin, setIsAdmin] = useState(false), [section, setSection] = useState("home");
  const [adminTab, setAdminTab] = useState(readAdminTab);
  const [refreshKey, setRefreshKey] = useState(0);
  const [profile, setProfile] = useState(null), [wallet, setWallet] = useState(null), [catalog, setCatalog] = useState([]);
  const [purchases, setPurchases] = useState([]), [storeInfo, setStoreInfo] = useState({ accounts: [], reports: [] }), [renewals, setRenewals] = useState([]);
  const [cart, setCart] = useState([]), [paymentMethod, setPaymentMethod] = useState("balance"), [receiptBySale, setReceiptBySale] = useState({});
  const [topUp, setTopUp] = useState({ amount: "", notes: "" }), [profileDraft, setProfileDraft] = useState({ full_name: "", whatsapp: "" });
  const [reportDraft, setReportDraft] = useState(null), [renewalDraft, setRenewalDraft] = useState(null);
  const [adminData, setAdminData] = useState(adminResults);
  const [adminFailures, setAdminFailures] = useState({});
  const [selectedCustomer, setSelectedCustomer] = useState(null), [customerWallet, setCustomerWallet] = useState(null), [customerPrices, setCustomerPrices] = useState([]);
  const [priceDrafts, setPriceDrafts] = useState({}), [basePriceDrafts, setBasePriceDrafts] = useState({});
  const [referenceDrafts, setReferenceDrafts] = useState({}), [responseDrafts, setResponseDrafts] = useState({});
  const pendingCheckout = useRef(null);
  const creditOperationKeys = useRef(new Map()), creditLock = useRef(false);
  const inspectedCustomer = useRef(null), inspectionVersion = useRef(0), walletWriteVersion = useRef(0);

  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data }) => { if (active) setSession(data.session); })
      .catch(() => { if (active) setError("No se pudo comprobar la sesión. Recarga la página e inténtalo de nuevo."); });
    const { data: listener } = supabase.auth.onAuthStateChange((event, nextSession) => {
      setSession(nextSession);
      if (nextSession) { rememberPendingEmail(""); setPendingEmail(""); }
      if (event === "PASSWORD_RECOVERY") setAuthMode("recovery");
      if (event === "SIGNED_OUT") {
        inspectedCustomer.current = null; inspectionVersion.current += 1; creditOperationKeys.current.clear();
        setSelectedCustomer(null); setCustomerWallet(null); setCustomerPrices([]);
        setProfile(null); setWallet(null); setPurchases([]); setIsAdmin(false);
      }
    });
    return () => { active = false; listener.subscription.unsubscribe(); };
  }, []);

  useEffect(() => {
    let active = true;
    async function load() {
      if (!session?.user?.id) { setLoading(false); return; }
      setLoading(true); setError("");
      try {
        const { data: access, error: accessError } = await supabase.from("user_access").select("role").eq("user_id", session.user.id).maybeSingle();
        if (accessError) throw new Error("No se pudo comprobar tu acceso al portal. Actualiza la página para reintentar.");
        const admin = access?.role === "superadmin";
        if (!active) return;
        setIsAdmin(admin);
        if (admin) {
          const sources = {
            customers: rpc("admin_get_store_portal_customers"),
            walletRequests: rpc("admin_store_wallet_requests"),
            reports: rpc("admin_store_reports"),
            renewals: rpc("get_store_renewals"),
            audit: rpc("admin_get_store_portal_audit", { p_limit: 100 }),
            catalog: Promise.resolve(supabase.from("public_store_catalog").select("*").order("service")).then(({ data, error: catalogError }) => {
              if (catalogError) throw catalogError;
              return data;
            }),
            inventory: rpc("admin_get_store_inventory_management"),
          };
          const keys = Object.keys(sources);
          const results = await Promise.allSettled(Object.values(sources));
          if (!active) return;
          const data = { ...adminResults }, failures = {};
          results.forEach((result, index) => {
            const key = keys[index];
            if (result.status === "fulfilled" && Array.isArray(result.value)) data[key] = result.value;
            else failures[key] = true;
          });
          setAdminData(data);
          setAdminFailures(failures);
        } else {
          const results = await Promise.all([
            supabase.from("store_customer_profiles").select("full_name,email,whatsapp,tier").eq("user_id", session.user.id).maybeSingle(),
            rpc("get_store_wallet", { p_customer_user_id: session.user.id }),
            supabase.from("reseller_store_catalog").select("*").order("service"),
            rpc("get_store_purchases", { p_notifications: false, p_offset: 0 }),
            rpc("get_store_reports"), rpc("get_store_renewals"),
            supabase.from("store_manual_offers").select("service,term,price,included_credit_mxn").order("service"),
          ]);
          if (results[0].error) throw results[0].error;
          if (results[2].error) throw results[2].error;
          if (results[6].error) throw results[6].error;
          if (!results[0].data) throw new Error("No encontramos un perfil de tienda asociado a esta cuenta. Contacta a soporte.");
          if (!active) return;
          setProfile(results[0].data);
          setProfileDraft({ full_name: results[0].data.full_name || "", whatsapp: results[0].data.whatsapp || "" });
          setWallet(results[1] || null);
          const offers = (results[6].data || []).map((row) => ({
            ...row, manual: true, store_title: row.service, account_price: row.price
          }));
          const manualNames = new Set(offers.map((row) => row.service.toLowerCase()));
          const inventory = (results[2].data || []).filter((row) => {
            const title = (row.store_title?.trim() || row.service).toLowerCase();
            return title !== "otro" && !manualNames.has(title);
          });
          setCatalog([...inventory, ...offers]);
          setPurchases(Array.isArray(results[3]) ? results[3] : []);
          setStoreInfo(results[4] || { accounts: [], reports: [] });
          setRenewals(Array.isArray(results[5]) ? results[5] : []);
          if (results[1]?.credit_enabled !== true) setPaymentMethod("balance");
        }
      } catch (loadError) {
        if (active) {
          setIsAdmin(false); setProfile(null); setAdminData(adminResults);
          setError(loadError.message || "No se pudo cargar el portal.");
        }
      }
      finally { if (active) setLoading(false); }
    }
    void load();
    return () => { active = false; };
  }, [session, refreshKey]);

  const notifications = useMemo(() => {
    const expiring = purchases.filter((item) => item.state === "expiring");
    const topups = (wallet?.requests || []).filter((item) => item.status === "pending");
    const openRenewals = renewals.filter((item) => item.status === "pending" || item.status === "approved");
    return { expiring, topups, openRenewals, count: expiring.length + topups.length + openRenewals.length };
  }, [purchases, wallet, renewals]);
  const cartTotal = useMemo(() => cart.reduce((sum, item) => sum + Number(item.price || 0) * item.quantity, 0), [cart]);

  const reveal = useActionFocus(!loading);

  function success(text) { setNotice(text); setError(""); }
  function fail(text) { setError(text); setNotice(""); }
  function refresh() { setLoading(true); setRefreshKey((value) => value + 1); }
  function navigate(id, destination = id === "catalog" ? "portal-catalog-heading" : "portal-page-heading", keepNotice = false) {
    setSection(id); setError("");
    if (!keepNotice) setNotice("");
    reveal(destination);
    window.history.replaceState({}, "", "/tienda");
    document.querySelector(".portal-sidebar")?.classList.remove("mobile-open");
  }

  function navigateAdmin(tab) {
    setAdminTab(tab);
    window.history.replaceState({}, "", "/tienda/admin" + (tab === "overview" ? "" : "?modulo=" + tab));
    document.querySelector(".portal-sidebar")?.classList.remove("mobile-open");
    reveal("portal-page-heading");
  }

  async function submitAuth(event) {
    event.preventDefault(); setAuthError(""); setAuthMessage(""); setBusy("auth");
    try {
      if (authMode === "recovery") {
        const { error: updateError } = await supabase.auth.updateUser({ password: authForm.password });
        if (updateError) throw updateError;
        setAuthMode("login"); setAuthMessage("Tu contraseña quedó actualizada. Inicia sesión.");
      } else {
        const result = await accessStore(authMode, authForm);
        setAuthForm(current => ({ ...current, password: "" }));
        rememberPendingEmail(result.pendingEmail || "");
        setPendingEmail(result.pendingEmail || "");
        if (result.session) { setSession(result.session); setAuthMode(""); }
      }
    } catch (authFailure) { setAuthError(storeAuthError(authFailure)); }
    finally { setBusy(""); }
  }

  async function resetPassword() {
    setAuthError(""); setAuthMessage(""); setBusy("auth");
    try {
      if (!authForm.email.trim()) throw new Error("Escribe tu correo para enviarte el enlace.");
      const { error: resetError } = await supabase.auth.resetPasswordForEmail(authForm.email.trim().toLowerCase(), { redirectTo: window.location.origin + "/tienda" });
      if (resetError) throw resetError;
      setAuthMessage("Si el correo tiene una cuenta, recibirá instrucciones para cambiar la contraseña.");
    } catch (resetError) { setAuthError(resetError.message || "No se pudo enviar el enlace."); }
    finally { setBusy(""); }
  }

  async function signOut() {
    await supabase.auth.signOut(); setSession(null); setCart([]); setSection("home"); setAdminTab("overview");
    window.history.replaceState({}, "", "/tienda");
  }

  function priceFor(item, delivery) { return delivery === "profile" ? item.profile_price : item.account_price; }
  function stockFor(item, delivery) {
    if (delivery === "whatsapp") return 10; // Máximo por línea del pedido, independiente de existencias.
    return delivery === "profile" ? Number(item.available_profiles || 0) : Number(item.available_full_accounts || (item.full_account_available ? 1 : 0));
  }
  function addToCart(item, delivery) {
    const stock = stockFor(item, delivery);
    if (stock < 1) return;
    const price = Number(priceFor(item, delivery));
    if (!Number.isFinite(price) || price <= 0) { fail("El precio de esta opción todavía no está configurado."); return; }
    const key = item.service + ":" + delivery;
    setCart((current) => {
      const match = current.find((line) => line.key === key);
      if (match) return current.map((line) => line.key === key ? { ...line, quantity: Math.min(line.quantity + 1, stock) } : line);
      return current.concat([{ key, service: item.service, title: item.store_title || item.service, delivery_type: delivery, price, stock, quantity: 1 }]);
    });
    success((item.store_title || item.service) + " se añadió al carrito.");
  }
  function changeQuantity(key, quantity) {
    setCart((current) => current.map((line) => line.key === key ? { ...line, quantity: Math.max(1, Math.min(Number(quantity) || 1, line.stock)) } : line));
  }
  function removeFromCart(key) { setCart((current) => current.filter((line) => line.key !== key)); }

  async function checkout(lines = cart) {
    if (!lines.length) return;
    if (lines.some((line) => !Number.isFinite(Number(line.price)) || Number(line.price) <= 0)) {
      fail("Configura un precio mayor a cero antes de comprar este producto."); return;
    }
    setBusy("purchase"); setError(""); setNotice("");
    const items = lines.map((line) => ({ service: line.service, delivery_type: line.delivery_type, quantity: line.quantity, expected_amount: line.price }));
    const requestKey = "sistema-negocio:portal:pending-order:v1";
    let checkoutId = "";
    try {
      const payload = JSON.stringify({ items, paymentMethod });
      if (pendingCheckout.current?.payload !== payload) pendingCheckout.current = { id: requestId(), payload };
      try {
        const pending = JSON.parse(window.sessionStorage.getItem(requestKey) || "null");
        if (pending?.payload === payload && pending?.id) pendingCheckout.current = pending;
      } catch { /* Session storage is optional. */ }
      checkoutId = pendingCheckout.current.id;
      try { window.sessionStorage.setItem(requestKey, JSON.stringify(pendingCheckout.current)); } catch { /* The in-memory key still protects retries in this session. */ }
      const result = await rpc("purchase_store_batch", { p_items: items, p_request_id: checkoutId, p_payment_method: paymentMethod });
      const receipts = Array.isArray(result?.purchases) ? result.purchases : [];
      setReceiptBySale((current) => Object.assign({}, current, ...receipts.filter((x) => x?.sale_id).map((x) => ({ [x.sale_id]: x }))));
      pendingCheckout.current = null;
      try { window.sessionStorage.removeItem(requestKey); } catch { /* Storage is optional. */ }
      if (lines === cart) setCart([]);
      success("Compra completada: " + (result?.purchase_count || receipts.length) + " producto(s), " + cash(result?.total) + ". Revisa “Mis productos”.");
      navigate("products", "portal-action-success", true); refresh();
    } catch (purchaseError) { fail(purchaseError.message || "No se pudo completar la compra. El lote no se cargó."); reveal("portal-action-error"); }
    finally { setBusy(""); }
  }

  async function loadReceipt(saleId) {
    if (receiptBySale[saleId]?.loaded) {
      setReceiptBySale((current) => { const next = Object.assign({}, current); delete next[saleId]; return next; });
      return;
    }
    setBusy("receipt:" + saleId);
    try {
      const receipt = await rpc("get_store_purchase", { p_sale_id: saleId });
      setReceiptBySale((current) => Object.assign({}, current, { [saleId]: Object.assign({}, receipt, { loaded: true }) }));
      reveal("portal-access-" + saleId);
    } catch (receiptError) { fail(receiptError.message || "No se pudo cargar el acceso."); }
    finally { setBusy(""); }
  }
  async function copy(value, label) {
    try { await navigator.clipboard.writeText(value); success(label + " copiado."); }
    catch { fail("El navegador no permitió copiar. Selecciona el texto y cópialo manualmente."); }
  }
  async function sendTopUp(event) {
    event.preventDefault(); setBusy("topup");
    try {
      const amount = Number(topUp.amount);
      if (!Number.isFinite(amount) || amount <= 0 || amount > 999999999.99 || Math.round(amount * 100) !== amount * 100) throw new Error("Escribe un importe positivo con hasta dos decimales.");
      await rpc("request_store_wallet", { p_kind: "balance", p_amount: amount, p_request_id: requestId(), p_notes: topUp.notes.trim() });
      setTopUp({ amount: "", notes: "" }); success("Solicitud enviada. Administración revisará el depósito antes de acreditar el saldo."); reveal("portal-action-success"); refresh();
    } catch (topupError) { fail(topupError.message || "No se pudo enviar la solicitud."); }
    finally { setBusy(""); }
  }
  async function saveProfile(event) {
    event.preventDefault(); setBusy("profile");
    try {
      const data = await rpc("update_store_profile", { p_full_name: profileDraft.full_name.trim(), p_whatsapp: profileDraft.whatsapp.trim() });
      setProfile((current) => Object.assign({}, current, data)); success("Perfil actualizado."); refresh();
    } catch (profileError) { fail(profileError.message || "No se pudo guardar el perfil."); }
    finally { setBusy(""); }
  }
  async function submitReport(event) {
    event.preventDefault(); if (!reportDraft) return;
    setBusy("report");
    try {
      await rpc("report_store_account", { p_assignment_id: reportDraft.assignment_id, p_problem: reportDraft.problem, p_details: reportDraft.details.trim(), p_request_id: requestId() });
      setReportDraft(null); success("Reporte enviado. Aquí podrás consultar su seguimiento."); reveal("portal-action-success"); refresh();
    } catch (reportError) { fail(reportError.message || "No se pudo enviar el reporte."); }
    finally { setBusy(""); }
  }
  async function submitRenewal(event) {
    event.preventDefault(); if (!renewalDraft) return;
    setBusy("renewal");
    try {
      await rpc("request_store_renewal", { p_assignment_id: renewalDraft.assignment_id, p_request_id: requestId(), p_notes: renewalDraft.notes.trim() });
      setRenewalDraft(null); success("Solicitud de renovación enviada para revisión."); reveal("portal-action-success"); refresh();
    } catch (renewalError) { fail(renewalError.message || "No se pudo enviar la solicitud."); }
    finally { setBusy(""); }
  }

  async function adminAction(key, action) {
    setBusy(key); setError(""); setNotice("");
    try { await action(); success("Cambios guardados."); refresh(); }
    catch (actionError) { fail(actionError.message || "No se pudo completar la operación."); }
    finally { setBusy(""); }
  }
  async function inspectCustomer(customer, focus = "portal-customer-details") {
    inspectedCustomer.current = customer.user_id;
    const version = ++inspectionVersion.current;
    const walletVersion = walletWriteVersion.current;
    setSelectedCustomer(customer); setCustomerWallet(null); setCustomerPrices([]);
    reveal(focus);
    try {
      const values = await Promise.all([
        rpc("get_store_wallet", { p_customer_user_id: customer.user_id }),
        rpc("admin_get_store_customer_prices", { p_customer_user_id: customer.user_id }),
      ]);
      if (version === inspectionVersion.current) {
        if (walletVersion === walletWriteVersion.current) setCustomerWallet(values[0]);
        setCustomerPrices(Array.isArray(values[1]) ? values[1] : []);
      }
    } catch (inspectionError) { if (version === inspectionVersion.current) fail(inspectionError.message || "No se pudo abrir la cuenta."); }
  }
  async function setPrice(customer, service, delivery, rawValue) {
    const value = rawValue.trim() === "" ? null : Number(rawValue);
    if (value !== null && (!Number.isFinite(value) || value < 0 || Math.round(value * 100) !== value * 100)) {
      fail("El precio debe tener hasta dos decimales."); return;
    }
    const key = customer.user_id + ":" + service + ":" + delivery;
    await adminAction("price:" + key, async () => {
      await rpc("admin_set_store_customer_price", { p_customer_user_id: customer.user_id, p_service: service, p_delivery_type: delivery, p_price: value });
      const rows = await rpc("admin_get_store_customer_prices", { p_customer_user_id: customer.user_id });
      setCustomerPrices(Array.isArray(rows) ? rows : []);
      setPriceDrafts((current) => Object.assign({}, current, { [key]: "" }));
    });
  }
  async function setBasePrices(service) {
    const fields = basePriceDrafts[service] || {};
    const priceFields = ["public_profile", "reseller_profile", "public_account", "reseller_account"];
    const prices = {};
    for (const field of priceFields) {
      const rawValue = String(fields[field] ?? "").trim();
      if (!rawValue) continue;
      const value = Number(rawValue);
      if (!Number.isFinite(value) || value < 0 || value > 9999999999.99 || Math.round(value * 100) !== value * 100) {
        fail("Cada precio debe estar entre $0 y $9,999,999,999.99 con hasta dos decimales."); return;
      }
      prices[field] = value;
    }
    if (!Object.keys(prices).length) { fail("Escribe al menos un precio para guardar."); return; }
    await adminAction("base-price:" + service, async () => {
      await rpc("admin_set_store_base_prices", { p_service: service, p_prices: prices });
      setBasePriceDrafts((current) => Object.assign({}, current, { [service]: {} }));
    });
  }
  async function publishStoreBatch(service, codes, prices) {
    setBusy("publish-batch:" + service); setError(""); setNotice("");
    try {
      const count = await rpc("admin_publish_store_batch", {
        p_service: service, p_codes: codes,
        p_public_profile: prices.public_profile, p_reseller_profile: prices.reseller_profile,
        p_public_account: prices.public_account, p_reseller_account: prices.reseller_account,
      });
      success(count === 1 ? "Se publicó 1 cuenta seleccionada." : `Se publicaron ${count} cuentas seleccionadas.`);
      refresh();
      return true;
    } catch (batchError) {
      fail(batchError.message || "No se pudo publicar el lote.");
      return false;
    } finally { setBusy(""); }
  }
  async function resolveWalletRequest(request, approve) {
    const reference = (referenceDrafts[request.id] || "").trim();
    if (approve && request.kind === "balance" && reference.length < 3) { fail("Verifica el depósito y escribe su referencia antes de acreditar el saldo."); return; }
    await adminAction("wallet:" + request.id, async () => {
      if (approve && request.kind === "balance") {
        await rpc("admin_update_store_wallet", {
          p_customer_user_id: request.customer_user_id, p_action: "deposit", p_amount: Number(request.amount),
          p_reference: reference, p_enabled: false, p_request_id: request.id, p_notes: request.notes || "",
        });
      } else await rpc("reject_store_wallet_request", { p_request_id: request.id });
    });
  }
  async function saveCustomerCredit(customer, action, args) {
    if (creditLock.current) return false;
    creditLock.current = true;
    const key = JSON.stringify([session.user.id, customer.user_id, action, args]);
    if (!creditOperationKeys.current.has(key)) creditOperationKeys.current.set(key, requestId());
    const id = creditOperationKeys.current.get(key);
    const base = { p_customer_user_id: customer.user_id, p_request_id: id };
    const version = inspectionVersion.current;
    setBusy("credit-operation"); setNotice(""); setError("");
    try {
      const next = await rpc(action, { ...base, ...args });
      if (inspectedCustomer.current === customer.user_id && inspectionVersion.current === version) {
        // Do not let a previously started wallet read overwrite the operation result.
        walletWriteVersion.current += 1;
        setCustomerWallet(next);
      }
      const credit = { credit_enabled: next.credit_enabled, credit_limit: next.credit_limit, credit_used: next.credit_used };
      setSelectedCustomer((current) => current?.user_id === customer.user_id ? { ...current, ...credit } : current);
      setAdminData((current) => ({ ...current, customers: current.customers.map((row) => row.user_id === customer.user_id ? { ...row, ...credit } : row) }));
      creditOperationKeys.current.delete(key);
      success(action === "admin_update_store_wallet" ? "Abono registrado. La deuda se actualizó."
        : args.p_enabled ? "Crédito habilitado con el límite indicado." : "Crédito pausado. La deuda pendiente se conserva.");
      // Refresh audit without remounting the open credit editor.
      void rpc("admin_get_store_portal_audit", { p_limit: 100 }).then((audit) => {
        if (Array.isArray(audit)) setAdminData((current) => ({ ...current, audit }));
      }).catch(() => {});
      return true;
    } catch (creditError) {
      fail(creditError.message || "No se pudo confirmar la operación. Vuelve a intentarla con los mismos datos.");
      reveal("portal-action-error");
      return false;
    } finally { creditLock.current = false; setBusy(""); }
  }

  if (!session && pendingEmail && authMode !== "recovery" && !supabasePreviewConfigMissing) {
    return <main className="portal-login-page"><PendingStoreEmail email={pendingEmail} supportUrl={supportUrl}
      onCatalog={() => window.location.assign("/tienda/catalogo")} onLogin={() => {
        setAuthForm(current => ({ ...current, email: pendingEmail, password: "" }));
        rememberPendingEmail(""); setPendingEmail(""); setAuthMode("login"); setAuthMessage(""); setAuthError("");
      }} /></main>;
  }
  if (!session) return <AuthScreen mode={authMode} form={authForm} setForm={setAuthForm} message={authMessage} error={authError} busy={busy === "auth"} configurationMissing={supabasePreviewConfigMissing} onSubmit={submitAuth} onReset={resetPassword} onMode={(mode) => { setAuthMode(mode); setAuthMessage(""); setAuthError(""); }} />;
  if (loading) return <div className="portal-loading"><div className="portal-spinner" /><p>Preparando tu portal…</p></div>;
  if (error && !profile && !isAdmin) return <main className="portal-login-page"><section className="portal-auth-card"><Brand /><CircleAlert /><h1>No pudimos abrir el portal</h1><p className="portal-feedback error" role="alert">{error}</p><button className="portal-primary-button" onClick={refresh}>Reintentar</button><button className="portal-secondary-button" onClick={signOut}>Cerrar sesión</button></section></main>;

  const menu = isAdmin ? adminNav : nav;
  const customerProps = {
    section, navigate, profile, wallet, catalog, purchases, storeInfo, renewals, notifications,
    cart, cartTotal, paymentMethod, setPaymentMethod, busy, supportUrl,
    receiptBySale, topUp, setTopUp, profileDraft, setProfileDraft,
    reportDraft, setReportDraft, renewalDraft, setRenewalDraft,
    addToCart, changeQuantity, remove: removeFromCart, checkout, loadReceipt, copy, sendTopUp, saveProfile, submitReport, submitRenewal,
  };
  const viewingCatalog = !isAdmin && section === "catalog";
  return <main className={viewingCatalog ? "portal-app catalog-open" : "portal-app"}>
    {viewingCatalog ? <CatalogNavigation navigate={navigate} notifications={notifications.count} cartCount={cart.reduce((sum, line) => sum + line.quantity, 0)} supportUrl={supportUrl} /> : <aside className="portal-sidebar">
      <a className="portal-brand-link" href="/tienda" onClick={(event) => { event.preventDefault(); isAdmin ? navigateAdmin("overview") : navigate("home"); }}><Brand /></a>
      <div className="portal-account-chip"><span className="portal-avatar">{(profile?.full_name || session.user.email || "C").slice(0, 1).toUpperCase()}</span><div><strong>{profile?.full_name || (isAdmin ? "Administración" : session.user.email)}</strong><small>{isAdmin ? "Superadministrador" : profile?.tier === "reseller" ? "Distribuidor" : "Cliente"}</small></div></div>
      <nav className="portal-nav" aria-label={isAdmin ? "Administración de la tienda" : "Navegación del portal"}>{menu.map(([id, label, Icon]) => {
        const current = (isAdmin ? adminTab : section) === id;
        return <button key={id} className={current ? "active" : ""} aria-current={current ? "page" : undefined} onClick={() => isAdmin ? navigateAdmin(id) : navigate(id)}><Icon size={17} /><span>{label}</span>{id === "notifications" && notifications.count > 0 && <em>{notifications.count}</em>}</button>;
      })}</nav>
      <div className="portal-sidebar-footer">{supportUrl ? <a className="portal-support-link" href={supportUrl} target="_blank" rel="noreferrer"><Headphones size={16} />Soporte por WhatsApp</a> : <span className="portal-support-link muted"><Headphones size={16} />Soporte por WhatsApp</span>}<button className="portal-logout" onClick={signOut}><LogOut size={16} />Cerrar sesión</button></div>
    </aside>}
    <div className="portal-main">
      {!viewingCatalog && <header className="portal-topbar"><div><span className="portal-topbar-kicker">CORPORATIVO DIGITAL</span><strong>{isAdmin ? "Administración de la tienda" : "Portal de clientes y distribuidores"}</strong></div><div className="portal-topbar-actions"><button className="portal-icon-button" title="Actualizar" aria-label="Actualizar" onClick={refresh}><RefreshCw size={17} /></button><button className="portal-mobile-menu" aria-label="Mostrar navegación" onClick={() => document.querySelector(".portal-sidebar")?.classList.toggle("mobile-open")}><Menu size={20} /></button><span className="portal-user-email">{session.user.email}</span></div></header>}
      <div className="portal-content">
        {error && <p id="portal-action-error" tabIndex={-1} data-action-target className="portal-banner error" role="alert"><CircleAlert size={17} />{error}<button onClick={() => setError("")} aria-label="Cerrar aviso"><X size={15} /></button></p>}
        {notice && <p id="portal-action-success" tabIndex={-1} data-action-target className="portal-banner success" role="status"><Check size={17} />{notice}<button onClick={() => setNotice("")} aria-label="Cerrar aviso"><X size={15} /></button></p>}
        {isAdmin ? <AdminPanel
          tab={adminTab} setTab={navigateAdmin} failures={adminFailures} onRetry={refresh}
          busy={busy} customers={adminData.customers} walletRequests={adminData.walletRequests}
          reports={adminData.reports} renewals={adminData.renewals}
          audit={adminData.audit} catalog={adminData.catalog} inventory={adminData.inventory} selectedCustomer={selectedCustomer}
          basePriceDrafts={basePriceDrafts} setBasePriceDrafts={setBasePriceDrafts} onSaveBasePrices={setBasePrices} onPublishBatch={publishStoreBatch}
          customerWallet={customerWallet} customerPrices={customerPrices} priceDrafts={priceDrafts}
          referenceDrafts={referenceDrafts} responseDrafts={responseDrafts}
          setReferenceDrafts={setReferenceDrafts} setResponseDrafts={setResponseDrafts}
          setPriceDrafts={setPriceDrafts} onSelectCustomer={inspectCustomer}
          onTier={(customer, tier) => adminAction("tier:" + customer.user_id, () => rpc("admin_update_store_customer_tier", { p_customer_user_id: customer.user_id, p_tier: tier }))}
          onGendersonLink={(customer) => {
            if (!window.confirm("Confirma que verificaste la identidad de Genderson y que esta cuenta corresponde a su registro interno existente.")) return;
            void adminAction("genderson-link:" + customer.user_id, async () => {
              await rpc("admin_link_genderson_portal_account", { p_customer_user_id: customer.user_id, p_verified: true });
              setSelectedCustomer((current) => current?.user_id === customer.user_id
                ? Object.assign({}, current, { genderson_verified: true }) : current);
            });
          }}
          onPrice={setPrice} onResolveWallet={resolveWalletRequest} onCredit={(customer, enabled, limit) => saveCustomerCredit(customer, "admin_set_store_customer_credit", { p_enabled: enabled, p_limit: limit })}
          onCreditPayment={(customer, amount, reference) => saveCustomerCredit(customer, "admin_update_store_wallet", {
            p_action: "credit_payment", p_amount: amount, p_reference: reference, p_enabled: false,
            p_notes: "Transferencia verificada por administración.",
          })}
          onReport={(report, status) => adminAction("report:" + report.id, () => rpc("admin_update_store_report", { p_report_id: report.id, p_status: status, p_response: responseDrafts[report.id] || "" }))}
          onRenewal={(item, status) => adminAction("renewal:" + item.id, () => rpc("admin_update_store_renewal", { p_request_id: item.id, p_status: status, p_response: responseDrafts[item.id] || "" }))}
          onPublish={(service, publish) => adminAction("publish:" + service, async () => {
            const updatedCount = Number(await rpc("admin_set_store_inventory", { p_service: service, p_publish: publish }));
            if (!updatedCount) throw new Error(publish
              ? "No se publicó inventario disponible. Verifica que la cuenta tenga usuario y contraseña guardados, siga vigente y tenga perfiles o cuenta completa libre."
              : "No había cuentas publicadas para pausar.");
          })}
        /> : <CustomerArea {...customerProps} />}
      </div>
    </div>
  </main>;
}

function Brand() { return <div className="portal-brand"><span className="portal-brand-mark">CD</span><span>Corporativo <b>Digital</b></span></div>; }

function AuthScreen({ mode, form, setForm, message, error, busy, configurationMissing, onSubmit, onReset, onMode }) {
  const title = mode === "register" ? "Crea tu cuenta" : mode === "recovery" ? "Actualiza tu contraseña" : "Bienvenido de vuelta";
  return <main className="portal-login-page"><div className="portal-auth-layout">
    <section className="portal-auth-intro"><Brand /><span className="portal-eyebrow">CLIENTES Y DISTRIBUIDORES</span><h1>Compra y administra tus productos desde un solo lugar.</h1><p>Consulta existencias, paga con saldo prepago y revisa tus accesos, renovaciones y solicitudes de soporte.</p><div className="portal-auth-points"><span><ShieldCheck size={17} />Compras protegidas</span><span><WalletCards size={17} />Saldo y movimientos claros</span><span><Boxes size={17} />Disponibilidad actualizada</span></div></section>
    <section className="portal-auth-card"><div className="portal-auth-card-head"><span className="portal-auth-icon"><UserRound size={18} /></span><span className="portal-eyebrow">PORTAL PRIVADO</span></div><h2>{title}</h2><p>{mode === "register" ? "Registra tu WhatsApp. Al crear tu cuenta podrás entrar con tu correo y contraseña." : mode === "recovery" ? "Elige una contraseña nueva para tu cuenta." : "Entra para revisar tu saldo y tus productos."}</p>
      {configurationMissing && <p className="portal-feedback error" role="status">Este preview está aislado de producción. Falta conectar una base de prueba para habilitar el acceso.</p>}
      <form onSubmit={onSubmit}>
        {mode === "register" && <><label>Nombre completo<input autoComplete="name" minLength={2} maxLength={120} required value={form.name} onChange={(e) => setForm(Object.assign({}, form, { name: e.target.value }))} /></label><label>WhatsApp (obligatorio)<input autoComplete="tel" type="tel" minLength={10} maxLength={24} required value={form.whatsapp} onChange={(e) => setForm(Object.assign({}, form, { whatsapp: e.target.value }))} placeholder="+52 744 000 0000" /></label></>}
        {mode !== "recovery" && <label>Correo electrónico<input autoComplete="email" type="email" required value={form.email} onChange={(e) => setForm(Object.assign({}, form, { email: e.target.value }))} placeholder="tu@correo.com" /></label>}
        <label>{mode === "recovery" ? "Nueva contraseña" : "Contraseña"}<input autoComplete={mode === "register" || mode === "recovery" ? "new-password" : "current-password"} type="password" minLength={8} required value={form.password} onChange={(e) => setForm(Object.assign({}, form, { password: e.target.value }))} /></label>
        {error && <p className="portal-feedback error" role="alert">{error}</p>}{message && <p className="portal-feedback success" role="status">{message}</p>}
        <button className="portal-primary-button" type="submit" disabled={busy || configurationMissing}>{busy ? "Un momento…" : mode === "register" ? "Crear cuenta" : mode === "recovery" ? "Actualizar contraseña" : "Iniciar sesión"}<ArrowRight size={16} /></button>
      </form>
      {mode === "login" && <button className="portal-text-button" disabled={configurationMissing} onClick={onReset}>¿Olvidaste tu contraseña?</button>}
      {mode !== "recovery" && <button className="portal-auth-switch" disabled={configurationMissing} onClick={() => onMode(mode === "register" ? "login" : "register")}>{mode === "register" ? "¿Ya tienes cuenta? Inicia sesión" : "¿Aún no tienes cuenta? Regístrate"}</button>}
      <a className="portal-auth-switch" href="/tienda/catalogo">Explorar catálogo sin iniciar sesión</a>
      {supportUrl && <a className="portal-auth-support" href={supportUrl} target="_blank" rel="noreferrer"><Headphones size={15} />¿Necesitas ayuda? Escríbenos</a>}
    </section>
  </div></main>;
}

function PageHeader({ eyebrow, title, description, action }) {
  return <header className="portal-page-heading"><div><span className="portal-eyebrow">{eyebrow}</span><h1 id="portal-page-heading" tabIndex={-1} data-action-target>{title}</h1><p>{description}</p></div>{action}</header>;
}

function CustomerArea(p) {
  const accounts = p.storeInfo?.accounts || [], reports = p.storeInfo?.reports || [];
  const content = p.section === "catalog" ? <CatalogPage {...p} />
    : p.section === "wallet" ? <WalletPage {...p} />
      : p.section === "products" ? <ProductsPage {...p} />
        : p.section === "renewals" ? <RenewalsPage {...p} accounts={accounts} />
          : p.section === "warranty" ? <WarrantyPage {...p} accounts={accounts} reports={reports} />
            : p.section === "notifications" ? <NotificationsPage {...p} />
              : p.section === "profile" ? <ProfilePage {...p} />
                : <HomePage {...p} />;
  return <div className="portal-customer-area">{content}
    {p.reportDraft && <Dialog title={"Reportar " + p.reportDraft.service} onClose={() => p.setReportDraft(null)}><form className="portal-form" onSubmit={p.submitReport}><label>Problema<select value={p.reportDraft.problem} onChange={(e) => p.setReportDraft(Object.assign({}, p.reportDraft, { problem: e.target.value }))}>{Object.entries(reportNames).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label><label>Detalles<textarea rows="4" maxLength={1000} required={p.reportDraft.problem === "OTRO"} minLength={p.reportDraft.problem === "OTRO" ? 5 : 0} value={p.reportDraft.details} onChange={(e) => p.setReportDraft(Object.assign({}, p.reportDraft, { details: e.target.value }))} placeholder="Describe qué ocurre" /></label><button className="portal-primary-button" disabled={p.busy === "report"}>{p.busy === "report" ? "Enviando…" : "Enviar reporte"}<Send size={16} /></button></form></Dialog>}
    {p.renewalDraft && <Dialog title={"Renovar " + p.renewalDraft.service} onClose={() => p.setRenewalDraft(null)}><p className="portal-dialog-copy">Administración revisará la vigencia y te indicará cómo continuar. Esta solicitud no genera un cargo.</p><form className="portal-form" onSubmit={p.submitRenewal}><label>Nota para administración<textarea rows="3" maxLength={1000} value={p.renewalDraft.notes} onChange={(e) => p.setRenewalDraft(Object.assign({}, p.renewalDraft, { notes: e.target.value }))} /></label><button className="portal-primary-button" disabled={p.busy === "renewal"}>{p.busy === "renewal" ? "Enviando…" : "Enviar solicitud"}<Send size={16} /></button></form></Dialog>}
  </div>;
}

function HomeShortcut({ icon: Icon, label, description, onClick, href }) {
  const content = <>
    <span className="portal-home-shortcut-icon"><Icon size={19} aria-hidden="true" /></span>
    <span className="portal-home-shortcut-copy"><strong>{label}</strong><small>{description}</small></span>
    <ArrowRight className="portal-home-shortcut-arrow" size={17} aria-hidden="true" />
  </>;
  return href
    ? <a className="portal-home-shortcut" href={href} target="_blank" rel="noreferrer">{content}</a>
    : <button className="portal-home-shortcut" type="button" onClick={onClick}>{content}</button>;
}

function HomePage(p) {
  const firstName = p.profile?.full_name?.trim().split(/\s+/)[0] || "cliente";
  const balanceReady = p.wallet?.balance !== null && p.wallet?.balance !== undefined && Number.isFinite(Number(p.wallet.balance));
  const purchaseCount = p.purchases.length;
  const expiring = p.notifications.expiring;
  const upcoming = [...expiring].sort((a, b) => String(a.expires_on || "").localeCompare(String(b.expires_on || ""))).slice(0, 3);
  function openTopUp() {
    p.navigate("wallet", "portal-wallet-topup");
  }
  return <div className="portal-dashboard portal-wallet-home">
    <PageHeader eyebrow="TU CUENTA" title={`Hola, ${firstName}`} description="Tu saldo, tus compras y tus vigencias en un solo lugar." />
    <div className="portal-wallet-home-grid">
      <section className="portal-home-wallet-hero" aria-labelledby="portal-home-wallet-title">
        <div className="portal-home-wallet-art" aria-hidden="true"><WalletCards size={104} strokeWidth={1.65} /></div>
        <span className="portal-eyebrow">MONEDERO</span>
        <h2 id="portal-home-wallet-title">Saldo disponible</h2>
        {balanceReady ? <div className="portal-home-wallet-amount"><strong>{cash(p.wallet.balance)}</strong><small>MXN</small></div>
          : <p className="portal-home-wallet-unavailable">Saldo no disponible</p>}
        <p className="portal-home-wallet-caption">Usa tu saldo para comprar en el catálogo.</p>
        <div className="portal-home-wallet-actions">
          <button className="portal-primary-button" type="button" onClick={openTopUp}><Plus size={17} aria-hidden="true" /> Recargar saldo</button>
          <button className="portal-secondary-button" type="button" onClick={() => p.navigate("catalog")}><ShoppingBag size={17} aria-hidden="true" /> Explorar catálogo</button>
        </div>
      </section>
      <section className="portal-panel portal-home-shortcuts" aria-labelledby="portal-home-shortcuts-title">
        <header><div><span className="portal-eyebrow">ATAJOS</span><h2 id="portal-home-shortcuts-title">¿Qué quieres hacer?</h2></div></header>
        <div className="portal-home-shortcut-list">
          <HomeShortcut icon={Package} label="Mis productos" description={`${purchaseCount} ${purchaseCount === 1 ? "compra registrada" : "compras registradas"}`} onClick={() => p.navigate("products")} />
          <HomeShortcut icon={RefreshCw} label="Renovar productos" description="Consulta fechas y solicitudes" onClick={() => p.navigate("renewals")} />
          {p.supportUrl && <HomeShortcut icon={Headphones} label="Pedir ayuda" description="Soporte por WhatsApp" href={p.supportUrl} />}
        </div>
      </section>
      <section className="portal-panel portal-home-recent">
        <header><div><span className="portal-eyebrow">ACTIVIDAD</span><h2>Compras recientes</h2></div><button className="portal-link-button" type="button" onClick={() => p.navigate("products")}>Ver historial <ArrowRight size={15} aria-hidden="true" /></button></header>
        {purchaseCount ? <div className="portal-home-purchase-list">{p.purchases.slice(0, 3).map(item => <PurchaseRow key={item.sale_id} item={item} />)}</div>
          : <Empty text="Aún no tienes compras. Explora el catálogo para comenzar." />}
      </section>
      <section className="portal-panel portal-home-followup">
        <header><div><span className="portal-eyebrow">SEGUIMIENTO</span><h2>Vigencias y avisos</h2></div><Clock3 size={21} aria-hidden="true" /></header>
        {upcoming.length ? <div className="portal-home-upcoming">
          <p className="portal-home-upcoming-count"><Clock3 size={16} aria-hidden="true" /> {expiring.length} {expiring.length === 1 ? "producto por vencer" : "productos por vencer"} en los próximos 7 días</p>
          <div className="portal-home-purchase-list">{upcoming.map(item => <PurchaseRow key={item.sale_id} item={item} showExpiry />)}</div>
        </div> : <div className="portal-home-status-ok"><Check size={20} aria-hidden="true" /><div><strong>Sin vencimientos esta semana</strong><small>Consulta tus vigencias cuando lo necesites.</small></div></div>}
        <div className="portal-home-followup-actions">
          <button className="portal-link-button" type="button" onClick={() => p.navigate("renewals")}><RefreshCw size={15} aria-hidden="true" /> Renovaciones</button>
          <button className="portal-link-button" type="button" onClick={() => p.navigate("notifications")}><Bell size={15} aria-hidden="true" /> Avisos · {p.notifications.count}</button>
        </div>
      </section>
    </div>
    <div className="portal-trust-note"><ShieldCheck size={16} aria-hidden="true" /><span>Los precios y la disponibilidad se verifican en el servidor al procesar cada compra.</span></div>
  </div>;
}

function CatalogPage(p) {
  const credit = storeCreditState(p.wallet);
  const hasFunds = p.paymentMethod === "credit"
    ? credit.enabled && Math.round(credit.available * 100) >= Math.round(p.cartTotal * 100)
    : Math.round(Number(p.wallet?.balance || 0) * 100) >= Math.round(p.cartTotal * 100);
  return <div><CatalogShowcase items={p.catalog} cart={p.cart} addToCart={p.addToCart} busy={p.busy === "purchase"} supportUrl={p.supportUrl} />
    <section className="portal-panel portal-cart" id="portal-cart"><header><div><span className="portal-eyebrow">PEDIDO</span><h2 id="portal-cart-heading" tabIndex={-1} data-action-target>Tu carrito</h2></div><span className="portal-muted">{p.cart.reduce((sum, line) => sum + line.quantity, 0)} productos</span></header>
      {p.cart.length ? <div className="portal-cart-body"><div className="portal-cart-lines">{p.cart.map((line) => <div className="portal-cart-line" key={line.key}><div><strong>{line.title}</strong><small>{line.delivery_type === "whatsapp" ? "Entrega por WhatsApp" : line.delivery_type === "profile" ? "Perfil" : "Cuenta completa"} · {cash(line.price)} c/u</small></div><div className="portal-quantity"><button aria-label="Restar" onClick={() => line.quantity > 1 ? p.changeQuantity(line.key, line.quantity - 1) : p.remove(line.key)}>−</button><span>{line.quantity}</span><button aria-label="Sumar" disabled={line.quantity >= line.stock} onClick={() => p.changeQuantity(line.key, line.quantity + 1)}>+</button></div><strong>{cash(line.price * line.quantity)}</strong><button className="portal-remove-button" aria-label="Quitar del lote" onClick={() => p.remove(line.key)}><X size={16} /></button></div>)}</div>
        <div className="portal-cart-checkout"><div><span>Total estimado</span><strong>{cash(p.cartTotal)}</strong><small>Se vuelve a comprobar al comprar.</small></div><label className="portal-payment-select">Forma de pago<select value={p.paymentMethod} onChange={(e) => p.setPaymentMethod(e.target.value)}><option value="balance">Saldo prepago · {cash(p.wallet?.balance)}</option>{credit.enabled && <option value="credit">Crédito de tienda · disponible {cash(credit.available)}</option>}</select></label><button className="portal-primary-button" disabled={p.busy === "purchase" || !hasFunds} onClick={() => p.checkout()}>{p.busy === "purchase" ? "Procesando lote…" : "Confirmar compra"}<ArrowRight size={16} /></button></div>
      </div> : <Empty text="Agrega una plataforma para preparar tu pedido." />}
    </section>
  </div>;
}

function WalletPage(p) {
  const wallet = p.wallet || {};
  const credit = storeCreditState(wallet);
  return <div><PageHeader eyebrow="SALDO Y MOVIMIENTOS" title="Mi monedero" description="Solicita una recarga y administración acreditará el saldo cuando verifique el depósito." />
    <div className="portal-wallet-layout"><section className="portal-wallet-balance"><span className="portal-wallet-symbol"><WalletCards size={22} /></span><small>Saldo disponible</small><strong>{cash(wallet.balance)}</strong><p>Tu saldo es prepago y no puede quedar negativo.</p>{(credit.enabled || credit.limit > 0 || credit.debt > 0) && <div className="portal-credit-note"><CreditCard size={15} /><span>Crédito {credit.enabled ? "disponible: " + cash(credit.available) : "pausado"} · Por pagar: {cash(credit.debt)}</span></div>}</section>
      <section className="portal-panel"><header><div><span className="portal-eyebrow">SOLICITAR RECARGA</span><h2 id="portal-wallet-topup" tabIndex={-1} data-action-target>Agregar saldo</h2></div></header><form className="portal-form" onSubmit={p.sendTopUp}><label>Importe en MXN<input type="number" min="1" max="999999999.99" step="0.01" required value={p.topUp.amount} onChange={(e) => p.setTopUp(Object.assign({}, p.topUp, { amount: e.target.value }))} placeholder="500.00" /></label><label>Referencia o nota de transferencia<textarea rows="3" maxLength="1000" value={p.topUp.notes} onChange={(e) => p.setTopUp(Object.assign({}, p.topUp, { notes: e.target.value }))} placeholder="Banco, fecha y últimos dígitos de la referencia" /></label><button className="portal-primary-button" disabled={p.busy === "topup"}>{p.busy === "topup" ? "Enviando…" : "Enviar solicitud"}<Send size={16} /></button></form></section>
    </div>
    <section className="portal-panel portal-table-panel"><header><div><span className="portal-eyebrow">LIBRO DE MOVIMIENTOS</span><h2>Actividad del monedero</h2></div><span className="portal-muted">{wallet.movements?.length || 0} movimientos</span></header>
      {wallet.movements?.length ? <div className="portal-table-wrap"><table><thead><tr><th>Fecha</th><th>Movimiento</th><th>Referencia</th><th>Importe</th><th>Saldo prepago después</th><th>Deuda después</th></tr></thead><tbody>{wallet.movements.map((entry) => <tr key={entry.id}><td>{date(entry.created_at)}</td><td>{movementNames[entry.kind] || entry.kind}</td><td>{entry.transfer_reference || "—"}</td><td className={entry.kind.startsWith("purchase") ? "negative" : "positive"}>{entry.kind === "purchase_balance" ? "−" : entry.kind === "deposit" ? "+" : ""}{cash(entry.amount)}</td><td>{cash(entry.balance_after)}</td><td>{cash(entry.credit_used_after)}</td></tr>)}</tbody></table></div> : <Empty text="Aquí aparecerán las recargas y compras registradas." />}
    </section>
    <section className="portal-panel"><header><div><span className="portal-eyebrow">RECARGAS</span><h2>Solicitudes de saldo</h2></div></header>{wallet.requests?.length ? <div className="portal-list">{wallet.requests.map((request) => <div className="portal-list-row" key={request.id}><span className="portal-list-icon"><ArrowDownLeft size={17} /></span><div className="portal-list-copy"><strong>{cash(request.amount)} · Recarga</strong><small>{request.notes || "Sin nota"} · {date(request.created_at)}</small></div><span className={"portal-status " + request.status}>{requestNames[request.status] || request.status}</span></div>)}</div> : <Empty text="No tienes solicitudes pendientes." />}</section>
  </div>;
}

function ProductsPage(p) {
  return <div><PageHeader eyebrow="TUS ACCESOS" title="Mis productos" description="Consulta el historial y muestra tus datos mientras el producto siga vigente." action={<button className="portal-secondary-button" onClick={() => p.navigate("catalog")}><ShoppingBag size={16} />Comprar productos</button>} />
    {p.purchases.length ? <div className="portal-purchase-grid">{p.purchases.map((item) => {
      if (item.manual_delivery) {
        const message = `Hola, compré ${item.service} en Gestión Multimedia. Mi folio es ${item.sale_id}. Quiero solicitar la entrega.`;
        return <article className="portal-purchase-card" key={item.sale_id}>
          <div className="portal-purchase-card-top"><Package size={22} /><span className="portal-status">{item.state === "cancelled" ? "Cancelado" : "Entrega por WhatsApp"}</span></div>
          <h2>{item.service}</h2>
          <div className="portal-purchase-meta"><span>{date(item.created_at)}</span><strong>{cash(item.amount)}</strong></div>
          {item.state !== "cancelled" && <a className="portal-secondary-button" href={`https://wa.me/${supportNumber}?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer"><Headphones size={16} />Pedir por WhatsApp</a>}
        </article>;
      }
      const receipt = p.receiptBySale[item.sale_id], hasAccess = receipt?.access_username && receipt?.access_password;
      const copyText = [
        `${String(item.service || "Plataforma").trim().toUpperCase()} - ${item.delivery_type === "full_account" ? "CUENTA COMPLETA" : receipt?.profile_name || item.profile_name || "PERFIL"}`,
        `Vence: ${date(receipt?.expires_on || item.expires_on)}`,
        `Usuario / correo: ${receipt?.access_username || ""}`,
        `Contraseña: ${receipt?.access_password || ""}`,
      ].join("\n");
      return <article className="portal-purchase-card" key={item.sale_id}><div className="portal-purchase-card-top"><span className="portal-product-logo">{(item.service || "P").slice(0, 1).toUpperCase()}</span><span className={"portal-status " + item.state}>{item.state === "active" ? "Activo" : item.state === "expiring" ? "Por vencer" : item.state === "expired" ? "Vencido" : item.state === "cancelled" ? "Cancelado" : "Inactivo"}</span></div><small>{item.service}</small><h2>{item.profile_name || (item.delivery_type === "full_account" ? "Cuenta completa" : "Perfil")}</h2><div className="portal-purchase-meta"><span><Clock3 size={14} />Vence {date(item.expires_on)}</span><span><CreditCard size={14} />{cash(item.amount)}</span></div>
        {receipt?.loaded && <div className="portal-credentials"><h3 id={"portal-access-" + item.sale_id} tabIndex={-1} data-action-target>Datos de acceso</h3>{item.delivery_type !== "full_account" && <p>Perfil asignado: <strong>{receipt.profile_name || item.profile_name || "Pendiente de asignación"}</strong></p>}{hasAccess ? <><div><span>Usuario / correo</span><strong>{receipt.access_username}</strong></div><div><span>Contraseña</span><strong>{receipt.access_password}</strong></div><button type="button" className="portal-copy-access" onClick={() => p.copy(copyText, "Acceso completo")}><Copy size={14} />Copiar acceso completo</button></> : <p>Los datos de acceso no están disponibles porque el producto venció o fue cerrado.</p>}</div>}
        <div className="portal-purchase-actions"><button className="portal-secondary-button small" disabled={p.busy === "receipt:" + item.sale_id} onClick={() => p.loadReceipt(item.sale_id)}>{receipt?.loaded ? "Ocultar acceso" : "Ver acceso"}<ChevronRight size={14} /></button>{item.assignment_id && item.state !== "cancelled" && <button className="portal-text-button" onClick={() => p.navigate(item.state === "active" || item.state === "expiring" ? "renewals" : "catalog")}>{item.state === "active" || item.state === "expiring" ? "Solicitar renovación" : "Volver a comprar"}<ArrowRight size={14} /></button>}</div>
      </article>;
    })}</div> : <Empty text="Aún no hay productos en tu historial." />}
  </div>;
}

function RenewalsPage(p) {
  return <div><PageHeader eyebrow="SEGUIMIENTO" title="Renovaciones" description="Solicita la renovación de un producto próximo a vencer. Administración revisará la solicitud." />
    {p.accounts.length ? <section className="portal-panel"><header><div><span className="portal-eyebrow">PRODUCTOS ACTIVOS</span><h2>Solicitar renovación</h2></div></header><div className="portal-list">{p.accounts.map((account) => <div className="portal-list-row" key={account.assignment_id}><span className="portal-list-icon"><RefreshCw size={17} /></span><div className="portal-list-copy"><strong>{account.service} · {account.profile_name}</strong><small>Vence {date(account.expires_on)}</small></div><button className="portal-secondary-button small" onClick={() => p.setRenewalDraft({ assignment_id: account.assignment_id, service: account.service, notes: "" })}>Solicitar</button></div>)}</div></section> : <Empty text="Las renovaciones estarán disponibles cuando tengas productos activos." />}
    <section className="portal-panel"><header><div><span className="portal-eyebrow">HISTORIAL</span><h2>Mis solicitudes</h2></div></header>{p.renewals.length ? <div className="portal-list">{p.renewals.map((request) => <div className="portal-list-row" key={request.id}><span className="portal-list-icon"><RefreshCw size={17} /></span><div className="portal-list-copy"><strong>{request.service} · {request.profile_name}</strong><small>{date(request.created_at)}{request.response ? " · " + request.response : ""}</small></div><span className={"portal-status " + request.status}>{renewalNames[request.status] || request.status}</span></div>)}</div> : <Empty text="No tienes solicitudes de renovación." />}</section>
  </div>;
}

function WarrantyPage(p) {
  return <div><PageHeader eyebrow="AYUDA Y GARANTÍA" title="Garantías" description="Reporta problemas de acceso de un producto activo y consulta las respuestas de administración." action={p.supportUrl && <a className="portal-secondary-button" href={p.supportUrl} target="_blank" rel="noreferrer"><Headphones size={16} />WhatsApp</a>} />
    {p.accounts.length ? <section className="portal-panel"><header><div><span className="portal-eyebrow">TUS PRODUCTOS</span><h2>Reportar un problema</h2></div></header><div className="portal-list">{p.accounts.map((account) => <div className="portal-list-row" key={account.assignment_id}><span className="portal-list-icon"><LifeBuoy size={17} /></span><div className="portal-list-copy"><strong>{account.service} · {account.profile_name}</strong><small>Vence {date(account.expires_on)}</small></div><button className="portal-secondary-button small" onClick={() => p.setReportDraft(Object.assign({}, account, { problem: "CONTRASEÑA INCORRECTA", details: "" }))}>Reportar</button></div>)}</div></section> : <Empty text="No tienes productos activos para reportar." />}
    <section className="portal-panel"><header><div><span className="portal-eyebrow">SEGUIMIENTO</span><h2>Mis reportes</h2></div></header>{p.reports.length ? <div className="portal-list">{p.reports.map((report) => <div className="portal-list-row align-start" key={report.id}><span className="portal-list-icon"><LifeBuoy size={17} /></span><div className="portal-list-copy"><strong>{report.service} · {reportNames[report.problem] || report.problem}</strong><small>{report.details || "Sin detalles"} · {date(report.created_at)}</small>{report.response && <small className="portal-response">Respuesta: {report.response}</small>}</div><span className={"portal-status " + report.status}>{report.status === "resolved" ? "Resuelto" : report.status === "in_progress" ? "En atención" : "Abierto"}</span></div>)}</div> : <Empty text="No tienes reportes abiertos." />}</section>
  </div>;
}

function NotificationsPage(p) {
  const n = p.notifications;
  return <div><PageHeader eyebrow="ACTUALIZACIONES" title="Avisos" description="Vigencias, recargas y renovaciones que requieren seguimiento." />
    {n.count ? <div className="portal-list portal-panel">{n.expiring.map((item) => <div className="portal-list-row" key={"e:" + item.sale_id}><span className="portal-list-icon warning"><Clock3 size={17} /></span><div className="portal-list-copy"><strong>{item.service} vence pronto</strong><small>Vigencia hasta {date(item.expires_on)}</small></div><button className="portal-link-button" onClick={() => p.navigate("renewals")}>Ver <ArrowRight size={14} /></button></div>)}{n.topups.map((request) => <div className="portal-list-row" key={"w:" + request.id}><span className="portal-list-icon"><WalletCards size={17} /></span><div className="portal-list-copy"><strong>Recarga de {cash(request.amount)} en revisión</strong><small>Enviada {date(request.created_at)}</small></div><button className="portal-link-button" onClick={() => p.navigate("wallet")}>Monedero <ArrowRight size={14} /></button></div>)}{n.openRenewals.map((request) => <div className="portal-list-row" key={"r:" + request.id}><span className="portal-list-icon"><RefreshCw size={17} /></span><div className="portal-list-copy"><strong>Renovación de {request.service} {request.status === "approved" ? "en atención" : "pendiente"}</strong><small>{request.response || "Consulta aquí cuando administración actualice el estado."}</small></div><button className="portal-link-button" onClick={() => p.navigate("renewals")}>Abrir <ArrowRight size={14} /></button></div>)}</div> : <Empty text="No tienes avisos pendientes." />}
  </div>;
}

function ProfilePage(p) {
  return <div><PageHeader eyebrow="DATOS DE CUENTA" title="Mi perfil" description="Actualiza tu nombre y número de WhatsApp para recibir ayuda." /><div className="portal-profile-layout">
    <section className="portal-panel"><header><div><span className="portal-eyebrow">INFORMACIÓN PERSONAL</span><h2>Datos de contacto</h2></div></header><form className="portal-form" onSubmit={p.saveProfile}><label>Nombre completo<input required minLength={2} maxLength={120} value={p.profileDraft.full_name} onChange={(e) => p.setProfileDraft(Object.assign({}, p.profileDraft, { full_name: e.target.value }))} /></label><label>Correo electrónico<input type="email" value={p.profile?.email || ""} disabled /><small>Para cambiar tu correo, solicita ayuda a soporte.</small></label><label>WhatsApp<input type="tel" required minLength={8} maxLength={24} value={p.profileDraft.whatsapp} onChange={(e) => p.setProfileDraft(Object.assign({}, p.profileDraft, { whatsapp: e.target.value }))} /></label><button className="portal-primary-button" disabled={p.busy === "profile"}>{p.busy === "profile" ? "Guardando…" : "Guardar cambios"}<Check size={16} /></button></form></section>
    <section className="portal-profile-security"><span className="portal-security-icon"><ShieldCheck size={22} /></span><h2>Tu cuenta protegida</h2><p>El portal no guarda datos bancarios ni muestra las credenciales de otros clientes.</p><button className="portal-text-button" onClick={() => p.navigate("wallet")}>Revisar mis movimientos <ArrowRight size={15} /></button></section>
  </div></div>;
}

function AdminPanel(p) {
  const { tab, setTab } = p;
  const [, label, , description] = adminNav.find(([id]) => id === tab);
  const unavailable = p.failures[adminSources[tab]];
  const [customerSearch, setCustomerSearch] = useState("");
  const customers = p.customers.filter((customer) => (customer.full_name + " " + customer.email).toLowerCase().includes(customerSearch.toLowerCase()));
  const pending = p.walletRequests.filter((item) => item.status === "pending").length;
  const openReports = p.reports.filter((item) => item.status !== "resolved").length;
  const openRenewals = p.renewals.filter((item) => item.status === "pending" || item.status === "approved").length;
  const statValue = (key, count) => p.failures[key] ? "—" : String(count);
  return <div className="portal-admin"><PageHeader eyebrow="ADMINISTRACIÓN DE LA TIENDA" title={label} description={description} action={<a className="portal-secondary-button" href="/tienda/catalogo" target="_blank" rel="noreferrer"><ShoppingBag size={16} />Abrir catálogo</a>} />
    {tab === "overview" && <div className="portal-admin-stats"><Stat icon={UserRound} label="Clientes registrados" value={statValue("customers", p.customers.length)} foot="Cuentas de cliente y distribuidor" /><Stat icon={WalletCards} label="Recargas por revisar" value={statValue("walletRequests", pending)} foot="Requieren comprobación manual" /><Stat icon={LifeBuoy} label="Garantías abiertas" value={statValue("reports", openReports)} foot="Reportes pendientes de atención" /><Stat icon={RefreshCw} label="Renovaciones abiertas" value={statValue("renewals", openRenewals)} foot="Solicitudes en seguimiento" /></div>}
    {tab === "overview" && Object.values(p.failures).some(Boolean) && <AdminLoadError onRetry={p.onRetry} text="Algunas secciones no se pudieron cargar. Las demás siguen disponibles." />}
    {unavailable && <AdminLoadError onRetry={p.onRetry} text={"No se pudo cargar " + label.toLocaleLowerCase("es-MX") + "."} />}
    {tab === "overview" && <div className="portal-admin-overview"><section className="portal-panel"><header><div><span className="portal-eyebrow">PRÓXIMAS ACCIONES</span><h2>Actividad que requiere atención</h2></div></header><div className="portal-admin-action-grid"><button onClick={() => setTab("wallet")}><span className="portal-admin-action-icon"><WalletCards size={18} /></span><strong>{statValue("walletRequests", pending)} recargas pendientes</strong><small>Verifica cada transferencia antes de acreditar.</small><ChevronRight size={16} /></button><button onClick={() => setTab("reports")}><span className="portal-admin-action-icon"><LifeBuoy size={18} /></span><strong>{statValue("reports", openReports)} garantías abiertas</strong><small>Responde o actualiza cada reporte.</small><ChevronRight size={16} /></button><button onClick={() => setTab("renewals")}><span className="portal-admin-action-icon"><RefreshCw size={18} /></span><strong>{statValue("renewals", openRenewals)} renovaciones abiertas</strong><small>Revisa vigencia y deja seguimiento.</small><ChevronRight size={16} /></button></div></section>
      <section className="portal-panel"><header><div><span className="portal-eyebrow">ÚLTIMOS CAMBIOS</span><h2>Auditoría del portal</h2></div><button className="portal-link-button" onClick={() => setTab("audit")}>Ver todos <ArrowRight size={14} /></button></header>{p.failures.audit ? <Empty text="No se pudo cargar la actividad reciente." /> : p.audit.length ? <div className="portal-list">{p.audit.slice(0, 6).map((entry) => <div className="portal-list-row" key={entry.id}><span className="portal-list-icon"><Activity size={17} /></span><div className="portal-list-copy"><strong>{auditLabel(entry.action)}</strong><small>{entry.customer_name || "Sistema"} · {date(entry.created_at)}</small></div></div>)}</div> : <Empty text="Los cambios administrativos aparecerán aquí." />}</section>
    </div>}
    {tab === "customers" && !unavailable && <div className="portal-admin-customers-layout"><section className="portal-panel portal-table-panel"><header><div><span className="portal-eyebrow">CUENTAS</span><h2>Clientes y distribuidores</h2></div><span className="portal-muted">{p.customers.length}</span></header><label className="portal-search"><Search size={16} /><input value={customerSearch} onChange={(e) => setCustomerSearch(e.target.value)} placeholder="Buscar nombre o correo" /></label>
      {customers.length ? <div className="portal-table-wrap"><table><thead><tr><th>Cliente</th><th>Nivel</th><th>Saldo prepago</th><th>Compras</th><th>Crédito</th><th>Acciones</th></tr></thead><tbody>{customers.map((customer) => <tr key={customer.user_id}><td><strong>{customer.full_name}</strong><small>{customer.email}{customer.email_confirmed ? " · confirmado" : " · pendiente de confirmar"}</small></td><td><select value={customer.tier} disabled={p.busy === "tier:" + customer.user_id} onChange={(e) => p.onTier(customer, e.target.value)}><option value="consumer">Cliente</option><option value="reseller">Distribuidor</option></select></td><td>{cash(customer.balance)}</td><td>{customer.purchase_count || 0} · {cash(customer.sales_total)}</td><td><span className={"portal-status " + (customer.credit_enabled ? "active" : "pending")}>{storeCreditState(customer).status}</span></td><td><div className="portal-table-actions"><button className="portal-text-button" disabled={Boolean(p.busy)} onClick={() => p.onSelectCustomer(customer, "portal-store-credit-title")}>Crédito / abonos</button><button className="portal-text-button" disabled={Boolean(p.busy)} onClick={() => p.onSelectCustomer(customer)}>Cuenta / precios</button></div></td></tr>)}</tbody></table></div> : <Empty text="No encontramos clientes con esos datos." />}</section>
      {p.selectedCustomer && <CustomerAdmin customer={p.selectedCustomer} wallet={p.customerWallet} prices={p.customerPrices} drafts={p.priceDrafts} catalog={p.catalog} catalogUnavailable={p.failures.catalog} onRetry={p.onRetry} busy={p.busy} setDrafts={p.setPriceDrafts} onPrice={p.onPrice} onCredit={p.onCredit} onCreditPayment={p.onCreditPayment} onGendersonLink={p.onGendersonLink} />}
    </div>}
    {tab === "wallet" && !unavailable && <section className="portal-panel portal-table-panel"><header><div><span className="portal-eyebrow">REVISIÓN MANUAL</span><h2>Solicitudes de recarga</h2></div><span className="portal-muted">{pending} pendientes</span></header>{p.walletRequests.length ? <div className="portal-list">{p.walletRequests.map((request) => {
      const customer = p.customers.find((item) => item.user_id === request.customer_user_id), credit = request.kind === "credit";
      return <article className="portal-wallet-request" key={request.id}><div className="portal-wallet-request-main"><span className="portal-list-icon"><WalletCards size={17} /></span><div><strong>{cash(request.amount)} · {credit ? "Solicitud de crédito" : "Solicitud de recarga"}</strong><small>{customer?.full_name || "Cliente"} · {customer?.email || ""}</small><small>{request.notes || "Sin nota"} · {date(request.created_at)}</small></div><span className="portal-status pending">Pendiente</span></div><div className="portal-wallet-request-actions">{credit ? <p className="portal-admin-warning"><CircleAlert size={15} />El crédito se administra directamente desde la ficha de cada cliente.</p> : <><label>Referencia comprobada<input value={p.referenceDrafts[request.id] || ""} onChange={(e) => p.setReferenceDrafts((state) => Object.assign({}, state, { [request.id]: e.target.value }))} placeholder="Clave de rastreo bancaria" /></label><button className="portal-primary-button compact" disabled={p.busy === "wallet:" + request.id} onClick={() => p.onResolveWallet(request, true)}>Acreditar saldo</button></>}<button className="portal-text-button danger" disabled={p.busy === "wallet:" + request.id} onClick={() => p.onResolveWallet(request, false)}>Rechazar solicitud</button></div></article>;
    })}</div> : <div><Empty text="No hay recargas pendientes. Cuando un cliente solicite saldo, podrás revisar su referencia aquí." /><button className="portal-link-button" onClick={() => setTab("audit")}>Ver historial de actividad <ArrowRight size={14} /></button></div>}</section>}
    {tab === "reports" && !unavailable && <section className="portal-panel"><header><div><span className="portal-eyebrow">GARANTÍAS</span><h2>Reportes de clientes</h2></div><span className="portal-muted">{p.reports.length} registros</span></header>{p.reports.length ? <div className="portal-admin-cards">{p.reports.map((report) => <article className="portal-admin-card" key={report.id}><div className="portal-admin-card-head"><span className="portal-list-icon"><LifeBuoy size={17} /></span><span className={"portal-status " + report.status}>{report.status === "resolved" ? "Resuelto" : report.status === "in_progress" ? "En atención" : "Abierto"}</span></div><h3>{report.customer_name} · {report.service}</h3><p>{reportNames[report.problem] || report.problem}</p><small>{report.details || "Sin detalles"} · {date(report.created_at)}</small><textarea rows="3" value={p.responseDrafts[report.id] ?? report.response ?? ""} onChange={(e) => p.setResponseDrafts((state) => Object.assign({}, state, { [report.id]: e.target.value }))} placeholder="Respuesta para el cliente" /><div className="portal-admin-card-actions"><button className="portal-secondary-button small" disabled={p.busy === "report:" + report.id} onClick={() => p.onReport(report, "in_progress")}>En atención</button><button className="portal-primary-button compact" disabled={p.busy === "report:" + report.id} onClick={() => p.onReport(report, "resolved")}>Resolver</button></div></article>)}</div> : <Empty text="Todavía no hay reportes de garantía enviados desde la tienda." />}</section>}
    {tab === "renewals" && !unavailable && <section className="portal-panel"><header><div><span className="portal-eyebrow">RENOVACIONES</span><h2>Solicitudes de renovación</h2></div><span className="portal-muted">{openRenewals} abiertas</span></header>{p.renewals.length ? <div className="portal-admin-cards">{p.renewals.map((item) => <article className="portal-admin-card" key={item.id}><div className="portal-admin-card-head"><span className="portal-list-icon"><RefreshCw size={17} /></span><span className={"portal-status " + item.status}>{renewalNames[item.status] || item.status}</span></div><h3>{item.customer_name} · {item.service}</h3><p>{item.profile_name} · Vence {date(item.expires_on)}</p><small>{item.notes || "Sin nota"} · {date(item.created_at)}</small><textarea rows="3" value={p.responseDrafts[item.id] ?? item.response ?? ""} onChange={(e) => p.setResponseDrafts((state) => Object.assign({}, state, { [item.id]: e.target.value }))} placeholder="Respuesta o seguimiento" /><div className="portal-admin-card-actions">{item.status === "pending" && <button className="portal-secondary-button small" disabled={p.busy === "renewal:" + item.id} onClick={() => p.onRenewal(item, "approved")}>Tomar solicitud</button>}{item.status !== "completed" && item.status !== "rejected" && <><button className="portal-text-button danger" disabled={p.busy === "renewal:" + item.id} onClick={() => p.onRenewal(item, "rejected")}>Rechazar</button><button className="portal-primary-button compact" disabled={p.busy === "renewal:" + item.id} onClick={() => p.onRenewal(item, "completed")}>Marcar atendida</button></>}</div></article>)}</div> : <Empty text="Todavía no hay solicitudes de renovación enviadas desde la tienda." />}</section>}
    {tab === "inventory" && !unavailable && <section className="portal-panel"><header><div><span className="portal-eyebrow">DISTRIBUCIÓN AUTORIZADA</span><h2>Publicación y disponibilidad</h2><p>Publica perfiles y cuentas completas libres del inventario. Configura precios aquí; una opción sin precio no se puede comprar.</p></div></header>{p.inventory.length ? <div className="portal-inventory-grid">{p.inventory.map((item) => {
      const priceInputs = [
        ["public_profile", "Perfil · Cliente", item.public_profile_price, item.public_profile_price_mixed],
        ["reseller_profile", "Perfil · Distribuidor", item.reseller_profile_price, item.reseller_profile_price_mixed],
        ["public_account", "Cuenta completa · Cliente", item.public_account_price, item.public_account_price_mixed],
        ["reseller_account", "Cuenta completa · Distribuidor", item.reseller_account_price, item.reseller_account_price_mixed],
      ];
      const drafts = p.basePriceDrafts[item.service] || {};
      const unpublishedStock = Number(item.unpublished_profiles || 0) + Number(item.unpublished_full_accounts || 0);
      return <article className="portal-inventory-card" key={item.service}>
        <header><div><span className="portal-inventory-mark">{(item.store_title || item.service).slice(0, 1).toUpperCase()}</span><div><h3>{item.store_title || item.service}</h3><small>{item.service}</small></div></div><span className={item.published_accounts ? "portal-stock available" : "portal-stock empty"}><i />{item.published_accounts ? "Publicado" : "Sin publicar"}</span></header>
        <div className="portal-inventory-counts"><div><strong>{item.unpublished_profiles || 0}</strong><small>perfiles por publicar</small></div><div><strong>{item.unpublished_full_accounts || 0}</strong><small>cuentas por publicar</small></div><div><strong>{item.published_profiles || 0} / {item.published_full_accounts || 0}</strong><small>perfiles / cuentas publicadas disponibles</small></div></div>
        <div className="portal-inventory-prices"><strong>Precios publicados</strong>{priceInputs.map(([field, label, current, mixed]) => {
          const currentLabel = mixed ? "Varias tarifas" : current == null ? "Sin configurar" : cash(current);
          return <label key={field}>{label}<small>Actual: {currentLabel}</small><input type="number" min="0" max="9999999999.99" step="0.01" value={drafts[field] ?? ""} placeholder={mixed ? "Homogeneizar tarifa" : current == null ? "Precio por confirmar" : cash(current)} onChange={(event) => p.setBasePriceDrafts((state) => Object.assign({}, state, { [item.service]: Object.assign({}, state[item.service] || {}, { [field]: event.target.value }) }))} /></label>;
        })}</div>
        <p className="portal-inventory-help">Un precio de $0 o sin configurar pausa las ventas de esa opción. El precio de distribuidor debe ser menor que el público. Guardar aplica a todas las cuentas de esta plataforma.</p>
        <div className="portal-inventory-actions"><button className="portal-secondary-button small" disabled={p.busy === "base-price:" + item.service || !Object.values(drafts).some((value) => String(value).trim() !== "")} onClick={() => p.onSaveBasePrices(item.service)}>{p.busy === "base-price:" + item.service ? "Guardando…" : "Guardar precios"}</button><button className="portal-secondary-button small" disabled={p.busy === "publish:" + item.service || Number(item.published_accounts || 0) === 0} onClick={() => p.onPublish(item.service, false)}>Pausar publicación</button><button className="portal-primary-button compact" disabled={p.busy === "publish:" + item.service || unpublishedStock === 0} onClick={() => p.onPublish(item.service, true)}>Publicar disponibles</button></div>
        {unpublishedStock > 0 && <StoreBatchForm service={item.service} busy={Boolean(p.busy)} onPublish={p.onPublishBatch} />}
      </article>;
    })}</div> : <Empty text="No hay cuentas en el inventario de esta administración. Agrega cuentas y guarda sus accesos para publicarlas." />}</section>}
    {tab === "audit" && !unavailable && <section className="portal-panel portal-table-panel"><header><div><span className="portal-eyebrow">TRAZABILIDAD</span><h2>Auditoría administrativa</h2></div><span className="portal-muted">{p.audit.length} eventos recientes</span></header>{p.audit.length ? <div className="portal-table-wrap"><table><thead><tr><th>Fecha</th><th>Acción</th><th>Cliente</th><th>Detalle</th></tr></thead><tbody>{p.audit.map((entry) => <tr key={entry.id}><td>{date(entry.created_at)}</td><td>{auditLabel(entry.action)}</td><td>{entry.customer_name || "—"}</td><td><code>{JSON.stringify(entry.details || {})}</code></td></tr>)}</tbody></table></div> : <Empty text="Aún no hay cambios administrativos registrados." />}</section>}
  </div>;
}

function StoreBatchForm({ service, busy, onPublish }) {
  const [rawCodes, setRawCodes] = useState("");
  const [prices, setPrices] = useState({});
  const [confirmed, setConfirmed] = useState(false);
  const lock = useRef(false);
  const codes = rawCodes.trim().toUpperCase().split(/[\s,;]+/).filter(Boolean);
  const validCodes = codes.length >= 1 && codes.length <= 10 && new Set(codes).size === codes.length
    && codes.every((code) => /^[A-Z0-9]{1,10}-[A-Z0-9]{8}$/.test(code));
  const fields = [
    ["public_profile", "Perfil · Cliente"], ["reseller_profile", "Perfil · Distribuidor"],
    ["public_account", "Cuenta completa · Cliente"], ["reseller_account", "Cuenta completa · Distribuidor"],
  ];
  const amounts = Object.fromEntries(fields.map(([field]) => [field, Number(prices[field])]));
  const validPrices = fields.every(([field]) => /^\d{1,10}(\.\d{1,2})?$/.test(prices[field] || "") && amounts[field] > 0)
    && amounts.reseller_profile < amounts.public_profile && amounts.reseller_account < amounts.public_account;
  async function submit(event) {
    event.preventDefault();
    if (busy || lock.current || !validCodes || !validPrices || !confirmed) return;
    lock.current = true;
    try {
      if (await onPublish(service, codes, amounts)) {
        setRawCodes(""); setPrices({}); setConfirmed(false);
      }
    } finally { lock.current = false; }
  }
  return <details className="portal-inventory-batch">
    <summary>Publicar un lote específico</summary>
    <form className="portal-form" onSubmit={submit}>
      <label>Códigos de inventario
        <small>Hasta 10, separados por comas o saltos de línea. No pegues correos ni contraseñas.</small>
        <textarea rows={3} maxLength={220} value={rawCodes} onChange={(event) => { setRawCodes(event.target.value); setConfirmed(false); }} disabled={busy} />
      </label>
      {rawCodes.trim() && !validCodes && <p className="portal-inventory-help">Revisa el formato y evita repetir códigos.</p>}
      {fields.map(([field, label]) => <label key={field}>{label}
        <input type="number" min="0.01" max="9999999999.99" step="0.01" required value={prices[field] || ""} disabled={busy}
          onChange={(event) => { setPrices({ ...prices, [field]: event.target.value }); setConfirmed(false); }} />
      </label>)}
      {fields.every(([field]) => prices[field]) && !validPrices && <p className="portal-inventory-help">Los precios de distribuidor deben ser menores que los de cliente.</p>}
      {validCodes && validPrices && <label className="portal-batch-confirm">
        <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} disabled={busy} />
        Solo estas {codes.length} cuentas de {service}. Las demás conservan sus precios.
      </label>}
      <button className="portal-primary-button compact" disabled={busy || !validCodes || !validPrices || !confirmed}>Publicar solo este lote</button>
    </form>
  </details>;
}

function AdminLoadError({ text, onRetry }) {
  return <section className="portal-panel">
    <p className="portal-banner error" role="alert"><CircleAlert size={17} />{text}</p>
    <button className="portal-secondary-button small" onClick={onRetry}><RefreshCw size={15} />Reintentar</button>
  </section>;
}

function CustomerAdmin(p) {
  return <section className="portal-panel portal-customer-detail"><header><div><span className="portal-eyebrow">CLIENTE SELECCIONADO</span><h2 id="portal-customer-details" tabIndex={-1} data-action-target>{p.customer.full_name}</h2><p>{p.customer.email}</p></div><span className={"portal-tier-badge " + (p.customer.tier === "reseller" ? "reseller" : "")}>{p.customer.tier === "reseller" ? "Distribuidor" : "Cliente"}</span></header>
    <div className="portal-mini-stats"><div><small>Saldo</small><strong>{cash(p.wallet?.balance ?? p.customer.balance)}</strong></div><div><small>Compras</small><strong>{p.customer.purchase_count || 0}</strong></div><div><small>Total vendido</small><strong>{cash(p.customer.sales_total)}</strong></div></div>
    <StoreCreditAdmin key={p.customer.user_id} customer={p.customer} wallet={p.wallet} busy={Boolean(p.busy)} onCredit={p.onCredit} onPayment={p.onCreditPayment} />
    {p.customer.full_name?.trim().toLowerCase() === "genderson" && <div className="portal-credit-exception"><span><BadgeCheck size={17} />Vínculo con el registro interno de Genderson</span>{p.customer.genderson_verified ? <p>Perfil interno vinculado.</p> : <><p>Verifica la identidad antes de vincular esta cuenta con el registro interno existente.</p><button className="portal-secondary-button small" disabled={Boolean(p.busy)} onClick={() => p.onGendersonLink(p.customer)}>Vincular perfil interno</button></>}</div>}

    <div className="portal-custom-prices"><div><span className="portal-eyebrow">PRECIOS POR CLIENTE</span><p>Un precio vacío conserva el precio del nivel asignado.</p></div>{p.catalogUnavailable ? <AdminLoadError onRetry={p.onRetry} text="No se pudo cargar el catálogo para editar precios personalizados." /> : p.catalog.length ? p.catalog.map((item) => <div className="portal-custom-price-row" key={item.service}><strong>{item.store_title || item.service}</strong><span>{item.service}</span>{["profile", "full_account"].map((delivery) => {
      const current = p.prices.find((x) => x.service === item.service && x.delivery_type === delivery);
      const key = p.customer.user_id + ":" + item.service + ":" + delivery;
      const base = delivery === "profile" ? item.profile_price : item.account_price;
      const value = p.drafts[key] ?? (current ? String(current.price) : "");
      return <label key={delivery}>{delivery === "profile" ? "Perfil" : "Cuenta completa"}<small>Base: {Number(base) > 0 ? cash(base) : "Precio por confirmar"}</small><input type="number" min="0" step="0.01" value={value} placeholder={current ? "Excepción guardada" : "Usar precio base"} onChange={(e) => p.setDrafts((state) => Object.assign({}, state, { [key]: e.target.value }))} /><button className="portal-secondary-button small" disabled={p.busy === "price:" + key} onClick={() => p.onPrice(p.customer, item.service, delivery, value)}>{p.busy === "price:" + key ? "Guardando…" : value === "" && current ? "Quitar excepción" : "Guardar"}</button></label>;
    })}</div>) : <Empty text="Publica un producto con precio para personalizarlo." />}</div>
    <div className="portal-admin-ledger"><header><div><span className="portal-eyebrow">MOVIMIENTOS</span><h3>Historial del monedero</h3></div></header>{p.wallet?.movements?.length ? <div className="portal-list">{p.wallet.movements.slice(0, 12).map((entry) => <div className="portal-list-row" key={entry.id}><span className="portal-list-icon"><History size={16} /></span><div className="portal-list-copy"><strong>{movementNames[entry.kind] || entry.kind} · {cash(entry.amount)}</strong><small>{entry.transfer_reference || "Sin referencia"} · {date(entry.created_at)}</small></div></div>)}</div> : <Empty text="No hay movimientos registrados." />}</div>
  </section>;
}

function Stat({ icon: Icon, label, value, foot }) {
  return <article className="portal-stat"><span className="portal-stat-icon"><Icon size={18} /></span><small>{label}</small><strong>{value}</strong><span>{foot}</span></article>;
}
function PurchaseRow({ item, showExpiry = false }) {
  const service = item.service || "Producto";
  const name = service.toLocaleLowerCase("es-MX");
  const brand = name.startsWith("canva") ? "canva" : /^(?:hbo\s+)?max(?:\s|$)/.test(name) ? "max"
    : name.startsWith("netflix") ? "netflix" : name.startsWith("spotify") ? "spotify" : "";
  const dateDetail = item.state === "cancelled" ? "Cancelado"
    : item.expires_on ? `Vence el ${date(item.expires_on)}` : item.manual_delivery ? "Producto" : "Sin fecha de vencimiento";
  return <div className="portal-home-purchase">
    <span className={`portal-home-product-mark ${brand}`} aria-hidden="true">
      {brand === "max" ? "max" : brand ? service.slice(0, 1).toUpperCase() : <Package size={17} />}
    </span>
    <div className="portal-home-purchase-copy">
      <strong>{service}{item.profile_name ? ` · ${item.profile_name}` : ""}</strong>
      <small>{showExpiry ? dateDetail : `${date(item.created_at)} · ${dateDetail}`}</small>
    </div>
    {!showExpiry && <strong className="portal-home-purchase-amount">{cash(item.amount)}</strong>}
  </div>;
}
function Empty({ text }) { return <div className="portal-empty"><span><Boxes size={21} /></span><p>{text}</p></div>; }
function Dialog({ title, onClose, children }) {
  const titleRef = useRef(null);
  useEffect(() => {
    const trigger = document.activeElement;
    titleRef.current?.focus({ preventScroll: true });
    return () => { if (trigger?.isConnected) trigger.focus({ preventScroll: true }); };
  }, []);
  return <div className="portal-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><section className="portal-dialog" role="dialog" aria-modal="true" aria-labelledby="portal-dialog-title"><header><div><span className="portal-eyebrow">PORTAL</span><h2 id="portal-dialog-title" ref={titleRef} tabIndex={-1} data-action-target>{title}</h2></div><button className="portal-icon-button" aria-label="Cerrar" onClick={onClose}><X size={18} /></button></header>{children}</section></div>;
}
function auditLabel(action) {
  const labels = { customer_profile_changed: "Perfil actualizado", customer_tier_changed: "Nivel de cliente actualizado", customer_price_changed: "Precio personalizado actualizado", store_base_prices_changed: "Precios de tienda actualizados", renewal_requested: "Renovación solicitada", renewal_request_updated: "Solicitud de renovación actualizada", genderson_credit_exception_changed: "Excepción de crédito modificada", genderson_portal_identity_linked: "Identidad de Genderson vinculada", wallet_entry_recorded: "Movimiento de monedero registrado", wallet_request_resolved: "Solicitud de saldo resuelta", warranty_report_updated: "Garantía actualizada", store_inventory_publication_changed: "Disponibilidad publicada o pausada" };
  return labels[action] || action;
}

