import {test} from 'node:test';
import assert from 'node:assert/strict';
import {unreleasedPrivateFixture} from '../helpers/unreleased-private-history.mjs';
import {unreleasedWasm as w} from '../helpers/unreleased-inventory.mjs';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';

function fixture(side='SELL',party='maker'){
 const d=unreleasedPrivateFixture(side,party),request='61'.repeat(32),outer=w.seal_event(d.ready,JSON.stringify(d.c.take),'01'.padStart(64,'0'),JSON.stringify({nonce:request,entropy:'62'.repeat(32),aux:'63'.repeat(32)}),d.now);
 d.source.private_material['private_relay_attempt_'+request]={format:'purity-browser-private-send-v1',action_id:JSON.parse(d.ready).event_id+':READY',request_id:request,relay_url:'ws://127.0.0.1:18877/ws',outer_json:outer,started_at_utc:d.now};
 d.source.runtime['private_relay_delivery_'+request]={status:'accepted',code:'Accepted',observed_at_utc:d.now};d.source.outbox.find(a=>a.kind==='READY').acknowledged=true;return d;
}
function request(d){d.binding.state_digest=recoveryDigest('Purity/LocalRecoveryState/v1',d.source);d.binding.source_digest=recoveryDigest('Purity/BrowserUnreleasedInventorySource/v1',d.source);return JSON.parse(w.browser_unreleased_inventory_resolution_request(JSON.stringify(d.source),d.ledger,JSON.stringify(d.binding),d.now));}
test('Native unreleased source preserves actual signed own READY attempts and transport deliveries in four maker roles',()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){const d=fixture(side,party),before=structuredClone(d.source),r=request(d);r.record.key_proof=recoveryProof(r.body.keys,r.context);const p=JSON.parse(w.prepare_browser_unreleased_inventory_resolution(JSON.stringify(d.source),d.ledger,JSON.stringify(r.record),d.now));assert.equal(JSON.parse(p.ledger_json).reserved_amount,'0');assert.equal(p.funds_authorized,false);assert.deepEqual(d.source,before);}
});
test('own READY attempt source rejects inconsistent fields, author, recipient, nonce, chronology or unsupported actions with fresh digests',()=>{
 const original=fixture(),name='private_relay_attempt_'+'61'.repeat(32),delivery='private_relay_delivery_'+'61'.repeat(32);
 const changes=[s=>s.private_material[name].action_id=JSON.parse(original.abort).event_id+':ABORT',s=>s.private_material[name].request_id='64'.repeat(32),s=>s.private_material[name].outer_json=original.messages.ready.outer,s=>s.private_material[name].outer_json=original.ready,s=>s.private_material[name].outer_json=w.seal_event(original.ready,JSON.stringify(original.c.order),'01'.padStart(64,'0'),JSON.stringify({nonce:'61'.repeat(32),entropy:'62'.repeat(32),aux:'63'.repeat(32)}),original.now),s=>s.private_material[name].started_at_utc=String(BigInt(original.now)-1n),s=>s.private_material[name].started_at_utc=String(BigInt(original.now)+1n),s=>s.private_material[name].relay_url='ws://relay.example/',s=>s.private_material[name].extra=true,s=>s.runtime[delivery].status='settled',s=>s.runtime[delivery].observed_at_utc=String(BigInt(original.now)+1n),s=>s.runtime[delivery].observed_at_utc=String(BigInt(original.now)-1n),s=>s.runtime[delivery].code='',s=>s.runtime[delivery].extra=true,s=>delete s.private_material[name],s=>s.outbox.find(a=>a.kind==='READY').acknowledged=false];
 for(const change of changes){const d={...original,source:structuredClone(original.source),binding:{...original.binding}};change(d.source);assert.throws(()=>request(d));}
});
test('expired own READY publication is historical metadata and unfinished transport never grants authority or requires a resend',()=>{
 const d=fixture(),old=structuredClone(d.source);d.now=String(BigInt(d.now)+4000n);assert.equal(request(d).body.resolution,'UnreleasedAborted');assert.deepEqual(d.source,old);
 const pending=fixture();delete pending.source.runtime['private_relay_delivery_'+'61'.repeat(32)];pending.source.outbox.find(a=>a.kind==='READY').acknowledged=false;assert.equal(request(pending).body.resolution,'UnreleasedAborted');
});

test('unknown or rejected own READY deliveries remain preserved local claims without acknowledging the outbox',()=>{
 for(const status of ['unknown','rejected']){const d=fixture();d.source.runtime['private_relay_delivery_'+'61'.repeat(32)]={status,code:status==='unknown'?'TransportUnknown':'RateLimited',observed_at_utc:d.now};d.source.outbox.find(a=>a.kind==='READY').acknowledged=false;assert.equal(request(d).body.resolution,'UnreleasedAborted');}
});
