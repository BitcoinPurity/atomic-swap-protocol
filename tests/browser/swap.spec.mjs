import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
const events = JSON.parse(readFileSync("test-vectors/events.json")).map((v) => v.event);
const event = (kind) => events.find((v) => v.message_type === kind);
const order = event("ORDER"), take = event("TAKE"), accept = event("ACCEPT");
const limits = {
  base_asset_profile: order.payload.context.base_asset_profile,
  quote_asset_profile: order.payload.context.quote_asset_profile,
  base_chain_profile: order.payload.context.base_chain_profile,
  quote_chain_profile: order.payload.context.quote_chain_profile,
  base_decimals: "8", quote_decimals: "8",
  base_max_money: "2100000000000000", quote_max_money: "2100000000000000",
  base_dust: "546", quote_dust: "546",
};
test("browser WASM revalidates signed swap and READY without granting funds authority", async ({ page }) => {
  await page.goto("/");
  const result = await page.evaluate(async ({ order, take, accept, limits, readies }) => {
    const wasm = await import("/wasm/purity_wasm.js");
    await wasm.default();
    const args = [order, take, accept, limits].map((v) => JSON.stringify(v));
    const checked = JSON.parse(wasm.validate_swap_agreement(...args, "1800000001"));
    const initiator = readies.find((v) => v.payload.sender_role === "Initiator");
    const participant = readies.find((v) => v.payload.sender_role === "Participant");
    const ready = JSON.parse(wasm.validate_swap_ready_pair(...args, JSON.stringify(initiator), JSON.stringify(participant), "1800000001"));
    let wrongProfileRejected = false, expiredRejected = false;
    try { wasm.validate_swap_agreement(...[order, take, accept, { ...limits, base_chain_profile: "00".repeat(32) }].map((v) => JSON.stringify(v)), "1800000001"); }
    catch { wrongProfileRejected = true; }
    try { wasm.validate_swap_ready_pair(...args, JSON.stringify(initiator), JSON.stringify(participant), "1800000300"); }
    catch { expiredRejected = true; }
    return { checked, ready, wrongProfileRejected, expiredRejected };
  }, { order, take, accept, limits, readies: events.filter((v) => v.message_type === "READY") });
  expect(result.checked.terms).toEqual(accept.payload.settlement);
  expect(result.checked.agreement_id).toBe(accept.payload.agreement_id);
  expect(result.ready.agreement_id).toBe(result.checked.agreement_id);
  expect(result.checked).not.toHaveProperty("funding_authorized");
  expect(result.ready).not.toHaveProperty("funding_authorized");
  expect(result.wrongProfileRejected).toBe(true);
  expect(result.expiredRejected).toBe(true);
});
