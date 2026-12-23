import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const cases=JSON.parse(readFileSync('test-vectors/history-dependencies.json')).cases;
function snapshot(c){const s=structuredClone(c.snapshot_without_demo_hpke_key);s.private_material.negotiation_keys={encryption_key_hex:c.local_demo_hpke_key_number.toString(16).padStart(64,'0')};return s;}
test('populated history outputs retain all original bytes across independent repeated and invalid calls',()=>{
 for(const c of cases){const raw=JSON.stringify(snapshot(c)),duplicate='{"trade_id":'+JSON.stringify(JSON.parse(raw).trade_id)+','+raw.slice(1);
  for(const [name,expected]of Object.entries(c.summaries)){
   assert.equal(w[name](raw,c.revision,c.epoch),expected);
   assert.throws(()=>w[name](duplicate,c.revision,c.epoch));
   assert.equal(w[name]('\n'+raw+' ',c.revision,c.epoch),expected);
  }
 }
});
test('receipt consumers independently reject altered populated signatures, source counters, context and HPKE material',()=>{
 for(const c of cases)for(const name of ['validate_browser_peer_receipt_history','validate_browser_public_receipt_signature_history','validate_browser_public_receipt_publication_history']){
  for(const change of [s=>s.private_material.peer_receipt_proposals[0].inner_event_id='00'.repeat(32),s=>s.private_material.peer_receipt_proposals[0].source_revision=c.revision,s=>s.private_material.signed_context_json='{}',s=>s.private_material.negotiation_keys.encryption_key_hex='00'.repeat(32),s=>delete s.runtime.receipt_proposal_sources]){
   const bad=snapshot(c);change(bad);assert.throws(()=>w[name](JSON.stringify(bad),c.revision,c.epoch),c.id+'/'+name);
  }
  assert.equal(w[name](JSON.stringify(snapshot(c)),c.revision,c.epoch),c.summaries[name]);
 }
});
