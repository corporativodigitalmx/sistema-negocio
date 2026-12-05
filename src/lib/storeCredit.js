export function creditAmount(raw) {
  const value = String(raw ?? "").trim().replace(",", ".");
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) return null;
  const amount = Number(value);
  return amount > 0 && amount <= 999999999999.99 ? amount : null;
}

export function storeCreditState(wallet) {
  const enabled = wallet?.credit_enabled === true;
  const limit = Number(wallet?.credit_limit || 0);
  const debt = Number(wallet?.credit_used || 0);
  const available = enabled ? Math.max(0, Math.round((limit - debt) * 100) / 100) : 0;
  return { enabled, limit, debt, available, status: enabled ? "Activo" : limit > 0 || debt > 0 ? "Pausado" : "Sin habilitar" };
}
