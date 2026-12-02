import { supabase } from "./supabaseClient";

const pendingKey = "store.pendingEmail";
export function readPendingEmail() {
  try { return sessionStorage.getItem(pendingKey) || ""; } catch { return ""; }
}

export function rememberPendingEmail(email) {
  try {
    if (email) sessionStorage.setItem(pendingKey, email);
    else sessionStorage.removeItem(pendingKey);
  } catch { /* The pending screen also works without browser storage. */ }
}

export async function accessStore(mode, form) {
  const email = form.email.trim().toLowerCase();
  const credentials = { email, password: form.password };
  if (mode === "register") {
    const name = form.name.trim();
    const whatsapp = form.whatsapp.trim();
    if (name.length < 2 || whatsapp.length < 8) throw new Error("Completa tu nombre y WhatsApp.");
    const { data, error } = await supabase.auth.signUp({
      ...credentials,
      options: {
        data: { buyer_type: "store_customer", store_tier: "consumer", full_name: name, whatsapp },
        emailRedirectTo: window.location.origin + "/tienda",
      },
    });
    if (error) throw error;
    if (data.session) return { session: data.session };
  }

  const { data, error } = await supabase.auth.signInWithPassword(credentials);
  if (!error && data.session) return { session: data.session };
  if (error?.code === "email_not_confirmed") return { pendingEmail: email };
  if (mode === "register" && error?.code === "invalid_credentials") {
    // A repeated registration may return an indistinguishable signup response.
    throw new Error("No se pudo iniciar sesión con esos datos. Si ya te registraste, usa tu contraseña habitual o solicita recuperarla desde el portal.");
  }
  throw error || new Error("No se pudo iniciar sesión.");
}

export function storeAuthError(error) {
  if (error?.status === 429) return "Hubo varios intentos seguidos. Espera un momento antes de volver a intentarlo.";
  if (error?.code === "invalid_credentials") return "Revisa tu correo y contraseña para entrar.";
  if (error?.code === "email_address_not_authorized" || /sending confirmation email/i.test(error?.message || "")) {
    return "El servicio de correo no pudo tramitar la confirmación. Puedes consultar el catálogo o pedir ayuda por WhatsApp.";
  }
  return error?.message || "No se pudo completar el acceso.";
}

export async function resendStoreEmail(email) {
  const { error } = await supabase.auth.resend({
    type: "signup", email, options: { emailRedirectTo: window.location.origin + "/tienda" },
  });
  if (error) throw error;
}
