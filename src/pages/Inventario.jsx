import { useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowLeft, Boxes, Check, ChevronDown, ClipboardPaste, Download, FileUp, List, Plus, Search, Trash2, UserPlus, X } from "lucide-react";
import { supabase } from "../lib/supabaseClient";
import InventoryPlatforms from "./InventoryPlatforms";
import { canRenewInventory, validRenewalWindow, canConfirmNetflixRenewal, isNetflixRenewal, netflixReleaseNotice } from "../lib/inventoryRenewal";
import { useActionFocus } from "../lib/actionFocus";
import "./Inventario.css";

const KEY = "sistema-negocio:inventory:v1";
const TABLE = "inventario_cuentas";
const PAGE_SIZE = 20;
const EXPORT_PAGE_SIZE = 500;
const inventoryCurrency = new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" });
const INVENTORY_COLUMNS = "id,user_id,created_at,service,account_label,provider,purchase_date,duration,unit,customers,cost,notes,profile_capacity,inventory_operational_status,store_published,store_title,store_description,store_public_profile_price,store_public_account_price,store_reseller_profile_price,store_reseller_account_price";
const SERVICES = ["Netflix", "Prime Video", "Disney+", "ViX", "Spotify", "Max", "Paramount+", "Crunchyroll", "Otro"];
const UNITS = { days: "días", months: "meses", years: "años" };
const STANDARD_CYCLE_DAYS = 28;
const SPOTIFY_BATCH_CYCLE_DAYS = 80;
const MAX_ACCOUNT_COST = 9999999999.99;
const isSpotify = (service) => service.trim().toLocaleLowerCase("es-MX") === "spotify";
const batchCycleDays = (service) => isSpotify(service) ? SPOTIFY_BATCH_CYCLE_DAYS : STANDARD_CYCLE_DAYS;
const blankBatch = () => ({ service: "Netflix", provider: "", purchaseDate: today(), profileCapacity: "5", cost: "" });

