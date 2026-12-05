import { test } from "node:test";
import assert from "node:assert/strict";
import { creditAmount, storeCreditState } from "../src/lib/storeCredit.js";

test("currency values accept cents without floating point precision rejection", () => {
  assert.equal(creditAmount("19.99"), 19.99);
  assert.equal(creditAmount("19,99"), 19.99);
  for (const value of [undefined, null, "", 0, "-1", "NaN", "Infinity", "1e5", "3.141", "1000000000000"]) {
    assert.equal(creditAmount(value), null, String(value));
  }
});

test("paused credit preserves debt and limit but disables new spending", () => {
  assert.deepEqual(storeCreditState({ credit_enabled: false, credit_used: "300", credit_limit: "500", balance: 8 }),
    { enabled: false, limit: 500, debt: 300, available: 0, status: "Pausado" });
  assert.equal(storeCreditState({ credit_enabled: true, credit_used: ".01", credit_limit: ".07" }).available, .06);
  assert.equal(storeCreditState({ credit_enabled: true, credit_used: "550", credit_limit: "500" }).available, 0);
  assert.equal(storeCreditState({}).status, "Sin habilitar");
});
