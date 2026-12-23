import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {managedProjection} from '../helpers/preserved-metadata.mjs';
import {inventoryCheckpoint} from '../helpers/inventory-checkpoint.mjs';
import {negotiationFixture} from '../helpers/negotiated-snapshot.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const flags=['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'];
function native(){assert.equal(typeof wasm.validate_browser_preserved_metadata,'function','independent Native preserved metadata ABI required');return wasm.validate_browser_preserved_metadata;}
function check(fn,h,s=h.snapshot){return JSON.parse(fn(JSON.stringify(s),h.revision,h.epoch));}
test('Native verifies every managed generation, signed refund and authorization and exact immutable actions in both local roles',async()=>{
 const fn=native();for(const leg of ['first','second']){const h=await managedProjection('BUY','taker',leg),before=JSON.stringify(h.snapshot),r=check(fn,h);assert.equal(r.format,'purity-browser-native-preserved-metadata-v1');assert.equal(r.managed_refund_count,'2');assert.equal(r.inventory_checkpoint_count,'0');assert.equal(r.negotiation_binding_count,'0');for(const k of flags)assert.equal(r[k],false);assert.equal(JSON.stringify(h.snapshot),before);assert(!JSON.stringify(r).includes('signed_tx_hex'));}
});
test('Native preserves signed terminal inventory checkpoint identity and counters across all eight maker mappings',async()=>{
 const fn=native();for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const branch of ['redeem','refund']){const h=await inventoryCheckpoint(side,party,branch),r=check(fn,h);assert.equal(r.inventory_checkpoint_count,'1');assert.equal(r.trade_id,h.snapshot.trade_id);assert.equal(r.agreement_id,h.snapshot.agreement_id);assert.equal(r.role,h.snapshot.state.role);for(const k of flags)assert.equal(r[k],false);}
});
test('Native validates original negotiation and local material in every party and initiator mapping',()=>{
 const fn=native();for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const maker of [false,true]){const f=negotiationFixture(side,party,maker),snapshot=JSON.parse(wasm.prepare_browser_negotiated_swap(f.kind,f.source,f.action,JSON.stringify(f.material),f.c.now_utc)),h={snapshot,revision:'0',epoch:'1'},r=check(fn,h);assert.equal(r.negotiation_binding_count,'1');for(const k of flags)assert.equal(r[k],false);}
});
test('Native independently rejects rewritten managed references, authority and metadata namespace placement',async()=>{
 const fn=native(),h=await managedProjection();for(const mutate of [s=>s.private_material.managed_refunds.entries.reverse(),s=>s.private_material.managed_refunds.entries.pop(),s=>s.private_material.managed_refunds.entries[0].authorization_context='ab'.repeat(32),s=>s.private_material.managed_refunds.entries[0].wtxid='ab'.repeat(32),s=>s.outbox.at(-1).payload.raw_hex='00',s=>s.runtime.managed_refunds=s.private_material.managed_refunds]){const s=structuredClone(h.snapshot);mutate(s);assert.throws(()=>check(fn,h,s));}
});
test('Native checks checkpoint ledger/key proof, original context, counters and quarantine rather than trusting a reference',async()=>{
 const fn=native(),h=await inventoryCheckpoint();for(const mutate of [s=>s.state.recovery_only=false,s=>s.private_material.inventory_resolution.extra=true,s=>s.private_material.local_author_pubkey='ab'.repeat(32),s=>{const l=JSON.parse(s.private_material.inventory_resolution.ledger_json);l.reserved_amount='1';s.private_material.inventory_resolution.ledger_json=JSON.stringify(l);}]){const s=structuredClone(h.snapshot);mutate(s);assert.throws(()=>check(fn,h,s));}
 assert.throws(()=>fn(JSON.stringify(h.snapshot),String(BigInt(h.revision)-1n),h.epoch));assert.throws(()=>fn(JSON.stringify(h.snapshot),h.revision,'0'));
});
test('Native preserves bounded large opaque metadata without shrinking signed negotiation validation',()=>{
 const fn=native(),f=negotiationFixture('SELL','maker',true),snapshot=JSON.parse(wasm.prepare_browser_negotiated_swap(f.kind,f.source,f.action,JSON.stringify(f.material),f.c.now_utc));snapshot.private_material.note='x'.repeat(1_048_576);const h={snapshot,revision:'0',epoch:'1'};assert.equal(check(fn,h).negotiation_binding_count,'1');
});
