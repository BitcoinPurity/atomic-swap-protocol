import test from 'node:test';
import assert from 'node:assert/strict';
import {unreleasedPrivateFixture} from '../helpers/unreleased-private-history.mjs';
import {unreleasedWasm as w} from '../helpers/unreleased-inventory.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
function request(d){return JSON.parse(w.browser_unreleased_inventory_resolution_request(JSON.stringify(d.source),d.ledger,JSON.stringify(d.binding),d.now));}
test('Native post-READY unreleased retains authenticated private READY, funding notice and peer ABORT in four maker roles',()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){
  const d=unreleasedPrivateFixture(side,party),before=structuredClone(d.source),r=request(d);r.record.key_proof=recoveryProof(r.body.keys,r.context);const p=JSON.parse(w.prepare_browser_unreleased_inventory_resolution(JSON.stringify(d.source),d.ledger,JSON.stringify(r.record),d.now));assert.equal(JSON.parse(p.ledger_json).reserved_amount,'0');assert.equal(JSON.parse(p.ledger_json).remaining_amount,'100000000');assert.deepEqual(d.source,before);assert.equal(JSON.stringify(r).includes('encryption_key_hex'),false);assert.equal(p.funds_authorized,false);
 }
});
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
function rebound(d){d.binding.state_digest=recoveryDigest('Purity/LocalRecoveryState/v1',d.source);d.binding.source_digest=recoveryDigest('Purity/BrowserUnreleasedInventorySource/v1',d.source);return request(d);}
test('Native private unreleased source rejects original ciphertext, key, metadata and transport-history mismatches after recomputing both digests',()=>{
 const original=unreleasedPrivateFixture();
 const changes=[s=>delete s.private_material.negotiation_keys,s=>s.private_material.negotiation_keys.encryption_key_hex='16'.padStart(64,'0'),s=>s.private_material.private_peer_ready.outer_event_json=original.messages.abort.outer,s=>s.private_material.private_peer_ready.inner_event_id='ab'.repeat(32),s=>s.private_material.private_peer_ready.inner_event_json=JSON.stringify(signRiskEvent(JSON.parse(original.peer_ready),e=>e.nonce='ab'.repeat(32),2)),s=>s.private_material.private_peer_funding_notice.outer_event_id='ab'.repeat(32),s=>s.private_material.private_peer_abort.extra=true,s=>s.private_material.private_peer_ready.received_at_utc=String(BigInt(original.now)-1n),s=>s.private_material.private_peer_abort.received_at_utc=String(BigInt(original.now)+1n),s=>delete s.private_material.private_peer_abort,s=>s.runtime.private_ready_sources={},s=>s.runtime.private_ready_sources['ws://127.0.0.1:18877/ws'].inner_event_id='ab'.repeat(32),s=>s.runtime.private_ready_sources['ws://127.0.0.1:18877/ws'].outer_event_id='xx',s=>s.runtime.private_ready_sources['ws://127.0.0.1:18877/ws'].observed_at_utc=String(BigInt(original.now)+1n),s=>s.runtime.private_ready_sources['ws://127.0.0.1:18877/ws'].cursor='',s=>s.runtime.private_abort_sources['ws://relay.example/']={...s.runtime.private_abort_sources['ws://127.0.0.1:18877/ws']},s=>s.runtime.watch_pause_causes=s.runtime.watch_pause_causes.filter(c=>c.reason!=='PEER_ABORT')];
 for(const change of changes){const d={...original,source:structuredClone(original.source),binding:{...original.binding}};change(d.source);assert.throws(()=>rebound(d));}
});
test('historical private ciphertext is validated at original reception after expiry, with re-encrypted relay progress remaining non-authoritative',()=>{
 const d=unreleasedPrivateFixture(),first=d.source.private_material.private_peer_ready,url='wss://relay.example/';
 const outer=w.seal_event(d.peer_ready,JSON.stringify(d.c.order),'02'.padStart(64,'0'),JSON.stringify({nonce:'71'.padStart(64,'0'),entropy:'72'.padStart(64,'0'),aux:'73'.padStart(64,'0')}),d.now);
 d.source.runtime.private_ready_sources[url]={subscription_id:'again',cursor:'arbitrary-compatible-cursor',inner_event_id:first.inner_event_id,outer_event_id:JSON.parse(outer).event_id,observed_at_utc:d.now};d.source.private_material.private_peer_ready.inner_event_json=JSON.stringify(JSON.parse(first.inner_event_json),null,1);d.now=String(BigInt(d.now)+4000n);const before=structuredClone(d.source),r=rebound(d);r.record.key_proof=recoveryProof(r.body.keys,r.context);const p=JSON.parse(w.prepare_browser_unreleased_inventory_resolution(JSON.stringify(d.source),d.ledger,JSON.stringify(r.record),d.now));assert.equal(JSON.parse(p.ledger_json).reserved_amount,'0');assert.deepEqual(d.source,before);assert.equal(p.inventory_release_authorized,false);
});
test('same-activity watch isolation telemetry is preserved, while ambiguous or duplicate pause histories reject',()=>{
 const original=unreleasedPrivateFixture();original.source.runtime.watch_pause_causes.push({reason:'RECOVERY_ISOLATION',leg:null,round:'0',observed_at_utc:original.now,tip_hash:null});const d={...original,binding:{...original.binding}};assert.equal(rebound(d).body.resolution,'UnreleasedAborted');
 for(const reason of ['LEGACY_UNKNOWN','CHAIN_REORG','RECOVERY_ISOLATION']){const x={...original,source:structuredClone(original.source),binding:{...original.binding}};x.source.runtime.watch_pause_causes.push({reason,leg:null,round:'0',observed_at_utc:original.now,tip_hash:null});assert.throws(()=>rebound(x));}
});
