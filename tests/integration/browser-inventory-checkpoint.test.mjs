import test from 'node:test';
import assert from 'node:assert/strict';
import {settlementWasm as wasm} from '../helpers/browser-settlement-source.mjs';
import {validateInventoryCheckpoint} from '../../web/dist/inventory-checkpoint.js';
import {inventoryCheckpoint as fixture} from '../helpers/inventory-checkpoint.mjs';
test('historical inventory checkpoint preserves strict signed Context semantics despite transport key order',async()=>{
 const f=await fixture();assert.notEqual(f.snapshot.private_material.signed_context_json,f.record.body.context_json);
 assert.equal(validateInventoryCheckpoint(f.snapshot,wasm,f.revision,f.epoch).context,f.record.context);
});
test('all eight terminal mappings remain historically readable at later revisions without granting money authority',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const branch of ['redeem','refund']){
  const f=await fixture(side,party,branch),r=validateInventoryCheckpoint(f.snapshot,wasm,String(BigInt(f.revision)+2n),'3');
  assert.equal(r.body.resolution,branch==='redeem'?'Settled':'RefundConfirmed');assert.equal(r.context,f.record.context);
 }
});
test('checkpoint shape, identity, signed ledger, counters and terminal quarantine cannot be rewritten',async()=>{
 const f=await fixture(),changes=[s=>s.state.recovery_only=false,s=>s.private_material.inventory_resolution.extra=true,s=>s.private_material.inventory_resolution.format='unknown',s=>s.trade_id='ab'.repeat(32),s=>s.agreement_id='ac'.repeat(32),s=>s.private_material.local_author_pubkey='ad'.repeat(32),s=>{const l=JSON.parse(s.private_material.inventory_resolution.ledger_json);l.reserved_amount='1';s.private_material.inventory_resolution.ledger_json=JSON.stringify(l);},s=>s.private_material.signed_context_json=JSON.stringify({...JSON.parse(s.private_material.signed_context_json),extra:true})];
 for(const change of changes){const s=structuredClone(f.snapshot);change(s);assert.throws(()=>validateInventoryCheckpoint(s,wasm,f.revision,f.epoch));}
 assert.throws(()=>validateInventoryCheckpoint(f.snapshot,wasm,String(BigInt(f.revision)-1n),f.epoch));assert.throws(()=>validateInventoryCheckpoint(f.snapshot,wasm,f.revision,'0'));
 const legacy=structuredClone(f.snapshot);delete legacy.private_material.inventory_resolution;assert.equal(validateInventoryCheckpoint(legacy,wasm,f.revision,f.epoch),null);
});
