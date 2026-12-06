import assert from "node:assert/strict";
import test from "node:test";
import { canConfirmNetflixRenewal } from "../src/lib/inventoryRenewal.js";

test("Netflix can confirm December 5 onward, not older or not yet due", () => {
  const row = { service: " Netflix ", operationalStatus: "available", expirationDate: "2026-12-05" };
  assert.equal(canConfirmNetflixRenewal(row, "2026-12-06"), true);
  assert.equal(canConfirmNetflixRenewal({...row, expirationDate: "2026-12-04"}, "2026-12-06"), false);
  assert.equal(canConfirmNetflixRenewal({...row, expirationDate: "2026-12-08"}, "2026-12-06"), false);
  assert.equal(canConfirmNetflixRenewal({...row, expirationDate: "2026-12-08"}, "2026-12-08"), true);
  for (const status of ["reported", "replaced", "archived"]) {
    assert.equal(canConfirmNetflixRenewal({...row, operationalStatus: status}, "2026-12-06"), false);
  }
  assert.equal(canConfirmNetflixRenewal({...row, service: "ViX"}, "2026-12-06"), false);
});
