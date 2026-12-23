import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { schnorr } from "@noble/curves/secp256k1.js";
import canonicalize from "canonicalize";
function order(nonce, age = 0) {
  const { event_id, signature, ...body } = JSON.parse(
    readFileSync("test-vectors/events.json"),
  )[0].event;
  if (nonce !== undefined) body.nonce = nonce;
  const now = Math.floor(Date.now() / 1000);
  body.created_at = String(now - age);
  body.expires_at = String(now + 300);
  const sha = (b) => createHash("sha256").update(b).digest();
  const tag = sha(Buffer.from("Purity/purity-order/1/ORDER"));
  const id = sha(Buffer.concat([tag, tag, Buffer.from(canonicalize(body))]));
  const key = Buffer.alloc(32);
  key[31] = 1;
  return {
    ...body,
    event_id: id.toString("hex"),
    signature: Buffer.from(schnorr.sign(id, key, Buffer.alloc(32))).toString(
      "hex",
    ),
  };
}
test("offline WASM, two replaceable relays, signature rejection and public-cache restart", async ({
  page,
}) => {
  const requests = [];
  page.on("request", (r) => requests.push(r.url()));
  await page.goto("/");
  await expect(page.locator("#status")).toContainText("WASM ready");
  await page.getByRole("button", { name: "Convert (base precision: 8)" }).click();
  await expect(page.locator("#quote-result")).toContainText("1000 quote");
  await page
    .locator("#relays")
    .fill("ws://127.0.0.1:18877/ws\nws://127.0.0.1:18878/ws");
  await page.getByRole("button", { name: "Connect and subscribe" }).click();
  await expect(page.locator("#connections li")).toHaveCount(2);
  await expect(page.locator("#connections")).toContainText("Subscribed");
  await page.screenshot({
    path: "target/browser-reference.png",
    fullPage: true,
  });
  const unrelated = order("ab".repeat(32));
  await page.locator("#event").fill(JSON.stringify(unrelated));
  await page.getByRole("button", { name: "Publish to connected relays" }).click();
  await expect(page.locator("#events li").filter({ hasText: unrelated.event_id })).toHaveCount(1);
  const event = order();
  await page.locator("#event").fill(JSON.stringify(event));
  await page.getByRole("button", { name: "Verify signature" }).click();
  await expect(page.locator("#verification")).toContainText("Signature and structure verified");
  await page.getByRole("button", { name: "Publish to connected relays" }).click();
  await expect(page.locator("#events li").filter({ hasText: event.event_id })).toHaveCount(1);
  await expect(page.locator("#events li").filter({ hasText: unrelated.event_id })).toHaveCount(1);
  await page.reload();
  await expect(page.locator("#status")).toContainText("WASM ready");
  await expect(page.locator("#events li").filter({ hasText: event.event_id })).toHaveCount(1);
  await expect(page.locator("#events li").filter({ hasText: unrelated.event_id })).toHaveCount(1);
  event.signature = "00".repeat(64);
  await page.locator("#event").fill(JSON.stringify(event));
  await page.getByRole("button", { name: "Verify signature" }).click();
  await expect(page.locator("#status")).toContainText("signature");
  expect(
    requests.every((url) => new URL(url).hostname === "127.0.0.1"),
  ).toBeTruthy();
});
test("remote plaintext service URLs are rejected", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator("#status")).toContainText("WASM ready");
  await page.locator("#relays").fill("ws://example.com/ws");
  await page.getByRole("button", { name: "Connect and subscribe" }).click();
  await expect(page.locator("#status")).toContainText("Remote endpoints require TLS");
});

test("a full public cache drops its oldest event instead of refusing new ones", async ({ page }) => {
  const cached = Array.from({ length: 1000 }, (_, i) => order(i.toString(16).padStart(64, "0"), 1000 - i));
  await page.goto("/");
  await expect(page.locator("#status")).toContainText("WASM ready");
  await page.evaluate(async (rows) => {
    const db = await new Promise((resolve, reject) => {
      const q = indexedDB.open("purity-public-events-v1");
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
    const tx = db.transaction("events", "readwrite");
    for (const row of rows) tx.objectStore("events").put(row);
    await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
    db.close();
  }, cached);
  await page.reload();
  await expect(page.locator("#events li")).toHaveCount(1000);
  await page.locator("#relays").fill("ws://127.0.0.1:18877/ws");
  await page.getByRole("button", { name: "Connect and subscribe" }).click();
  await expect(page.locator("#connections")).toContainText("Subscribed");
  const fresh = order("fe".repeat(32));
  await page.locator("#event").fill(JSON.stringify(fresh));
  await page.getByRole("button", { name: "Publish to connected relays" }).click();
  await expect(page.locator("#events li").filter({ hasText: fresh.event_id })).toHaveCount(1);
  await expect(page.locator("#events li")).toHaveCount(1000);
  await expect(page.locator("#events li").filter({ hasText: cached[0].event_id })).toHaveCount(0);
  await expect(page.locator("#status")).not.toContainText("limit");
});
