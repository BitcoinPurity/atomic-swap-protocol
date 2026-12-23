import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import canonicalize from "canonicalize";
import { schnorr } from "@noble/curves/secp256k1.js";
const require = createRequire(import.meta.url);
const wasm = require("../../target/wasm-node/purity_wasm.js");
const now = "1800000001";
const root = resolve("target/phase7-wasm-fixtures");
mkdirSync(root, { recursive: true });
const cases = [];
for (const side of ["SELL", "BUY"]) {
  for (const initiator of ["maker", "taker"]) {
    const dir = mkdtempSync(join(root, `${side}-${initiator}-`));
    const generated = spawnSync(process.execPath, ["tools/generate_vectors.mjs"], {
      env: {
        ...process.env,
        PURITY_VECTOR_OUTPUT_DIR: dir,
        PURITY_REGTEST_BUY_ORDER: side === "BUY" ? "1" : "0",
        PURITY_REGTEST_REVERSE_LEGS: initiator === "taker" ? "1" : "0",
      },
      encoding: "utf8",
    });
    assert.equal(generated.status, 0, "independent public fixture generation");
    const events = JSON.parse(readFileSync(join(dir, "events.json")));
    const event = (kind) => events.find((v) => v.event.message_type === kind).event;
    const order = event("ORDER"), take = event("TAKE"), accept = event("ACCEPT");
    const limits = {
      base_asset_profile: order.payload.context.base_asset_profile,
      quote_asset_profile: order.payload.context.quote_asset_profile,
      base_chain_profile: order.payload.context.base_chain_profile,
      quote_chain_profile: order.payload.context.quote_chain_profile,
      base_decimals: "8", quote_decimals: "8",
      base_max_money: "2100000000000000",
      quote_max_money: "2100000000000000",
      base_dust: "546",
      quote_dust: "546",
    };
    const readies = events.filter((v) => v.event.message_type === "READY").map((v) => v.event);
    cases.push({ side, initiator, order, take, accept, limits,
      initiatorReady: readies.find((v) => v.payload.sender_role === "Initiator"),
      participantReady: readies.find((v) => v.payload.sender_role === "Participant") });
  }
}
for (const c of cases) {
  assert.ok(c.initiatorReady, "fixture must contain Initiator READY");
  assert.ok(c.participantReady, "fixture must contain Participant READY");
}
const sha = (b) => createHash("sha256").update(b).digest();
function digest(tag, body) {
  const prefix = sha(Buffer.from(tag));
  return sha(Buffer.concat([prefix, prefix, Buffer.from(canonicalize(body))]));
}
function resign(event, change, scalar = 1) {
  const { event_id, signature, ...body } = structuredClone(event);
  change(body);
  const id = digest(`Purity/${body.protocol}/${body.protocol_version}/${body.message_type}`, body);
  const key = Buffer.alloc(32); key[31] = scalar;
  return { ...body, event_id: id.toString("hex"),
    signature: Buffer.from(schnorr.sign(id, key, Buffer.alloc(32))).toString("hex") };
}
function agreement(c, assets = c.limits, at = now) {
  assert.equal(typeof wasm.validate_swap_agreement, "function");
  return JSON.parse(wasm.validate_swap_agreement(
    JSON.stringify(c.order), JSON.stringify(c.take), JSON.stringify(c.accept), JSON.stringify(assets), at));
}
function readyPair(c, initiator = c.initiatorReady, participant = c.participantReady, at = now) {
  assert.equal(typeof wasm.validate_swap_ready_pair, "function");
  return JSON.parse(wasm.validate_swap_ready_pair(
    JSON.stringify(c.order), JSON.stringify(c.take), JSON.stringify(c.accept), JSON.stringify(c.limits),
    JSON.stringify(initiator), JSON.stringify(participant), at));
}
function script(leg, hash) {
  let n = BigInt(leg.refund_locktime); const bytes = [];
  while (n) { bytes.push(Number(n & 255n)); n >>= 8n; }
  if (bytes.at(-1) & 128) bytes.push(0);
  return `6382012088a820${hash}8821${leg.redeem_pubkey}ac67${Buffer.from([bytes.length, ...bytes]).toString("hex")}b17521${leg.refund_pubkey}ac68`;
}
test("WASM binds both sides and both initiator roles to signed terms and independent HTLC bytes", () => {
  for (const c of cases) {
    const result = agreement(c), terms = c.accept.payload.settlement;
    assert.equal(result.trade_id, terms.trade_id);
    assert.equal(result.agreement_id, c.accept.payload.agreement_id);
    assert.equal(result.accept_event_id, c.accept.event_id);
    assert.deepEqual(result.terms, terms);
    for (const leg of ["first", "second"]) {
      const expected = script(terms[leg], terms.secret_hash);
      assert.deepEqual(result[leg], {
        chain_profile: terms[leg].chain_profile, asset_profile: terms[leg].asset_profile,
        amount: terms[leg].amount, witness_script: expected,
        script_pubkey: `0020${sha(Buffer.from(expected, "hex")).toString("hex")}`,
      });
    }
  }
});
test("WASM requires independently approved profiles and exact local u64 limits", () => {
  assert.equal(typeof wasm.validate_swap_agreement, "function");
  const c = cases[0];
  for (const [field, value] of [
    ["base_chain_profile", "00".repeat(32)], ["quote_asset_profile", "00".repeat(32)],
    ["base_max_money", "99999999"], ["base_dust", "100000001"],
    ["quote_max_money", "18446744073709551616"], ["quote_dust", 546],
    ["base_max_money", "02100000000000000"], ["base_decimals", "9"],
    ["quote_decimals", "19"], ["base_decimals", 8], ["unknown", "1"],
  ]) assert.throws(() => agreement(c, { ...c.limits, [field]: value }));
  const raw = JSON.stringify(c.limits).replace('{', '{"base_dust":"1",');
  assert.throws(() => wasm.validate_swap_agreement(JSON.stringify(c.order), JSON.stringify(c.take), JSON.stringify(c.accept), raw, now));
});
test("WASM rechecks valid signatures against role, timelock and taker fee commitments", () => {
  assert.equal(typeof wasm.validate_swap_agreement, "function");
  for (const change of [
    (terms) => { terms.initiator_party = "taker"; },
    (terms) => { terms.first.refund_locktime = terms.second.refund_locktime; },
    (terms) => { terms.second.fee_cap = "1001"; },
    (terms) => { terms.first.payout_script = terms.first.refund_script; },
  ]) {
    const c = structuredClone(cases[0]);
    c.accept = resign(c.accept, (body) => {
      change(body.payload.settlement);
      body.payload.agreement_id = digest("Purity/Settlement/v1", body.payload.settlement).toString("hex");
    });
    assert.throws(() => agreement(c));
  }
  const forged = structuredClone(cases[0]); forged.take.signature = "00".repeat(64);
  assert.throws(() => agreement(forged));
});
test("WASM READY validation fixes authors, role order and the exact signed agreement", () => {
  for (const c of cases) {
    const pair = readyPair(c);
    assert.deepEqual(pair, {
      trade_id: c.accept.payload.settlement.trade_id, agreement_id: c.accept.payload.agreement_id,
      initiator_ready_event_id: c.initiatorReady.event_id,
      participant_ready_event_id: c.participantReady.event_id, checked_at_utc: now,
    });
    assert.throws(() => readyPair(c, c.participantReady, c.initiatorReady));
    assert.throws(() => readyPair(c, c.initiatorReady, c.initiatorReady));
    const scalar = c.participantReady.author_pubkey === c.order.author_pubkey ? 1 : 2;
    const wrong = resign(c.participantReady, (body) => { body.payload.agreement_id = "00".repeat(32); }, scalar);
    assert.throws(() => readyPair(c, c.initiatorReady, wrong));
  }
});
test("WASM money-path validation uses current canonical UTC and rejects stale or future events", () => {
  assert.equal(typeof wasm.validate_swap_agreement, "function");
  assert.equal(typeof wasm.validate_swap_ready_pair, "function");
  const c = cases[0];
  for (const at of ["1800000300", "01799999999", "18446744073709551616", "1799999999"]) {
    assert.throws(() => agreement(c, c.limits, at));
    assert.throws(() => readyPair(c, c.initiatorReady, c.participantReady, at));
  }
  const future = structuredClone(c);
  future.accept = resign(future.accept, (body) => { body.created_at = "1800000002"; });
  assert.throws(() => agreement(future));
});
test("WASM rejects coherent signed quotes and fills that violate order business constraints", () => {
  for (const amounts of [
    { quote_amount: "100001" },
    { fill_amount: "200000000", base_amount: "200000000", quote_amount: "200000" },
  ]) {
    const c = structuredClone(cases[0]);
    c.take = resign(c.take, (body) => { Object.assign(body.payload, amounts); }, 2);
    const tag = sha(Buffer.from("Purity/Trade/v1"));
    const tradeId = sha(Buffer.concat([tag, tag, Buffer.from(c.order.event_id + c.take.event_id + c.accept.nonce, "hex")])).toString("hex");
    c.accept = resign(c.accept, (body) => {
      body.payload.take_id = c.take.event_id;
      body.payload.trade_id = tradeId;
      body.payload.fill_amount = c.take.payload.fill_amount;
      const terms = body.payload.settlement;
      terms.take_id = c.take.event_id;
      terms.trade_id = tradeId;
      terms.first.amount = c.take.payload.base_amount;
      terms.second.amount = c.take.payload.quote_amount;
      body.payload.agreement_id = digest("Purity/Settlement/v1", terms).toString("hex");
    });
    for (const field of ["initiatorReady", "participantReady"]) {
      const scalar = c[field].author_pubkey === c.order.author_pubkey ? 1 : 2;
      c[field] = resign(c[field], (body) => {
        body.payload.trade_id = tradeId;
        body.payload.agreement_id = c.accept.payload.agreement_id;
      }, scalar);
    }
    const rejected = [() => agreement(c), () => readyPair(c)].map((check) => {
      try { check(); return false; } catch { return true; }
    });
    assert.deepEqual(rejected, [true, true]);
  }
});
