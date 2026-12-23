import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),vectors=JSON.parse(readFileSync('test-vectors/frozen-funding.json'));
test('historical UTC width changes retain the original serialized context byte limit',()=>{
 for(const c of vectors.boundary_cases){
  assert.equal(Buffer.byteLength(c.context_json),c.input_bytes);
  const validate=()=>w.validate_frozen_browser_funding(c.context_json,c.request_json,c.author,c.frozen_at_utc);
  if(c.accepted)assert.equal(validate(),c.expected_json);else assert.throws(validate);
 }
});
test('finalized and frozen funding retain baseline bytes for all side/initiator/leg and input mappings',()=>{
 for(const c of vectors.cases){assert.equal(w.finalize_swap_funding(c.context_json,c.funding_json,c.unsigned_tx_hex,c.signatures_json,c.change_pubkey),c.finalized_json);assert.equal(w.validate_frozen_browser_funding(c.context_json,c.request_json,c.author,c.frozen_at_utc),c.frozen_json);}
});
test('frozen candidate validation retains plan, READY, signature and exact transaction commitments',()=>{
 for(const c of vectors.cases){
  const foreign=vectors.cases.find(v=>v.change_pubkey!==c.change_pubkey).change_pubkey;
  for(const mutate of [r=>r.candidate.change_pubkey=foreign,r=>r.candidate.signed_tx_hex=r.candidate.signed_tx_hex.slice(0,-8)+'01000000',r=>r.funding.inputs[0].amount=String(BigInt(r.funding.inputs[0].amount)-1n),r=>r.funding.change_script='0014'+'ff'.repeat(20),r=>r.funding.participant_ready=r.funding.initiator_ready,r=>r.funding.fee_sat='1001',r=>r.candidate.extra=true]){const r=JSON.parse(c.request_json);mutate(r);assert.throws(()=>w.validate_frozen_browser_funding(c.context_json,JSON.stringify(r),c.author,c.frozen_at_utc));}
  const signatures=JSON.parse(c.signatures_json),original=signatures[0].signature_hex;signatures[0].signature_hex=original.slice(0,-2)+'02';const r=JSON.parse(c.request_json);assert.ok(r.candidate.signed_tx_hex.includes(original));r.candidate.signed_tx_hex=r.candidate.signed_tx_hex.replace(original,signatures[0].signature_hex);
  assert.throws(()=>w.validate_frozen_browser_funding(c.context_json,JSON.stringify(r),c.author,c.frozen_at_utc));assert.throws(()=>w.finalize_swap_funding(c.context_json,c.funding_json,c.unsigned_tx_hex,JSON.stringify(signatures),c.change_pubkey));
  assert.throws(()=>w.finalize_swap_funding(c.context_json,c.funding_json,c.unsigned_tx_hex,c.signatures_json,foreign));assert.throws(()=>w.finalize_swap_funding(c.context_json,c.funding_json,c.unsigned_tx_hex.slice(0,-8)+'01000000',c.signatures_json,c.change_pubkey));
 }
});
