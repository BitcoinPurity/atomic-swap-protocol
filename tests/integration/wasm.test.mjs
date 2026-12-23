import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const wasm = require("../../target/wasm-node/purity_wasm.js");
const vectors = JSON.parse(
  readFileSync(new URL("../../test-vectors/events.json", import.meta.url)),
);
test("compiled WASM validates independently generated signed events and exact arithmetic", () => {
  for (const { event } of vectors) {
    assert.deepEqual(
      JSON.parse(wasm.validate_event(JSON.stringify(event), "1800000001")),
      event,
    );
  }
  assert.equal(wasm.quote_amount("1000", "1", 8, "100000000"), "1000");
  assert.throws(() => wasm.quote_amount("1", "1", 8, "1"));
  assert.throws(() =>
    wasm.validate_event('{"x":true,"x":false}', "1800000001"),
  );
});
test("compiled WASM HTLC bytes match frozen vector", () => {
  const v = JSON.parse(
    readFileSync(new URL("../../test-vectors/htlc.json", import.meta.url)),
  );
  assert.equal(
    wasm.htlc_script(
      v.secret_hash,
      v.transactions.find((t) => t.name === "redeem").signing_pubkey,
      v.transactions.find((t) => t.name === "refund").signing_pubkey,
      Number(v.refund_locktime),
    ),
    v.witness_script,
  );
});
test("compiled WASM decrypts the independent HPKE vector", () => {
  const v = JSON.parse(
    readFileSync(new URL("../../test-vectors/private.json", import.meta.url)),
  );
  assert.deepEqual(
    JSON.parse(
      wasm.open_event(
        JSON.stringify(v.outer),
        v.test_recipient_private_key,
        v.outer.payload.recipient_mailbox,
        "1800000001",
      ),
    ),
    v.inner,
  );
});
