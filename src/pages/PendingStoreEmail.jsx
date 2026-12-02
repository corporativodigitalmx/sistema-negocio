import { useState } from "react";
import { resendStoreEmail, storeAuthError } from "../lib/storefrontAuth";

export default function PendingStoreEmail({ email, onLogin, onCatalog, supportUrl }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  async function resend() {
    setBusy(true); setNotice(""); setError("");
    try {
      await resendStoreEmail(email);
      setNotice("Solicitud de reenvío recibida. Revisa también la carpeta de correo no deseado.");
    } catch (failure) {
      setError(storeAuthError(failure));
    } finally {
      setBusy(false);
    }
  }
  return <div className="portal-auth-card">
    <h2 id="pending-store-title">Verificación pendiente</h2>
    <p>Puedes explorar el catálogo ahora. Para entrar al monedero y consultar tus pedidos, confirma tu correo e inicia sesión.</p>
    <p><strong>{email}</strong></p>
    <button type="button" className="portal-primary-button" onClick={onCatalog}>Explorar catálogo</button>
    <button type="button" className="portal-auth-switch" onClick={resend} disabled={busy}>{busy ? "Solicitando reenvío…" : "Reenviar correo de verificación"}</button>
    {notice && <p role="status" className="portal-feedback success">{notice}</p>}
    {error && <p role="alert" className="portal-feedback error">{error}</p>}
    <button type="button" className="portal-auth-switch" onClick={onLogin}>Volver a iniciar sesión</button>
    {supportUrl && <a className="portal-auth-support" href={supportUrl} target="_blank" rel="noreferrer">Pedir ayuda por WhatsApp</a>}
  </div>;
}
