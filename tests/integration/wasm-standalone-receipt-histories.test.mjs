import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const cases=JSON.parse(readFileSync('test-vectors/standalone-receipt-histories.json')).cases;
function snapshot(c){const s=structuredClone(c.snapshot_without_demo_hpke_key);s.private_material.negotiation_keys={encryption_key_hex:c.local_demo_hpke_key_number.toString(16).padStart(64,'0')};return s;}
test('populated standalone receipt histories retain forty old outputs and independent repeat bytes',()=>{
 for(const c of cases){const s=snapshot(c);for(const [name,expected]of Object.entries(c.summaries)){
  assert.equal(w[name](JSON.stringify(s),c.revision,c.epoch),expected,c.id+'/'+name);
  assert.equal(w[name]('\n'+JSON.stringify(s)+' ',c.revision,c.epoch),expected,c.id+'/'+name);
 }}
});
test('populated receipt histories still reject their forged records and changed contract limits between valid independent calls',()=>{
 const fields={validate_browser_peer_receipt_history:'peer_receipt_proposals',validate_browser_local_receipt_history:'local_receipt_proposals',validate_browser_public_receipt_signature_history:'local_public_receipts',validate_browser_public_receipt_publication_history:'public_receipt_publications',validate_browser_peer_public_receipt_history:'peer_public_receipts'};
 for(const c of cases)for(const [name,field]of Object.entries(fields)){
  const good=snapshot(c);assert.equal(w[name](JSON.stringify(good),c.revision,c.epoch),c.summaries[name]);
  const changed=snapshot(c),row=changed.private_material[field][0];
  if(field==='peer_receipt_proposals')row.inner_event_id='00'.repeat(32);
  else if(field==='public_receipt_publications')row.event_id='00'.repeat(32);
  else{const e=JSON.parse(row.event_json);e.signature='00'.repeat(64);row.event_json=JSON.stringify(e);}
  assert.throws(()=>w[name](JSON.stringify(changed),c.revision,c.epoch),c.id+'/'+name);
  const limits=snapshot(c),context=JSON.parse(limits.private_material.signed_context_json);context.asset_limits.base_max_money='1';limits.private_material.signed_context_json=JSON.stringify(context);
  assert.throws(()=>w[name](JSON.stringify(limits),c.revision,c.epoch),c.id+'/'+name+'/limits');
  assert.equal(w[name](JSON.stringify(good),c.revision,c.epoch),c.summaries[name]);
 }
});
