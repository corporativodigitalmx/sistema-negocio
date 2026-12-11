import { useRef, useState } from "react";
import { supabase } from "../lib/supabaseClient";

/** Deliberately separate from the regular cart and the customer storefront. */
export default function NetflixManualShare({ client, disabled, onSaved, suggestedPrice = "" }) {
  const [candidate, setCandidate] = useState(null), [consent, setConsent] = useState(false);
  const [amount, setAmount] = useState(suggestedPrice), [status, setStatus] = useState("paid");
  const [busy, setBusy] = useState(false), [message, setMessage] = useState("");
  const requestId = useRef(null), inFlight = useRef(false);
  function resetRequest() { requestId.current = null; setMessage(""); }
  async function suggest() {
    if (!client?.id || disabled || inFlight.current) return;
    inFlight.current = true; setBusy(true); resetRequest(); setCandidate(null); setConsent(false);
    try {
      const { data, error } = await supabase.rpc("suggest_netflix_manual_shared_profile", { p_client_id: client.id });
      if (error) throw error;
      if (data) setCandidate(data);
      else setMessage("No hay una cuenta de Netflix elegible con cinco perfiles ocupados y una plaza extra libre.");
    } catch (error) {
      setMessage(error.message || "No se pudo consultar el inventario.");
    } finally { inFlight.current = false; setBusy(false); }
  }
  async function save(event) {
    event.preventDefault();
    if (!client?.id || !candidate || !consent || disabled || inFlight.current) return;
    inFlight.current = true; setBusy(true); setMessage("");
    requestId.current ??= crypto.randomUUID();
    try {
      const { data, error } = await supabase.rpc("create_netflix_manual_shared_sale", {
        p_request_id:requestId.current, p_client_id:client.id, p_source_assignment_id:candidate.source_assignment_id,
        p_delivery_date:candidate.delivery_date, p_amount:Number(amount), p_payment_status:status, p_confirmed:consent,
      });
      if (error) throw error;
      if (!data?.sale_id) throw new Error("No se pudo confirmar la venta. Reintenta sin cambiar los datos.");
      requestId.current = null;
      setCandidate(null); setConsent(false); setAmount(suggestedPrice); setStatus("paid");
      setMessage("Sexta entrega registrada. No se envió ningún aviso.");
      void onSaved(data);
    } catch (error) {
      setMessage(error.message || "No se pudo confirmar la venta. Reintenta sin cambiar los datos.");
    } finally { inFlight.current = false; setBusy(false); }
  }
  return <details className="op-form netflix-manual-share">
    <summary><strong>Sexta venta de Netflix</strong> <span className="op-status pending">Solo manual</span></summary>
    <p>Reutiliza un perfil de una cuenta con sus cinco plazas ocupadas. No se publica en la tienda ni se envía un aviso automático.</p>
    {!client ? <p>Selecciona un cliente registrado en el carrito para buscar un perfil.</p> : <>
      <p><strong>Cliente de la sexta entrega:</strong> {client.full_name}</p>
      <button className="op-button secondary" type="button" disabled={disabled||busy} onClick={suggest}>{candidate?"Consultar de nuevo":"Sugerir perfil"}</button>
    </>}
    {candidate && <form onSubmit={save}>
      <p><strong>{candidate.profile_name} · {candidate.account_label}</strong><br/>Cliente actual: {candidate.current_client}</p>
      <div className="op-form-grid">
        <label>Importe en MXN<input name="sharedPrice" type="number" inputMode="decimal" min="0" max="9999999999.99" step="0.01" value={amount} required disabled={busy||disabled} onChange={(e)=>{resetRequest();setAmount(e.target.value);}}/></label>
        <label>Estado del cobro<select value={status} disabled={busy||disabled} onChange={(e)=>{resetRequest();setStatus(e.target.value);}}><option value="pending">Por cobrar</option><option value="paid">Pagado</option></select></label>
        <label className="wide netflix-share-consent"><input type="checkbox" checked={consent} disabled={busy||disabled} onChange={(e)=>setConsent(e.target.checked)} required/> Confirmo que ambos clientes aceptaron usar el mismo perfil y saben que compartirán el historial.</label>
      </div>
      <button className="op-button" disabled={!consent||amount===""||busy||disabled} type="submit">{busy?"Registrando…":"Registrar sexta venta"}</button>
    </form>}
    {message && <p className="op-notice" role="status">{message}</p>}
  </details>;
}