const inventoryDate = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City", year:"numeric", month:"2-digit", day:"2-digit" });
function today() {
  const parts = Object.fromEntries(inventoryDate.formatToParts(new Date()).map(({type,value})=>[type,value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
function parseDate(value) {
  if (!value) return null;
  const [y, m, d] = value.split("-").map(Number);
  return new Date(y, m - 1, d, 12);
}
function expiration(purchaseDate, duration, unit) {
  const date = parseDate(purchaseDate);
  const n = Number(duration);
  if (!date || !Number.isInteger(n) || n < 1) return "";
  if (unit === "days") date.setDate(date.getDate() + n);
  else {
    const day = date.getDate();
    date.setDate(1);
    if (unit === "years") date.setFullYear(date.getFullYear() + n);
    else date.setMonth(date.getMonth() + n);
    date.setDate(Math.min(day, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()));
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function dateLabel(value) {
  return parseDate(value)?.toLocaleDateString("es-MX", { day: "2-digit", month: "short", year: "numeric" }) || "—";
}
function daysLeft(value) {
  const date = parseDate(value);
  return date ? Math.round((date - parseDate(today())) / 86400000) : null;
}
function statusFor(value) {
  const days = daysLeft(value);
  if (days === null) return { key: "unknown", label: "Sin fecha" };
  if (days < 0) return { key: "expired", label: "Vencida" };
  if (days <= 7) return { key: "soon", label: days === 0 ? "Vence hoy" : `Vence en ${days} d` };
  return { key: "active", label: "Vigente" };
}
function inventoryStatus(row, expirationDate) {
  return row.operationalStatus === "replaced"
    ? { key: "suspended", label: "Cuenta suspendida" }
    : statusFor(expirationDate);
}
function keyFor(userId) { return `${KEY}:${userId || "local"}`; }
function load(userId) {
  try {
    const value = JSON.parse(localStorage.getItem(keyFor(userId)) || "[]");
    return Array.isArray(value) ? value : [];
  } catch { return []; }
}
function id() { return globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`; }
function generateAccountIdentifier(service, recordId = id()) {
  const prefix = String(service || "CUENTA").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 10).toUpperCase() || "CUENTA";
  const suffix = recordId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8).toUpperCase();
  return `${prefix}-${suffix}`;
}
function validEmail(value) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value); }
function accountKey(service, email) {
  return `${String(service || "").trim().toLocaleLowerCase("es-MX")}\u0000${String(email || "").trim().toLocaleLowerCase("es-MX")}`;
}
function fromDatabase(row) {
  return { id: row.id, ownerId: row.user_id, createdAt: row.created_at || row.createdAt || null, service: row.service, accountLabel: row.account_label, provider: row.provider,
    purchaseDate: row.purchase_date, duration: row.duration, unit: row.unit,
    profileCapacity: row.profile_capacity ?? 5, customers: Array.isArray(row.customers) ? row.customers : [], cost: row.cost ?? "", notes: row.notes || "",
    storePublished: row.store_published ?? false, storeTitle: row.store_title || row.service, storeDescription: row.store_description || "",
    storePublicProfilePrice: row.store_public_profile_price ?? "", storePublicAccountPrice: row.store_public_account_price ?? "",
    storeResellerProfilePrice: row.store_reseller_profile_price ?? "", storeResellerAccountPrice: row.store_reseller_account_price ?? "",
    operationalStatus: row.inventory_operational_status || "available" };
}
function mergeCustomerNames(legacyNames, assignedNames) {
  const names = new Map();
  for (const value of [...(Array.isArray(legacyNames) ? legacyNames : []), ...(Array.isArray(assignedNames) ? assignedNames : [])]) {
    const name = String(value || "").trim();
    if (!name) continue;
    const key = name.toLocaleLowerCase("es-MX");
    if (!names.has(key)) names.set(key, name);
  }
  return [...names.values()];
}
function toDatabase(row, userId) {
  const cycle = Number(row.duration);
  const validCycle = Number.isInteger(cycle) && cycle >= 1 && cycle <= 3650 && Object.hasOwn(UNITS, row.unit);
  return { id: row.id, user_id: row.ownerId || userId, service: row.service, account_label: row.accountLabel,
    provider: row.provider, purchase_date: row.purchaseDate, duration: validCycle ? cycle : STANDARD_CYCLE_DAYS,
    unit: validCycle ? row.unit : "days", profile_capacity: Number(row.profileCapacity || 5), customers: row.customers, cost: row.cost === "" ? null : row.cost, notes: row.notes,
    store_published: Boolean(row.storePublished), store_title: row.storeTitle || "", store_description: row.storeDescription || "",
    store_public_profile_price: row.storePublicProfilePrice === "" ? null : Number(row.storePublicProfilePrice),
    store_public_account_price: row.storePublicAccountPrice === "" ? null : Number(row.storePublicAccountPrice),
    store_reseller_profile_price: row.storeResellerProfilePrice === "" ? null : Number(row.storeResellerProfilePrice),
    store_reseller_account_price: row.storeResellerAccountPrice === "" ? null : Number(row.storeResellerAccountPrice) };
}
function blank() {
  return { service: "Netflix", accountLabel: generateAccountIdentifier("Netflix"), accessUsername: "", accessPassword: "", provider: "", purchaseDate: today(), duration: "28", unit: "days", profileCapacity: "5", customers: "", cost: "", notes: "", storePublished: false, storeTitle: "", storeDescription: "", storePublicProfilePrice: "", storePublicAccountPrice: "", storeResellerProfilePrice: "", storeResellerAccountPrice: "" };
}
function formFrom(row) {
  return { service: row.service, accountLabel: row.accountLabel, provider: row.provider, purchaseDate: row.purchaseDate, duration: String(row.duration ?? STANDARD_CYCLE_DAYS), unit: row.unit || "days", profileCapacity: String(row.profileCapacity ?? 5), customers: (row.customers || []).join(", "), cost: row.cost ?? "", notes: row.notes || "", storePublished: row.storePublished || false, storeTitle: row.storeTitle || row.service, storeDescription: row.storeDescription || "", storePublicProfilePrice: row.storePublicProfilePrice ?? "", storePublicAccountPrice: row.storePublicAccountPrice ?? "", storeResellerProfilePrice: row.storeResellerProfilePrice ?? "", storeResellerAccountPrice: row.storeResellerAccountPrice ?? "" };
}
function parseInventoryBatch(value, defaults) {
  const lines = value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return { error: "Pega o escribe al menos una cuenta." };
  if (lines.length > 10) return { error: "Puedes agregar hasta 10 cuentas por lote." };
  const sharedCapacity = Number(defaults.profileCapacity);
  if (!Number.isInteger(sharedCapacity) || sharedCapacity < 1 || sharedCapacity > 20) return { error: "La capacidad debe ser de 1 a 20 perfiles." };
  const rawCost = defaults.cost.trim();
  const sharedCost = rawCost === "" ? "" : Number(rawCost);
  if (rawCost !== "" && (!/^(?:[0-9]+(?:\.[0-9]{1,2})?|\.[0-9]{1,2})$/.test(rawCost) || !Number.isFinite(sharedCost) || sharedCost > MAX_ACCOUNT_COST)) {
    return { error: "Indica un costo por cuenta válido, con un máximo de dos decimales." };
  }
  const rows = [];
  for (const [index, line] of lines.entries()) {
    // Split only the identity columns. Everything after the email belongs to
    // the password, so repeated passwords (and passwords containing '|') are
    // never interpreted as duplicate account identifiers or extra columns.
    const delimiter = line.includes("|") ? "|" : "\t";
    const firstSeparator = line.indexOf(delimiter);
    const secondSeparator = line.indexOf(delimiter, firstSeparator + delimiter.length);
    if (firstSeparator < 0) return { error: `Línea ${index + 1}: usa correo | contraseña, o servicio | correo | contraseña.` };
    const firstField = line.slice(0, firstSeparator).trim();
    const secondField = (secondSeparator < 0
      ? line.slice(firstSeparator + delimiter.length)
      : line.slice(firstSeparator + delimiter.length, secondSeparator)).trim();
    const serviceText = secondSeparator < 0 ? defaults.service : firstField;
    const service = isSpotify(serviceText) ? "Spotify" : serviceText;
    const accessUsername = secondSeparator < 0 ? firstField : secondField;
    const accessPassword = (secondSeparator < 0
      ? line.slice(firstSeparator + delimiter.length)
      : line.slice(secondSeparator + delimiter.length)).trim();
    const recordId = id();
    const row = {
      id: recordId,
      service,
      accountLabel: generateAccountIdentifier(service, recordId),
      accessUsername,
      accessPassword,
      provider: defaults.provider.trim(),
      profileCapacity: sharedCapacity,
      purchaseDate: defaults.purchaseDate,
      duration: batchCycleDays(service),
      unit: "days",
      cost: sharedCost,
    };
    if (!row.service || row.service.length > 100) return { error: `Línea ${index + 1}: indica una plataforma válida.` };
    if (!validEmail(row.accessUsername) || row.accessUsername.length > 254) return { error: `Línea ${index + 1}: escribe un correo electrónico válido.` };
    if (!row.accessPassword || row.accessPassword.length > 500) return { error: `Línea ${index + 1}: agrega una contraseña de hasta 500 caracteres.` };
    if (!row.provider) return { error: "Indica el proveedor general del lote." };
    if (row.provider.length > 100) return { error: `Línea ${index + 1}: revisa el largo del proveedor.` };
    const duplicate = rows.some((item) => accountKey(item.service, item.accessUsername) === accountKey(row.service, row.accessUsername));
    if (duplicate) return { error: `Línea ${index + 1}: esta misma combinación de plataforma y correo ya aparece en el lote. Puedes repetir una contraseña si el correo de la cuenta es distinto.` };
    if (!Number.isInteger(row.profileCapacity) || row.profileCapacity < 1 || row.profileCapacity > 20) return { error: "La capacidad debe ser de 1 a 20 perfiles." };
    const date = parseDate(row.purchaseDate);
    if (!date || date.toISOString().slice(0, 10) !== row.purchaseDate) return { error: `Línea ${index + 1}: fecha inválida; usa AAAA-MM-DD.` };
    rows.push(row);
  }
  return { rows };
}

export default function Inventario({ userId, isSuperadmin = false, canEdit = true }) {
  const reveal = useActionFocus();
  const [summary, setSummary] = useState({ key: "", rows: [], error: "" });
  const [valuation, setValuation] = useState({ key: "", data: null, error: false });
  const [pageResult, setPageResult] = useState({ key: "", rows: [], total: 0, error: "" });
  const [refreshToken, setRefreshToken] = useState(0);
  const [page, setPage] = useState(1);
  const [submittedQuery, setSubmittedQuery] = useState("");
  const [exporting, setExporting] = useState(false);
  const toolsMenu = useRef(null);
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");
  const [serviceFilter, setServiceFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [inventoryView, setInventoryView] = useState("platforms");
  const [renewal, setRenewal] = useState(null);
  const [renewalSaving, setRenewalSaving] = useState(false);
  const [renewalNotice, setRenewalNotice] = useState("");
  const renewalTrigger = useRef(null);
  const renewalLock = useRef(false);
  const [formOpen, setFormOpen] = useState(false);
  const [addChoiceOpen, setAddChoiceOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchText, setBatchText] = useState("");
  const [batchDefaults, setBatchDefaults] = useState(blankBatch);
  const [batchSaving, setBatchSaving] = useState(false);
  const [batchNotice, setBatchNotice] = useState("");
  const [issueOpen, setIssueOpen] = useState(false);
  const [issueSearch, setIssueSearch] = useState("");
  const [issueResults, setIssueResults] = useState({ query: "", rows: [], total: 0, error: "" });
  const [issueAccountId, setIssueAccountId] = useState("");
  const [issueDescription, setIssueDescription] = useState("");
  const [issueSaving, setIssueSaving] = useState(false);
  const [assignmentOpen, setAssignmentOpen] = useState(false);
  const [assignmentAccount, setAssignmentAccount] = useState(null);
  const [assignmentClients, setAssignmentClients] = useState([]);
  const [assignmentClientId, setAssignmentClientId] = useState("");
  const [assignmentType, setAssignmentType] = useState("profile");
  const [assignmentDate, setAssignmentDate] = useState(today());
  const [assignmentNotes, setAssignmentNotes] = useState("");
  const [assignmentAvailability, setAssignmentAvailability] = useState(null);
  const [assignmentLoading, setAssignmentLoading] = useState(false);
  const [assignmentSaving, setAssignmentSaving] = useState(false);
  const [assignmentNotice, setAssignmentNotice] = useState("");
  const [editingId, setEditingId] = useState(null);
  const credentialsRequest = useRef(0);
  const [form, setForm] = useState(blank);
  const [notice, setNotice] = useState("");
  const [supplierSuggestions, setSupplierSuggestions] = useState([]);
  const summaryKey = JSON.stringify([userId, refreshToken]);
  const pageKey = JSON.stringify([userId, refreshToken, serviceFilter, statusFilter, submittedQuery, page]);
  const browsing = inventoryView === "list";
  const formUsesSuppliers = formOpen || batchOpen;

  function refreshInventory() {
    setRefreshToken((previous) => previous + 1);
  }

  useEffect(() => {
    if (!userId) return;
    let active = true;
    supabase.rpc("inventory_platform_summary").then(({data,error})=>{
      if (active) setSummary({key:summaryKey,rows:data||[],error:error?.message||""});
    });
    return ()=>{active=false;};
  }, [summaryKey, userId]);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    supabase.rpc("inventory_available_value").then(({ data, error }) => {
      if (active) setValuation({ key: summaryKey, data, error: Boolean(error) || !data });
    });
    return () => { active = false; };
  }, [summaryKey, userId]);

  useEffect(() => {
    if (!userId || !browsing) return;
    let active = true;
    supabase.rpc("inventory_platform_page", {
      p_service:serviceFilter==="all"?null:serviceFilter,
      p_status:statusFilter,p_query:submittedQuery,p_page:page,
    }).then(({data,error})=>{
      if (!active) return;
      const total=Number(data?.total)||0;
      const lastPage=Math.max(1,Math.ceil(total/PAGE_SIZE));
      if (!error&&page>lastPage) { setPage(lastPage); return; }
      const rows=(data?.accounts||[]).map(row=>({
        ...fromDatabase(row),
        expirationDate:row.expiration_date||expiration(row.purchase_date,row.duration,row.unit),
        assignedClients:mergeCustomerNames(row.customers,row.assigned_client_names),
        accountUsername:row.account_username||"",
        occupied:Boolean(row.account_occupied),
      }));
      setPageResult({key:pageKey,rows,total,error:error?.message||""});
    });
    return ()=>{active=false;};
  }, [browsing,userId,pageKey,serviceFilter,statusFilter,submittedQuery,page]);

  useEffect(() => {
    if (!canEdit || !formUsesSuppliers) return;
    let active=true;
    supabase.from("suppliers").select("name").eq("user_id",userId).eq("active",true).order("name").then(({data})=>{
      if (active) setSupplierSuggestions(data||[]);
    });
    return ()=>{active=false;};
  }, [canEdit,formUsesSuppliers,userId]);

  useEffect(() => {
    if (!canEdit || !issueOpen) return;
    let active=true;
    const term=issueSearch.trim();
    const timer=setTimeout(()=>{
      supabase.rpc("inventory_platform_page",{p_service:null,p_status:"reportable",p_query:term,p_page:1}).then(({data,error})=>{
        if(active) setIssueResults({query:term,rows:data?.accounts||[],total:Number(data?.total)||0,error:error?.message||""});
      });
    },term?250:0);
    return ()=>{active=false;clearTimeout(timer);};
  },[canEdit,issueOpen,issueSearch,userId]);

  useEffect(() => {
    if (!canEdit || !assignmentOpen) return;
    let active=true;
    supabase.rpc("list_inventory_assignment_clients").then(({data,error})=>{
      if (!active) return;
      setAssignmentClients(error?[]:data||[]);
    });
    return ()=>{active=false;};
  },[canEdit,assignmentOpen,userId]);

  useEffect(() => {
    let active = true;
    if (!assignmentOpen || !assignmentAccount) return () => { active = false; };
    supabase.rpc("inventory_account_assignment_options", {
      p_inventory_account_id: assignmentAccount.id,
      p_starts_on: assignmentDate || today(),
    }).then(({ data, error }) => {
      if (!active) return;
      if (error) setAssignmentNotice(`No se pudo consultar la disponibilidad: ${error.message}`);
      else setAssignmentAvailability(Array.isArray(data) ? data[0] || null : data);
      setAssignmentLoading(false);
    });
    return () => { active = false; };
  }, [assignmentOpen, assignmentAccount, assignmentDate]);

  const summaryCurrent=summary.key===summaryKey;
  const loadingSummary=!summaryCurrent;
  const loadingPage=browsing&&pageResult.key!==pageKey;
  const pageError=loadingPage?"":pageResult.error;
  const accounts=browsing&&!loadingPage&&!pageError?pageResult.rows:[];
  const totalMatches=loadingPage?0:pageResult.total;
  const lastPage=Math.max(1,Math.ceil(totalMatches/PAGE_SIZE));
  const totals=summary.rows.reduce((result, row)=>({
    accounts:result.accounts+Number(row.account_count||0),
    expired:result.expired+Number(row.expired_count||0),
    soon:result.soon+Number(row.soon_count||0),
  }),{accounts:0,expired:0,soon:0});
  const services=[...new Set([...summary.rows.map(row=>row.service),...SERVICES])].sort((a,b)=>a.localeCompare(b,"es-MX"));
  const isExpiredView=statusFilter==="expired";
  const isSoonView=statusFilter==="soon";
  const renewalListTitle=isExpiredView?"Cuentas vencidas":isSoonView?"Cuentas próximas a vencer":"";
  const renewalEnd=renewal?expiration(renewal.startsOn,renewal.row.duration,renewal.row.unit):"";
  const renewalIsNetflix=renewal && isNetflixRenewal(renewal.row.service);
  const showRenewal = (row, status) => isNetflixRenewal(row.service)
    ? canConfirmNetflixRenewal(row, today()) : canRenewInventory(status, row.operationalStatus);
  const canSaveRenewal=renewal && (!renewalIsNetflix || (!renewal.loading && renewal.acknowledgeActive && renewalEnd > today())) && validRenewalWindow({ startsOn: renewal.startsOn, endsOn: renewalEnd, previousEnd: renewal.row.expirationDate, today: today() });
  const issueQueryReady=issueResults.query===issueSearch.trim();

  function openInventory(service="all", status="all", term="") {
    setInventoryView("list");setServiceFilter(service);setStatusFilter(status);
    setQuery(term);setSubmittedQuery(term);setPage(1);
    reveal("inventory-list-title");
  }
  function openPlatforms() {
    setInventoryView("platforms");setQuery("");setSubmittedQuery("");setPage(1);
    reveal("inventory-platforms-title");
  }
  function submitSearch(event) {
    event.preventDefault();
    const term=query.trim();
    if (browsing) {setSubmittedQuery(term);setPage(1);reveal("inventory-results");}
    else if (term) openInventory("all","all",term);
  }
  function openIssue() {
    if (toolsMenu.current) toolsMenu.current.open=false;
    setIssueResults({query:null,rows:[],total:0,error:""});
    setIssueOpen(true);setIssueSearch("");setIssueAccountId("");setIssueDescription("");
  }

  async function openRenewal(row, trigger) {
    if (!canEdit || !showRenewal(row, inventoryStatus(row, row.expirationDate).key)) return;
    const netflix = isNetflixRenewal(row.service);
    const request = {};
    renewalTrigger.current = trigger;
    setRenewal({ row, startsOn: today(), request, loading: netflix });
    setNotice("");
    setRenewalNotice("");
    if (!netflix) return;
    try {
      const { data, error } = await supabase.rpc("get_or_cancel_netflix_inventory_release", { p_account_id: row.id, p_cancel: false });
      if (error) throw error;
      setRenewal(current => current?.request === request
        ? { ...current, loading: false, startsOn: data?.state === "pending" ? data.starts_on : current.startsOn,
            pending: data?.state === "pending" ? data : null, needsReview: data?.state === "needs_review" }
        : current);
    } catch {
      // The confirmation RPC still validates the account and its cycle.
      setRenewal(current => current?.request === request ? { ...current, loading: false } : current);
    }
  }

  function closeRenewal(restoreFocus = true) {
    setRenewal(null);
    setRenewalNotice("");
    const trigger = renewalTrigger.current;
    renewalTrigger.current = null;
    if (restoreFocus) trigger?.focus();
  }

  async function cancelNetflixRelease() {
    if (!renewal?.pending || renewalLock.current) return;
    renewalLock.current = true;
    setRenewalSaving(true);
    setRenewalNotice("");
    try {
      const { data, error } = await supabase.rpc("get_or_cancel_netflix_inventory_release", {
        p_account_id: renewal.row.id, p_cancel: true,
      });
      if (error) throw error;
      closeRenewal(false);
      refreshInventory();
      setNotice(data ? "Liberación automática cancelada. No se cambió la cuenta." : "Ya no hay una liberación pendiente. Revisa el estado actualizado.");
    } catch {
      setRenewalNotice("No se pudo cancelar. Vuelve a intentarlo.");
    } finally {
      renewalLock.current = false;
      setRenewalSaving(false);
    }
  }

  async function saveRenewal(event) {
    event.preventDefault();
    if (!canEdit || !renewal || renewalLock.current || !canSaveRenewal) return;
    const { row, startsOn } = renewal;
    renewalLock.current = true;
    setRenewalSaving(true);
    setRenewalNotice("");
    try {
      if (isNetflixRenewal(row.service)) {
        const { data, error } = await supabase.rpc("confirm_netflix_inventory_full_release", {
          p_account_id: row.id, p_previous_start: row.purchaseDate,
          p_duration: row.duration, p_unit: row.unit, p_new_start: startsOn,
          p_acknowledge_active_clients: renewal.acknowledgeActive === true,
        });
        if (error) throw error;
        const message = data === "renewed"
          ? `Netflix liberada para venta en Inventario. Nuevo vencimiento: ${dateLabel(renewalEnd)}.`
          : null;
        if (!message) {
          const blockers = {
            client_renewal_open: "Resuelve las solicitudes de renovación abiertas antes de liberar la cuenta.",
            missing_access: "Guarda las credenciales vigentes en Inventario antes de liberar la cuenta.",
            acknowledgment_required: "Confirma que quieres desvincular también a los clientes vigentes.",
          };
          setRenewalNotice(blockers[data] || "No se confirmó. Actualiza el inventario y comprueba el estado de la cuenta.");
          return;
        }
        refreshInventory();
        closeRenewal(false);
        setNotice(message);
        document.getElementById("inventory-list-title")?.focus();
        return;
      }
      // Para las otras plataformas solo se actualiza la vigencia.
      const { data, error } = await supabase.from(TABLE).update({ purchase_date: startsOn })
        .eq("id", row.id).eq("user_id", row.ownerId)
        .eq("purchase_date", row.purchaseDate).eq("duration", row.duration).eq("unit", row.unit)
        .eq("inventory_operational_status", "available")
        .select("purchase_date,duration,unit").maybeSingle();
      if (error) throw error;
      if (!data) {
        setRenewalNotice("No se actualizó la cuenta. Puede haber cambiado o ya no estar disponible. Recarga el inventario y revisa antes de volver a intentar.");
        return;
      }
      refreshInventory();
      closeRenewal(false);
      setNotice(`Cuenta renovada en Inventario. Nuevo vencimiento: ${dateLabel(expiration(data.purchase_date, data.duration, data.unit))}.`);
      document.getElementById("inventory-list-title")?.focus();
    } catch {
      setRenewalNotice("No se pudo guardar la renovación. Recarga el inventario para comprobar el estado de la cuenta antes de reintentar.");
    } finally {
      renewalLock.current = false;
      setRenewalSaving(false);
    }
  }

  function openNew() {
    credentialsRequest.current += 1;
    setEditingId(null); setForm(blank()); setNotice(""); setFormOpen(true);
  }
  async function openAssignment(row) {
    setAssignmentAccount(row);
    setAssignmentClientId("");
    setAssignmentClients([]);
    setAssignmentType("profile");
    setAssignmentDate(today());
    setAssignmentNotes("");
    setAssignmentNotice("");
    setAssignmentAvailability(null);
    setAssignmentLoading(true);
    setAssignmentOpen(true);
  }
  async function assignAccount(event) {
    event.preventDefault();
    if (!assignmentAccount || !assignmentClientId || !assignmentType) return;
    setAssignmentSaving(true);
    setAssignmentNotice("");
    const { data, error } = await supabase.rpc("assign_inventory_account_to_client", {
      p_client_id: assignmentClientId,
      p_inventory_account_id: assignmentAccount.id,
      p_delivery_type: assignmentType,
      p_starts_on: assignmentDate || today(),
      p_notes: assignmentNotes.trim(),
    });
    setAssignmentSaving(false);
    if (error) {
      setAssignmentNotice(`No se pudo asignar: ${error.message}`);
      return;
    }
    const client = assignmentClients.find((item) => item.id === assignmentClientId);
    refreshInventory();
    setAssignmentOpen(false);
    setNotice(`${data?.profile_name || (assignmentType === "full_account" ? "Cuenta completa" : "Perfil")} asignado a ${client?.full_name || "cliente"}. Vigencia: 28 días.`);
  }
  async function reportIssue(event) {
    event.preventDefault();
    if (!issueAccountId || issueDescription.trim().length < 3) return;
    setIssueSaving(true);
    const { error } = await supabase.rpc("report_inventory_issue", {
      p_inventory_account_id: issueAccountId, p_description: issueDescription.trim(),
    });
    setIssueSaving(false);
    if (error) { setNotice(`No se pudo registrar el reporte: ${error.message}`); return; }
    refreshInventory();
    setIssueOpen(false); setIssueSearch(""); setIssueAccountId(""); setIssueDescription("");
    setNotice("Problema registrado. La cuenta dejó de estar disponible para nuevas asignaciones y la tienda.");
  }
  function chooseAddMode(mode) {
    setAddChoiceOpen(false);
    setNotice("");
    if (mode === "single") { openNew(); return; }
    setBatchText("");
    setBatchNotice("");
    setBatchDefaults(blankBatch());
    setBatchOpen(true);
  }
  async function openEdit(row) {
    const requestId = ++credentialsRequest.current;
    setEditingId(row.id); setForm({ ...formFrom(row), accessUsername: "", accessPassword: "" }); setNotice(""); setFormOpen(true);
    const { data, error } = await supabase.rpc("get_inventory_account_credentials", { p_inventory_account_id: row.id });
    if (credentialsRequest.current !== requestId) return;
    if (error) { setNotice(`No se pudieron cargar las credenciales: ${error.message}`); return; }
    setForm((current) => ({ ...current, accessUsername: data?.username || "", accessPassword: data?.password || "" }));
  }
  function closeForm() {
    credentialsRequest.current += 1;
    setFormOpen(false); setEditingId(null); setForm(blank());
  }
  function changeForm(event) {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value, ...(name === "service" && !editingId ? { accountLabel: generateAccountIdentifier(value) } : {}) }));
  }
  async function save(event) {
    event.preventDefault();
    const duration = Number(form.duration);
    const profileCapacity = Number(form.profileCapacity);
    if (!form.accountLabel.trim() || !form.provider.trim() || !form.purchaseDate || !Number.isInteger(duration) || duration < 1) {
      setNotice("Completa identificador, proveedor, fecha y duración."); return;
    }
    if (!Number.isInteger(profileCapacity) || profileCapacity < 1 || profileCapacity > 20) {
      setNotice("La capacidad debe ser de 1 a 20 perfiles."); return;
    }
    if (!form.accessUsername.trim() || !validEmail(form.accessUsername.trim()) || !form.accessPassword) {
      setNotice("Agrega el correo electrónico y la contraseña de acceso de la cuenta."); return;
    }
    const existingAccount = editingId ? accounts.find((item) => item.id === editingId) : null;
    const storeFields = isSuperadmin ? {
      storePublished: form.storePublished, storeTitle: form.storeTitle.trim() || form.service,
      storeDescription: form.storeDescription.trim(), storePublicProfilePrice: form.storePublicProfilePrice,
      storePublicAccountPrice: form.storePublicAccountPrice, storeResellerProfilePrice: form.storeResellerProfilePrice,
      storeResellerAccountPrice: form.storeResellerAccountPrice,
    } : {
      storePublished: existingAccount?.storePublished || false, storeTitle: existingAccount?.storeTitle || "",
      storeDescription: existingAccount?.storeDescription || "", storePublicProfilePrice: existingAccount?.storePublicProfilePrice ?? "",
      storePublicAccountPrice: existingAccount?.storePublicAccountPrice ?? "", storeResellerProfilePrice: existingAccount?.storeResellerProfilePrice ?? "",
      storeResellerAccountPrice: existingAccount?.storeResellerAccountPrice ?? "",
    };
    const row = {
      id: editingId || id(), service: form.service, accountLabel: form.accountLabel.trim(),
      provider: form.provider.trim(), purchaseDate: form.purchaseDate, duration, unit: form.unit,
      profileCapacity,
      customers: form.customers.split(/[,\n]/).map((name) => name.trim()).filter(Boolean),
      cost: form.cost === "" ? "" : Number(form.cost), notes: form.notes.trim(),
      ...storeFields,
    };
    setSaving(true);
    const result = editingId
      ? await supabase.from(TABLE).update(toDatabase({ ...row, ownerId: accounts.find((item) => item.id === editingId)?.ownerId || userId }, userId)).eq("id", editingId).select("*").single()
      : await supabase.from(TABLE).insert(toDatabase({ ...row, ownerId: userId }, userId)).select("*").single();
    if (result.error) { setSaving(false); setNotice(`No se pudo guardar en Supabase: ${result.error.message}`); return; }
    const saved = fromDatabase(result.data);
    const { error: credentialsError } = await supabase.rpc("save_inventory_account_credentials", {
      p_inventory_account_id: saved.id, p_username: form.accessUsername.trim(), p_password: form.accessPassword,
    });
    if (credentialsError) {
      let resultNote=" La cuenta conserva sus accesos anteriores.";
      if (!editingId) {
        const { error: cleanupError } = await supabase.from(TABLE).delete().eq("id", saved.id);
        resultNote=cleanupError?" No se pudo retirar la cuenta incompleta; revisa el inventario antes de reintentar.":" Se retiró la cuenta incompleta.";
      }
      refreshInventory();
      setSaving(false); setNotice(`No se pudieron guardar los accesos: ${credentialsError.message}${resultNote}`); return;
    }
    setSaving(false);
    refreshInventory();
    setNotice(editingId ? "Cuenta actualizada en Supabase." : "Cuenta agregada en Supabase.");
    closeForm();
  }
  async function pasteBatchFromClipboard() {
    try {
      if (!navigator.clipboard?.readText) throw new Error("El navegador no permite leer el portapapeles desde esta página.");
      const text = await navigator.clipboard.readText();
      if (!text.trim()) { setBatchNotice("El portapapeles está vacío."); return; }
      setBatchText(text);
      setBatchNotice("Lista pegada. Revisa las cuentas antes de agregarlas.");
    } catch (error) {
      setBatchNotice(`${error.message || "No se pudo leer el portapapeles."} También puedes pegar con Ctrl+V o el menú del navegador.`);
    }
  }
  async function saveBatch(event) {
    event.preventDefault();
    setBatchNotice("");
    const parsed = parseInventoryBatch(batchText, batchDefaults);
    if (parsed.error) { setBatchNotice(parsed.error); return; }
    setBatchSaving(true);
    const rowsToInsert = parsed.rows.map((row) => toDatabase({
      ...row, ownerId: userId, customers: [], notes: "",
      storePublished: false, storeTitle: "", storeDescription: "", storePublicProfilePrice: "",
      storePublicAccountPrice: "", storeResellerProfilePrice: "", storeResellerAccountPrice: "",
    }, userId));
    const { data, error } = await supabase.from(TABLE).insert(rowsToInsert).select("*");
    if (error) { setBatchSaving(false); setBatchNotice(`No se pudo guardar el lote en Supabase: ${error.message}`); return; }
    const savedRows = (data || []).map(fromDatabase);
    const credentialsById = new Map(parsed.rows.map((row) => [row.id, row]));
    const credentialResults = await Promise.all((data || []).map((row) => {
      const credentials = credentialsById.get(row.id);
      return supabase.rpc("save_inventory_account_credentials", {
        p_inventory_account_id: row.id, p_username: credentials.accessUsername, p_password: credentials.accessPassword,
      });
    }));
    const failedCredentials = credentialResults.find((result) => result.error)?.error;
    if (failedCredentials) {
      const insertedIds = (data || []).map((row) => row.id);
      const { error: cleanupError } = await supabase.from(TABLE).delete().in("id", insertedIds);
      setBatchSaving(false);
      refreshInventory();
      setBatchNotice(cleanupError
        ? `No se guardaron todos los accesos (${failedCredentials.message}) y no se pudo retirar todo el lote. Revisa Inventario y elimina las cuentas incompletas.`
        : `No se guardaron los accesos del lote (${failedCredentials.message}); se retiraron las cuentas incompletas. Corrige los datos y vuelve a intentar.`);
      return;
    }
    setBatchSaving(false);
    refreshInventory();
    setBatchOpen(false);
    setBatchNotice("");
    setNotice(`Se agregaron ${savedRows.length} cuentas individuales al inventario.`);
  }
  async function remove(row) {
    if (!window.confirm(`¿Eliminar “${row.accountLabel}” del inventario?`)) return;
    const { error } = await supabase.from(TABLE).delete().eq("id", row.id);
    if (error) { setNotice(`No se pudo eliminar en Supabase: ${error.message}`); return; }
    refreshInventory();
    setNotice("Cuenta eliminada de Supabase.");
  }
  async function exportBackup() {
    if (exporting) return;
    if (toolsMenu.current) toolsMenu.current.open=false;
    setExporting(true);
    setNotice("Preparando respaldo completo…");
    try {
      const accounts=[];
      for (let start=0;;start+=EXPORT_PAGE_SIZE) {
        const {data,error}=await supabase.from(TABLE).select(INVENTORY_COLUMNS).eq("user_id",userId)
          .order("id").range(start,start+EXPORT_PAGE_SIZE-1);
        if (error) throw error;
        accounts.push(...(data||[]).map(fromDatabase));
        if ((data||[]).length<EXPORT_PAGE_SIZE) break;
      }
      const blob=new Blob([JSON.stringify({app:"sistema-negocio",exportedAt:new Date().toISOString(),accounts},null,2)],{type:"application/json"});
      const url=URL.createObjectURL(blob);
      const link=document.createElement("a");
      link.href=url;link.download=`respaldo-inventario-${today()}.json`;link.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      setNotice(`Respaldo descargado: ${accounts.length} cuentas sin credenciales.`);
    } catch (error) {setNotice(`No se pudo descargar el respaldo: ${error.message||"intenta de nuevo"}.`);}
    finally {setExporting(false);}
  }
  async function importInventory(imported, onlyNew=false) {
    if (!canEdit||saving) return;
    if (!Array.isArray(imported)||!imported.length||imported.some(row=>!row||!row.accountLabel||!row.provider||!row.purchaseDate)) {
      setNotice("No se encontró un respaldo válido con cuentas para restaurar.");return;
    }
    if (!window.confirm(onlyNew?
      `El respaldo local contiene ${imported.length} cuentas. Solo se agregarán las que no existan. ¿Continuar?`:
      `El respaldo agregará o actualizará sus ${imported.length} cuentas en Supabase. ¿Continuar?`)) return;
    setSaving(true);
    try {
      const normalized=imported.map(row=>({...row,id:row.id||id(),ownerId:userId,customers:Array.isArray(row.customers)?row.customers:[]}));
      const {error}=await supabase.from(TABLE).upsert(normalized.map(row=>toDatabase(row,userId)),
        {onConflict:"id",ignoreDuplicates:onlyNew});
      if(error) throw error;
      refreshInventory();
      setNotice(onlyNew?"Respaldo local revisado. Las cuentas existentes no se modificaron.":"Respaldo combinado con el inventario de Supabase.");
    } catch (error) {setNotice(`No se pudo restaurar en Supabase: ${error.message||"intenta de nuevo"}.`);}
    finally {setSaving(false);}
  }
  async function restoreBackup(event) {
    const input=event.currentTarget;
    const file=input.files?.[0];
    if (!file) return;
    input.value="";
    if (toolsMenu.current) toolsMenu.current.open=false;
    try {
      const payload=JSON.parse(await file.text());
      await importInventory(Array.isArray(payload)?payload:payload?.accounts);
    } catch {setNotice("El archivo no es un respaldo válido del inventario.");}
  }
  function restoreLocal() {
    if (toolsMenu.current) toolsMenu.current.open=false;
    void importInventory(load(userId),true);
  }

  return <main className="inventory-page">
    <header className="inventory-heading">
      <div><p className="inventory-eyebrow">CONTROL DE SUSCRIPCIONES</p><h1 id="inventory-platforms-title" tabIndex={-1}>Inventario por plataforma</h1><p className="inventory-subtitle">Entra a una plataforma para administrar solo sus cuentas.</p></div>
      <div className="inventory-actions">
        <details ref={toolsMenu} className="ips-tools">
          <summary className="inv-button secondary"><ChevronDown size={17} aria-hidden="true"/> Más acciones</summary>
          <div className="ips-tools-nav">
            {canEdit&&<button type="button" className="inv-button secondary" onClick={openIssue}><AlertTriangle size={17} aria-hidden="true"/> Reportar problema</button>}
            <button type="button" className="inv-button secondary" onClick={exportBackup} disabled={exporting}><Download size={17} aria-hidden="true"/> {exporting?"Preparando respaldo…":"Descargar respaldo"}</button>
            {canEdit&&<><label className="inv-button secondary upload-button"><FileUp size={17} aria-hidden="true"/> Restaurar archivo<input type="file" aria-label="Restaurar archivo" accept="application/json,.json" onChange={restoreBackup} disabled={saving}/></label>
            <button type="button" className="inv-button secondary" disabled={saving} onClick={restoreLocal}>Recuperar respaldo local</button></>}
          </div>
        </details>
        {canEdit&&<button className="inv-button primary ips-page-button" type="button" onClick={()=>setAddChoiceOpen(true)}><Plus size={18} aria-hidden="true"/> Agregar cuentas</button>}
      </div>
    </header>
    {notice&&<div className="inventory-notice" role="status">{notice}</div>}

    <section className="ips-investment" aria-labelledby="inventory-investment-label">
      <h2 id="inventory-investment-label">Inversión en inventario disponible</h2>
      {valuation.key !== summaryKey ? <p role="status">Calculando…</p>
        : valuation.error ? <p role="status">No se pudo calcular el total. <button type="button" onClick={refreshInventory}>Reintentar</button></p>
        : <div aria-live="polite">
          <strong>{valuation.data.invested_mxn == null ? "Sin costos registrados"
            : inventoryCurrency.format(Number(valuation.data.invested_mxn))}</strong>
          <p>Costo de compra de las cuentas completas y la parte de los perfiles que siguen libres. Incluye stock sin publicar.</p>
          {Number(valuation.data.missing_cost_accounts) > 0 && <p className="ips-investment-warning">
            {valuation.data.missing_cost_accounts} {Number(valuation.data.missing_cost_accounts) === 1 ? "cuenta disponible sin costo registrado" : "cuentas disponibles sin costo registrado"}. No se incluyen en la suma.
          </p>}
        </div>}
    </section>

    {!browsing&&<>
      <div className="ips-overview-bar" id="inventory-platforms-title" tabIndex={-1} data-action-target role="group" aria-label="Buscar por plataforma">
        <form className="inventory-search" role="search" onSubmit={submitSearch}>
          <Search size={18} aria-hidden="true"/><input aria-label="Buscar plataforma o cuenta" placeholder="Buscar plataforma o cuenta" maxLength={500} value={query} onChange={event=>setQuery(event.target.value)}/>
          <button type="submit" className="ips-search-submit">Buscar</button>
        </form>
        <button type="button" className="inv-button secondary" onClick={()=>openInventory()}><List size={17} aria-hidden="true"/> Ver inventario completo</button>
      </div>
      <InventoryPlatforms summaries={summary.rows} totals={totals} loading={loadingSummary} error={summaryCurrent?summary.error:""} onRetry={refreshInventory}
        onPlatform={openInventory} onExpired={()=>openInventory("all","expired")} onSoon={()=>openInventory("all","soon")}/>
    </>}

    {browsing&&<section className="inventory-panel" aria-labelledby="inventory-list-title" aria-busy={loadingPage}>
      <div className="inventory-list-heading">
        <div>
          <button type="button" className="ips-list-shortcut" onClick={openPlatforms}><ArrowLeft size={15} aria-hidden="true"/> Volver a plataformas</button>
          <h2 id="inventory-list-title" tabIndex={-1} data-action-target>{renewalListTitle ? (serviceFilter==="all"?renewalListTitle:`${serviceFilter} · ${renewalListTitle}`) : serviceFilter==="all"?"Todas las cuentas":serviceFilter}</h2>
          <p>{isSoonView?"Cuentas que vencen hoy o en los próximos 7 días. Registra aquí las que ya renovaste con tu proveedor.":isExpiredView?"Revisa y registra las renovaciones hechas con tu proveedor.":"Los resultados se consultan de 20 en 20."}</p>
        </div>
      </div>
      <div className="inventory-toolbar">
        <form className="ips-search-form" role="search" onSubmit={submitSearch}>
          <label className="inventory-search"><Search size={18} aria-hidden="true"/><input aria-label="Buscar inventario" placeholder={canEdit?"Cuenta, proveedor, cliente, correo o contraseña":"Cuenta, proveedor o cliente"} maxLength={500} value={query} onChange={event=>setQuery(event.target.value)}/></label>
          <button type="submit" className="inv-button secondary">Buscar</button>
        </form>
        <div className="inventory-filters">
          <label><span>Plataforma</span><select value={serviceFilter} onChange={event=>{setServiceFilter(event.target.value);setPage(1);}}><option value="all">Todas</option>{services.map(item=><option key={item}>{item}</option>)}</select></label>
          <label><span>Estado</span><select value={statusFilter} onChange={event=>{setStatusFilter(event.target.value);setPage(1);}}><option value="all">Todos</option><option value="active">Vigentes</option><option value="soon">Por vencer</option><option value="expired">Vencidas</option><option value="suspended">Suspendidas</option><option value="unassigned">Sin asignar</option></select></label>
        </div>
      </div>
      <div id="inventory-results" tabIndex={-1} data-action-target role="group" aria-label="Resultados de inventario">
      {loadingPage&&<div className="ips-state" role="status">Cargando cuentas…</div>}
      {pageError&&<div className="ips-state" role="alert"><strong>No se pudo consultar el inventario</strong><p>{pageError}</p><button type="button" className="inv-button secondary" onClick={refreshInventory}>Reintentar</button></div>}
      {!loadingPage&&!pageError&&accounts.length>0&&      <div className="inventory-table-wrap">
        <table className="inventory-table">
          <thead><tr><th>Cuenta / servicio</th><th>Proveedor</th><th>Vencimiento</th><th>Duración</th><th>Clientes</th><th>Costo</th><th></th></tr></thead>
          <tbody>{accounts.map((row) => {
            const status = inventoryStatus(row, row.expirationDate);
            return <tr key={row.id}>
              <td><div className="inventory-account"><span className="service-mark">{row.service.slice(0, 1)}</span><span><strong>{row.accountUsername || row.accountLabel}</strong><small>{row.service}{row.operationalStatus === "reported" ? " · Con reporte" : row.operationalStatus === "replaced" ? " · Reemplazada" : ""}</small></span></div></td>
              <td>{row.provider}</td>
              <td><span className={`expiry-pill ${status.key}`}>{status.label}</span><small className="table-date">{dateLabel(row.expirationDate)}</small></td>
              <td>{row.duration} {UNITS[row.unit] || "meses"}</td>
              <td>{row.assignedClients?.length ? <div className="customer-list">{row.assignedClients.map((name, index) => <span key={`${name}-${index}`}>{name}</span>)}</div> : <span className="unassigned-label">Sin asignar</span>}</td>
              <td>{row.cost === "" || row.cost == null ? "—" : new Intl.NumberFormat("es-MX", { style: "currency", currency: "MXN" }).format(Number(row.cost))}</td>
              <td><div className="row-actions">{canEdit && <>{row.operationalStatus === "available" && status.key !== "expired" && <button className={`assign-account-button${row.occupied?" occupied":""}`} type="button" onClick={()=>openAssignment(row)} disabled={row.occupied} title={row.occupied?"Esta cuenta ya está ocupada":"Asignar a un cliente"}>{row.occupied?"Ocupada":"Asignar"}</button>}{showRenewal(row, status.key) && <button className="renew-account-button" type="button" onClick={(event) => openRenewal(row, event.currentTarget)}>{isNetflixRenewal(row.service) ? "Renovación Netflix" : "Renovar"}</button>}{(status.key === "expired" || status.key === "soon") && row.operationalStatus === "reported" && <span className="unassigned-label">Resuelve el reporte primero</span>}<button type="button" onClick={() => openEdit(row)}>Editar</button><button className="delete-row" type="button" aria-label={`Eliminar ${row.accountLabel}`} onClick={() => remove(row)}><Trash2 size={16} /></button></>}</div></td>
            </tr>;
          })}</tbody>
        </table>
      </div>}
      {!loadingPage&&!pageError&&!accounts.length&&<div className="inventory-empty"><span className="empty-icon"><Boxes size={25} aria-hidden="true"/></span><h2>{renewalListTitle&&!submittedQuery?`No hay ${renewalListTitle.toLocaleLowerCase("es-MX")}`:"No hay coincidencias"}</h2><p>Prueba con otra búsqueda, plataforma o estado.</p></div>}
      {!loadingPage&&!pageError&&totalMatches>0&&<footer className="inventory-footer"><span>{(page-1)*PAGE_SIZE+1}–{Math.min(page*PAGE_SIZE,totalMatches)} de {totalMatches} cuentas</span>
        <nav className="ips-pagination" aria-label="Paginación de inventario">
          <button type="button" className="inv-button secondary" disabled={page<=1} onClick={()=>{setPage(current=>Math.max(1,current-1));reveal("inventory-results");}}>Anterior</button>
          <span>Página {page} de {lastPage}</span>
          <button type="button" className="inv-button secondary" disabled={page>=lastPage} onClick={()=>{setPage(current=>Math.min(lastPage,current+1));reveal("inventory-results");}}>Siguiente</button>
        </nav></footer>}
      </div>
    </section>}
    <p className="ips-note">Los respaldos descargables no incluyen credenciales de las cuentas.</p>

    {renewal && <div className="inventory-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !renewalSaving) closeRenewal(); }}>
      <section className="inventory-modal" role="dialog" aria-modal="true" aria-labelledby="inventory-renewal-title" onKeyDown={(event) => { if (event.key === "Escape" && !renewalSaving) closeRenewal(); }}>
        <header className="modal-heading"><div><p className="inventory-eyebrow">VIGENCIA DE INVENTARIO</p><h2 id="inventory-renewal-title">{renewalIsNetflix ? "Renovación Netflix" : "Renovar cuenta"}</h2></div><button type="button" className="modal-close" aria-label="Cerrar" disabled={renewalSaving} onClick={() => closeRenewal()}><X size={20} /></button></header>
        <form className="inventory-form" onSubmit={saveRenewal}>
          <p className="assignment-account-summary span-two"><strong>{renewal.row.service} · {renewal.row.accountUsername || renewal.row.accountLabel}</strong><span>{renewal.row.provider} · {renewal.row.expirationDate<today()?"Venció el":"Vence el"} {dateLabel(renewal.row.expirationDate)}</span></p>
          {renewal.loading ? <p className="span-two" role="status">Consultando renovación…</p> : <>
          {renewal.pending && <p className="form-notice span-two" role="status">{netflixReleaseNotice[renewal.pending.reason] || "Liberación automática pendiente."} Puedes conservarla o confirmar la liberación completa ahora.</p>}
          {renewal.needsReview && <p className="form-notice span-two">La confirmación anterior ya no coincide con el ciclo vigente. Revisa la cuenta antes de confirmar otra vez.</p>}
          <label>Fecha de inicio del nuevo ciclo<input type="date" value={renewal.startsOn} max={today()} disabled={renewalSaving} onChange={(event) => { setRenewal({ ...renewal, startsOn: event.target.value, acknowledgeActive: false }); setRenewalNotice(""); }} required autoFocus /></label>
          <label>Nuevo vencimiento<input value={renewalEnd ? dateLabel(renewalEnd) : ""} readOnly /></label>
          {!validRenewalWindow({ startsOn: renewal.startsOn, endsOn: renewalEnd, previousEnd: renewal.row.expirationDate, today: today() }) && <p className="form-notice span-two">El ciclo debe haber empezado, seguir vigente y vencer después de la fecha anterior.</p>}
          <small className="span-two">{renewalIsNetflix
            ? "Confirma solo si ya pagaste y la cuenta está activa con el proveedor. Inventario no cobra ni cambia la contraseña de Netflix."
            : "Confirma la fecha de inicio del ciclo con tu proveedor. Se usa la duración guardada de la cuenta. Solo actualiza Inventario: no cobra ni cambia las asignaciones de clientes."}</small>
          {renewalIsNetflix && <label className="span-two netflix-release-ack"><input type="checkbox" checked={renewal.acknowledgeActive === true} disabled={renewalSaving} onChange={(event) => setRenewal({ ...renewal, acknowledgeActive: event.target.checked })} /><span>Desvincular a todos los clientes, incluso a los que tienen vigencia. La cuenta completa queda libre y sus ventas se conservan en el historial.</span></label>}
          <footer className="form-actions">{renewal.pending && <button type="button" className="inv-button secondary" disabled={renewalSaving} onClick={cancelNetflixRelease}>Cancelar liberación pendiente</button>}<button className="inv-button secondary" type="button" disabled={renewalSaving} onClick={() => closeRenewal()}>{renewal.pending ? "Cerrar" : "Cancelar"}</button><button className="inv-button primary" type="submit" disabled={renewalSaving || !canSaveRenewal}><Check size={17} /> {renewalSaving ? "Guardando…" : renewalIsNetflix ? "Ya pagué y quiero liberar la cuenta" : "Confirmar renovación"}</button></footer>
          </>}
          {renewalNotice && <p className="form-notice span-two" role="alert">{renewalNotice}</p>}
        </form>
      </section>
    </div>}

    {assignmentOpen && assignmentAccount && <div className="inventory-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !assignmentSaving) setAssignmentOpen(false); }}>
      <section className="inventory-modal" role="dialog" aria-modal="true" aria-labelledby="inventory-assignment-title">
        <header className="modal-heading"><div><p className="inventory-eyebrow">ASIGNACIÓN DESDE INVENTARIO</p><h2 id="inventory-assignment-title">Entregar a un cliente</h2></div><button type="button" className="modal-close" aria-label="Cerrar" onClick={() => !assignmentSaving && setAssignmentOpen(false)}><X size={20} /></button></header>
        <form className="inventory-form" onSubmit={assignAccount}>
          <p className="assignment-account-summary span-two"><strong>{assignmentAccount.service}</strong><span>{assignmentAccount.accountLabel} · vence {dateLabel(expiration(assignmentAccount.purchaseDate, assignmentAccount.duration, assignmentAccount.unit))}</span></p>
          <label className="span-two">Cliente registrado<select value={assignmentClientId} onChange={(event) => setAssignmentClientId(event.target.value)} required><option value="">Selecciona un cliente</option>{assignmentClients.map((client) => <option key={client.id} value={client.id}>{client.full_name}{client.phone ? ` · ${client.phone}` : ""}</option>)}</select></label>
          <label className="span-two">Tipo de entrega<select value={assignmentType} onChange={(event) => setAssignmentType(event.target.value)} disabled={assignmentLoading}>
            <option value="profile" disabled={Boolean(assignmentAvailability && assignmentAvailability.available_profiles < 1)}>Un perfil{assignmentAvailability ? ` · ${assignmentAvailability.available_profiles} disponible(s)` : ""}</option>
            <option value="full_account" disabled={Boolean(assignmentAvailability && !assignmentAvailability.full_account_available)}>Cuenta completa</option>
          </select></label>
          <label>Fecha de inicio<input type="date" value={assignmentDate} onChange={(event) => { setAssignmentDate(event.target.value); setAssignmentLoading(true); setAssignmentAvailability(null); }} required /></label>
          <label>Vigencia<input value="28 días" readOnly /></label>
          <label className="span-two">Notas (opcional)<textarea value={assignmentNotes} onChange={(event) => setAssignmentNotes(event.target.value)} maxLength={500} rows="2" placeholder="Instrucciones o detalles de la asignación" /></label>
          {assignmentLoading && <p className="form-notice span-two">Consultando perfiles disponibles…</p>}
          {!assignmentLoading && !assignmentClients.length && <p className="form-notice span-two">No se encontraron clientes para esta cuenta de usuario.</p>}
          {assignmentNotice && <p className="form-notice span-two" role="status">{assignmentNotice}</p>}
          <small className="span-two">La disponibilidad se vuelve a comprobar al guardar. La asignación aparecerá en el historial del cliente.</small>
          <footer className="form-actions"><button className="inv-button secondary" type="button" onClick={() => setAssignmentOpen(false)} disabled={assignmentSaving}>Cancelar</button><button className="inv-button primary" type="submit" disabled={assignmentSaving || assignmentLoading || !assignmentAvailability || !assignmentClientId || (assignmentType === "profile" && assignmentAvailability.available_profiles < 1) || (assignmentType === "full_account" && !assignmentAvailability.full_account_available)}><UserPlus size={17} /> {assignmentSaving ? "Asignando…" : "Asignar 28 días"}</button></footer>
        </form>
      </section>
    </div>}

    {issueOpen && <div className="inventory-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !issueSaving) setIssueOpen(false); }}>
      <section className="inventory-modal" role="dialog" aria-modal="true" aria-labelledby="inventory-issue-title">
        <header className="modal-heading"><div><p className="inventory-eyebrow">INCIDENCIA DE CUENTA</p><h2 id="inventory-issue-title">Reportar un problema</h2></div><button type="button" className="modal-close" aria-label="Cerrar" onClick={() => !issueSaving && setIssueOpen(false)}><X size={20} /></button></header>
        <form className="inventory-form" onSubmit={reportIssue}>
          <label className="span-two">Buscar cuenta<input value={issueSearch} onChange={(event) => { setIssueSearch(event.target.value); setIssueAccountId(""); }} placeholder="Servicio, identificador o proveedor" autoFocus /></label>
          <label className="span-two">Selecciona la cuenta<select value={issueAccountId} onChange={(event) => setIssueAccountId(event.target.value)} disabled={!issueQueryReady||!issueResults.rows.length} required>
            <option value="">{issueQueryReady?"Elige una cuenta disponible":"Buscando cuentas…"}</option>{issueQueryReady&&issueResults.rows.map(row=><option key={row.id} value={row.id}>{row.service} · {row.account_username||row.account_label} · {row.provider}</option>)}
          </select></label>
          {issueQueryReady&&issueResults.error&&<p className="form-notice span-two" role="alert">{issueResults.error}</p>}
          {issueQueryReady&&issueResults.total>PAGE_SIZE&&<small className="span-two">Mostrando las primeras 20 cuentas. Afina la búsqueda para localizar otra.</small>}
          <label className="span-two">¿Qué problema presenta?<textarea value={issueDescription} onChange={(event) => setIssueDescription(event.target.value)} minLength={3} maxLength={1000} rows="4" placeholder="Ej.: contraseña rechazada, cuenta suspendida, perfil sin acceso…" required /></label>
          <small className="span-two">Al guardar, se retirará de nuevas ventas y de la tienda hasta que se reactive o reemplace.</small>
          <footer className="form-actions"><button className="inv-button secondary" type="button" onClick={() => setIssueOpen(false)} disabled={issueSaving}>Cancelar</button><button className="inv-button primary" type="submit" disabled={issueSaving || !issueAccountId || issueDescription.trim().length < 3}><AlertTriangle size={17} /> {issueSaving ? "Registrando…" : "Registrar problema"}</button></footer>
        </form>
      </section>
    </div>}

    {addChoiceOpen && <div className="inventory-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setAddChoiceOpen(false); }}>
      <section className="inventory-modal inventory-add-choice" role="dialog" aria-modal="true" aria-labelledby="inventory-add-choice-title">
        <header className="modal-heading"><div><p className="inventory-eyebrow">AGREGAR AL INVENTARIO</p><h2 id="inventory-add-choice-title">¿Cómo quieres agregar?</h2></div><button type="button" className="modal-close" aria-label="Cerrar" onClick={() => setAddChoiceOpen(false)}><X size={20} /></button></header>
        <div className="inventory-mode-options">
          <button type="button" className="inventory-mode-option" onClick={() => chooseAddMode("single")}><span className="inventory-mode-icon"><Plus size={20} /></span><strong>Una cuenta</strong><small>Completa el formulario para agregar una cuenta individual.</small></button>
          <button type="button" className="inventory-mode-option" onClick={() => chooseAddMode("batch")}><span className="inventory-mode-icon"><Boxes size={20} /></span><strong>Un lote</strong><small>Pega una lista de hasta 10 cuentas y se guardarán por separado.</small></button>
        </div>
      </section>
    </div>}

    {batchOpen && <div className="inventory-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !batchSaving) setBatchOpen(false); }}>
      <section className="inventory-modal inventory-batch-modal" role="dialog" aria-modal="true" aria-labelledby="inventory-batch-title">
        <header className="modal-heading"><div><p className="inventory-eyebrow">CARGA POR LOTE · HASTA 10</p><h2 id="inventory-batch-title">Pega las cuentas</h2></div><button type="button" className="modal-close" aria-label="Cerrar" onClick={() => !batchSaving && setBatchOpen(false)}><X size={20} /></button></header>
        <form className="inventory-form" onSubmit={saveBatch}>
          <label>Servicio general<select value={batchDefaults.service} onChange={(event) => setBatchDefaults((current) => ({ ...current, service: event.target.value }))}>{SERVICES.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label>Proveedor general<input value={batchDefaults.provider} onChange={(event) => setBatchDefaults((current) => ({ ...current, provider: event.target.value }))} placeholder="Nombre del proveedor" maxLength={100} required /></label>
          <label>Fecha de compra general<input type="date" value={batchDefaults.purchaseDate} onChange={(event) => setBatchDefaults((current) => ({ ...current, purchaseDate: event.target.value }))} required /></label>
          <label>Perfiles por cuenta<input type="number" min="1" max="20" value={batchDefaults.profileCapacity} onChange={(event) => setBatchDefaults((current) => ({ ...current, profileCapacity: event.target.value }))} required /></label>
          <label>Costo de compra por cuenta (opcional)<span className="currency-field"><b>$</b><input name="batchCost" type="number" min="0" max={MAX_ACCOUNT_COST} step="0.01" inputMode="decimal" placeholder="0.00" value={batchDefaults.cost} onChange={(event) => setBatchDefaults((current) => ({ ...current, cost: event.target.value }))} /></span><small>En MXN. Se aplica a cada cuenta, no al lote completo.</small></label>
          <label>Vigencia del servicio general<input name="batchDuration" value={batchCycleDays(batchDefaults.service) + " días"} readOnly /><small>Si indicas otra plataforma en una línea, se usa su vigencia: Spotify 80 días; las demás 28.</small></label>
          <div className="inventory-batch-input span-two">
            <div className="inventory-batch-input-heading"><label htmlFor="inventory-batch-list">Lista de cuentas</label><button className="inv-button secondary" type="button" onClick={pasteBatchFromClipboard}><ClipboardPaste size={16} /> Pegar portapapeles</button></div>
            <textarea id="inventory-batch-list" value={batchText} onChange={(event) => { setBatchText(event.target.value); setBatchNotice(""); }} rows="8" placeholder={"Una cuenta por línea:\ncorreo1@email.com | contraseña1\ncorreo2@email.com | contraseña2\n\nO especifica servicio: Max | correo@email.com | contraseña"} required />
            <small>{batchText.split(/\r?\n/).filter((line) => line.trim()).length} / 10 cuentas. Las líneas vacías se ignoran. Puedes repetir contraseñas: el sistema distingue las cuentas por plataforma y correo.</small>
          </div>
          {batchNotice && <p className="form-notice span-two" role="status">{batchNotice}</p>}
          <footer className="form-actions"><button className="inv-button secondary" type="button" onClick={() => setBatchOpen(false)} disabled={batchSaving}>Cancelar</button><button className="inv-button primary" type="submit" disabled={batchSaving || !batchText.trim()}><Check size={17} /> {batchSaving ? "Guardando lote…" : "Agregar cuentas al inventario"}</button></footer>
        </form>
      </section>
    </div>}

    {formOpen && <div className="inventory-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeForm(); }}>
      <section className="inventory-modal" role="dialog" aria-modal="true" aria-labelledby="inventory-form-title">
        <header className="modal-heading"><div><p className="inventory-eyebrow">{editingId ? "ACTUALIZAR REGISTRO" : "NUEVO REGISTRO"}</p><h2 id="inventory-form-title">{editingId ? "Editar cuenta" : "Agregar cuenta"}</h2></div><button type="button" className="modal-close" aria-label="Cerrar" onClick={closeForm}><X size={20} /></button></header>
        <form className="inventory-form" onSubmit={save}>
          <label>Servicio<select name="service" value={form.service} onChange={changeForm}>{editingId && form.service && !SERVICES.includes(form.service) && <option value={form.service}>{form.service}</option>}{SERVICES.map((item) => <option key={item}>{item}</option>)}</select></label>
          <label className="span-two">Identificador generado automáticamente<input name="accountLabel" value={form.accountLabel} readOnly aria-readonly="true" /></label>
          <div className="inventory-access-fields span-two"><strong>Accesos de la cuenta</strong><p>El correo y la contraseña se guardan aparte del inventario y no aparecen en el catálogo público.</p><label>Correo electrónico<input name="accessUsername" type="email" value={form.accessUsername} onChange={changeForm} autoComplete="off" maxLength={254} placeholder="correo@ejemplo.com" required /></label><label>Contraseña<input name="accessPassword" type="password" value={form.accessPassword} onChange={changeForm} autoComplete="new-password" maxLength={500} placeholder={editingId ? "Contraseña guardada o escribe una nueva" : "Contraseña de la cuenta"} required /></label></div>
          <label>Proveedor<input name="provider" list="inventory-provider-options" value={form.provider} onChange={changeForm} placeholder="Nombre del proveedor" maxLength={100} required /><datalist id="inventory-provider-options">{supplierSuggestions.map((supplier)=><option key={supplier.name} value={supplier.name}/>)}</datalist></label>
          <label>Fecha de compra<input name="purchaseDate" type="date" value={form.purchaseDate} onChange={changeForm} required /></label>
          <label>Perfiles disponibles<input name="profileCapacity" type="number" min="1" max="20" value={form.profileCapacity} onChange={changeForm} required /><small>Cuántos perfiles puede compartir esta cuenta.</small></label>
          <label>Duración del ciclo<input value={form.duration + " " + (UNITS[form.unit] || "días")} readOnly /></label>
          <label>Vencimiento calculado<input value={dateLabel(expiration(form.purchaseDate, form.duration, form.unit))} readOnly /></label>
          <label className="span-two">Cliente o clientes<textarea name="customers" value={form.customers} onChange={changeForm} placeholder="Nombres separados por coma; déjalo vacío si aún está libre." rows="2" maxLength={500} /></label>
          <label>Costo de compra (opcional)<span className="currency-field"><b>$</b><input name="cost" type="number" min="0" step="0.01" value={form.cost} onChange={changeForm} placeholder="0.00" /></span></label>
          <label>Notas (opcional)<input name="notes" value={form.notes} onChange={changeForm} placeholder="Perfil, renovación u observaciones" maxLength={300} /></label>
            {isSuperadmin && <div className="inventory-store-fields span-two">
            <label>Nombre visible<input name="storeTitle" value={form.storeTitle} onChange={changeForm} placeholder={form.service} maxLength={100} /></label>
            <label>Descripción para el cliente<textarea name="storeDescription" value={form.storeDescription} onChange={changeForm} rows="2" maxLength={300} placeholder="Detalles visibles en la tienda" /></label>
            <small>Las cuentas vigentes y disponibles aparecerán automáticamente en la tienda. Configura los precios desde la tienda. Los datos de acceso nunca se muestran.</small>
          </div>}
          {notice && <p className="form-notice">{notice}</p>}
          <footer className="form-actions"><button className="inv-button secondary" type="button" onClick={closeForm} disabled={saving}>Cancelar</button><button className="inv-button primary" type="submit" disabled={saving}><Check size={17} /> {saving ? "Guardando…" : "Guardar cuenta"}</button></footer>
        </form>
      </section>
    </div>}
  </main>;
}
