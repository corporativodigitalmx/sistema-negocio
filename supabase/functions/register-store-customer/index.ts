const apiUrl = Deno.env.get("SUPABASE_URL")!;
const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "apikey, authorization, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Cache-Control": "no-store",
};

function reply(status: number, message = "") {
  return Response.json({ message }, { status, headers: cors });
}

async function authorizeClient(key: string | null) {
  if (!key) return false;
  if (key === Deno.env.get("SUPABASE_ANON_KEY")) return true;
  if (!/^sb_publishable_[a-zA-Z0-9_-]{10,200}$/.test(key)) return false;
  // The project gateway validates its own publishable keys before serving settings.
  const settings = await fetch(apiUrl + "/auth/v1/settings", { headers: { apikey: key } });
  await settings.body?.cancel();
  return settings.ok;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
  if (req.method !== "POST") return reply(405);
  try {
    if (!await authorizeClient(req.headers.get("apikey"))) return reply(401);
    if (!req.headers.get("content-type")?.includes("application/json")) return reply(415);
    const raw = await req.text();
    if (raw.length > 4096) return reply(413);
    let input;
    try { input = JSON.parse(raw); } catch { return reply(400, "Registro inválido."); }
    const { email, password, name, whatsapp } = input || {};
    if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
        || typeof name !== "string" || name.trim().length < 2 || name.length > 120
        || typeof password !== "string" || password.length < 8 || password.length > 128) {
      return reply(400, "Revisa el nombre, el correo y la contraseña (de 8 a 128 caracteres).");
    }
    if (typeof whatsapp !== "string" || whatsapp.length > 24 || !/^\+?[\d ().-]+$/.test(whatsapp.trim())
        || !/^\d{10,15}$/.test(whatsapp.replace(/\D/g, ""))) {
      return reply(400, "Registra tu número de WhatsApp con 10 a 15 dígitos.");
    }
    const login = email.toLowerCase().trim();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(login));
    const emailHash = Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
    const headers = { apikey: serviceKey, Authorization: "Bearer " + serviceKey, "Content-Type": "application/json" };
    const quota = await fetch(apiUrl + "/rest/v1/rpc/reserve_store_signup", {
      method: "POST", headers, body: JSON.stringify({ p_email_hash: emailHash }),
    });
    if (!quota.ok) return reply(503, "Registro temporalmente no disponible.");
    if (await quota.json() !== true) return reply(429, "Demasiados intentos. Inténtalo más tarde.");
    // Only create a new consumer. An existing email must authenticate normally.
    const created = await fetch(apiUrl + "/auth/v1/admin/users", {
      method: "POST", headers, body: JSON.stringify({
        email: login, password, email_confirm: true,
        app_metadata: { store_email_ownership: "unverified" },
        user_metadata: { buyer_type: "store_customer", store_tier: "consumer", full_name: name.trim(), whatsapp: whatsapp.trim() },
      }),
    });
    if (!created.ok) {
      const error = await created.json().catch(() => ({}));
      if (!["email_exists", "user_already_exists"].includes(error.error_code || error.code)) {
        if (error.error_code === "weak_password") return reply(400, "Elige una contraseña más segura.");
        return reply(400, "No se pudo crear la cuenta. Revisa tus datos. Si tu WhatsApp ya está registrado, contacta a soporte.");
      }
    } else {
      await created.body?.cancel();
    }
    return reply(200);
  } catch {
    return reply(503, "No se pudo completar el registro. Inténtalo de nuevo.");
  }
});
