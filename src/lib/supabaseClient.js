import { createClient } from "@supabase/supabase-js";

const productionUrl = "https://mjjxqhgxoafgjhyukvpm.supabase.co";
const productionAnonKey = "sb_publishable_1X5_siKrWjAwu-hxI_T8rw_Cmgbsm9q";
const isVercelPreview = import.meta.env.VERCEL_ENV === "preview"
  || import.meta.env.MODE === "preview"
  || import.meta.env.VITE_DEPLOYMENT_ENV === "preview";
const configuredUrl = import.meta.env.VITE_SUPABASE_URL?.trim();
const configuredAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY?.trim();

if (isVercelPreview && (!configuredUrl || !configuredAnonKey || configuredUrl === productionUrl)) {
  throw new Error("El preview requiere un proyecto Supabase separado de producción.");
}

const supabaseUrl = configuredUrl || productionUrl;
const supabaseAnonKey = configuredAnonKey || productionAnonKey;

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
