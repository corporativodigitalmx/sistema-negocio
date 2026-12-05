import assert from "node:assert/strict";
import test from "node:test";
import { canRenewInventory, validRenewalWindow } from "../src/lib/inventoryRenewal.js";

test("available expired and soon accounts can be renewed, not reported or replaced accounts", () => {
  for (const status of ["expired", "soon"]) {
    assert.equal(canRenewInventory(status, "available"), true);
    assert.equal(canRenewInventory(status, "reported"), false);
    assert.equal(canRenewInventory(status, "replaced"), false);
  }
  assert.equal(canRenewInventory("active", "available"), false);
  assert.equal(canRenewInventory("unknown", "available"), false);
});

test("renewal must already be in force and move the expiration forward", () => {
  const valid = { today: "2026-12-05", startsOn: "2026-12-05", previousEnd: "2026-12-10", endsOn: "2027-01-02" };
  assert.equal(validRenewalWindow(valid), true);
  assert.equal(validRenewalWindow({ ...valid, startsOn: "2026-12-06" }), false);
  assert.equal(validRenewalWindow({ ...valid, startsOn: "" }), false);
  assert.equal(validRenewalWindow({ ...valid, endsOn: "2026-12-10" }), false);
  assert.equal(validRenewalWindow({ ...valid, endsOn: "2026-12-08" }), false);
  assert.equal(validRenewalWindow({ ...valid, previousEnd: "2026-11-30", endsOn: "2026-12-04" }), false);
  assert.equal(validRenewalWindow({ ...valid, previousEnd: "2026-12-01" }), true);
});
