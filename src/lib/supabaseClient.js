import { createClient } from "@supabase/supabase-js";

const productionUrl = "https://mjjxqhgxoafgjhyukvpm.supabase.co";
const productionAnonKey = "sb_publishable_1X5_siKrWjAwu-hxI_T8rw_Cmgbsm9q";
const isVercelPreview = import.meta.env.VERCEL_ENV === "preview"
  || import.meta.env.MODE === "preview"
  || import.meta.env.VITE_DEPLOYMENT_ENV === "preview";
const configuredUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const configuredAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();
const productionHost = new URL(productionUrl).hostname;
const parsedConfiguredUrl = (() => {
  try { return configuredUrl ? new URL(configuredUrl) : null; } catch { return null; }
})();
const previewUrlIsValid = parsedConfiguredUrl?.protocol === "https:"
  && parsedConfiguredUrl.hostname.endsWith(".supabase.co");
const previewTargetsProduction = parsedConfiguredUrl?.hostname === productionHost;
export const supabasePreviewConfigMissing = isVercelPreview
  && (!previewUrlIsValid || !configuredAnonKey || previewTargetsProduction);

// Keep a visible, nonfunctional preview shell if isolated credentials are not
// configured. Preview builds must never fall back to production.
const supabaseUrl = supabasePreviewConfigMissing
  ? "https://preview-project-not-configured.invalid"
  : configuredUrl || productionUrl;
const supabaseAnonKey = supabasePreviewConfigMissing
  ? "preview-project-not-configured"
  : configuredAnonKey || productionAnonKey;

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
