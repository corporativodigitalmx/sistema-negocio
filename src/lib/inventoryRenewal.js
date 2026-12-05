export function canRenewInventory(status, operationalStatus) {
  return operationalStatus === "available" && (status === "soon" || status === "expired");
}

export function validRenewalWindow({ startsOn, endsOn, previousEnd, today }) {
  // A cycle must already have started, still be in force, and extend validity.
  return Boolean(startsOn && endsOn && previousEnd
    && startsOn <= today && endsOn >= today && endsOn > previousEnd);
}
