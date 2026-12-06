export function canRenewInventory(status, operationalStatus) {
  return operationalStatus === "available" && (status === "soon" || status === "expired");
}

export function validRenewalWindow({ startsOn, endsOn, previousEnd, today }) {
  // A cycle must already have started, still be in force, and extend validity.
  return Boolean(startsOn && endsOn && previousEnd
    && startsOn <= today && endsOn >= today && endsOn > previousEnd);
}

export const NETFLIX_RELEASE_CUTOFF = "2026-12-05";
export const isNetflixRenewal = service => String(service || "").trim().toLowerCase() === "netflix";

export function canConfirmNetflixRenewal(row, today) {
  const end = row.expirationDate;
  return isNetflixRenewal(row.service) && row.operationalStatus === "available"
    && Boolean(end && end >= NETFLIX_RELEASE_CUTOFF && end <= today);
}

export const netflixReleaseNotice = {
  waiting_last_day: "Pago confirmado. La cuenta se liberará después de su último día de vigencia.",
  client_still_current: "Pago confirmado. La cuenta se liberará al terminar la vigencia de sus clientes.",
  client_renewal_open: "Pago confirmado. Atiende las solicitudes de renovación abiertas antes de liberar la cuenta.",
  missing_access: "Pago confirmado. Guarda las credenciales vigentes en Inventario para que la cuenta se pueda liberar.",
};
