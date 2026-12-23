import test from 'node:test';
import assert from 'node:assert/strict';
import {unreleasedFixture,unreleasedWasm as w} from '../helpers/unreleased-inventory.mjs';
import {recoveryProof,invalidRecoveryProofs} from '../helpers/recovery-keys.mjs';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
function request(d){return JSON.parse(w.browser_unreleased_inventory_resolution_request(JSON.stringify(d.source),d.ledger,JSON.stringify(d.binding),d.now));}
function signed(d){const r=request(d);r.record.key_proof=recoveryProof(r.body.keys,r.context);return r.record;}
test('Native pre-READY unreleased request and exact signed preparation release reservation only in four maker roles',()=>{
 assert.equal(typeof w.browser_unreleased_inventory_resolution_request,'function');assert.equal(typeof w.prepare_browser_unreleased_inventory_resolution,'function');
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){
  const d=unreleasedFixture(side,party),r=signed(d),p=JSON.parse(w.prepare_browser_unreleased_inventory_resolution(JSON.stringify(d.source),d.ledger,JSON.stringify(r),d.now)),l=JSON.parse(p.ledger_json);
  assert.equal(r.body.resolution,'UnreleasedAborted');assert.equal(r.context,recoveryDigest('Purity/BrowserInventoryResolution/v1',r.body));assert.equal(r.body.review.abort_event_id,JSON.parse(d.abort).event_id);assert.equal(l.remaining_amount,JSON.parse(d.ledger).remaining_amount);assert.equal(l.reserved_amount,'0');assert.equal(w.validate_browser_order_ledger(p.ledger_json,d.now),p.ledger_json);assert.equal(p.inventory_release_authorized,false);assert.equal(JSON.stringify(r).includes('secret_hex'),false);
 }
});
test('Native unreleased source and proof checks reject every money, READY, context or predecessor ambiguity',()=>{
 const d=unreleasedFixture(),before=structuredClone(d.source),r=signed(d);
 for(const change of [x=>x.state.ready_sent=true,x=>x.state.funding_released=true,x=>x.runtime.local_ready_json=d.ready,x=>x.private_material.frozen_funding={},x=>delete x.private_material.terminal_controls,x=>x.private_material.terminal_controls.ABORT.source_revision='2',x=>x.private_material.local_author_pubkey=d.c.take.author_pubkey,x=>x.outbox.push({action_id:'fake',kind:'BROADCAST_FUNDING',payload:{},acknowledged:false})]){const s=structuredClone(d.source);change(s);assert.throws(()=>w.browser_unreleased_inventory_resolution_request(JSON.stringify(s),d.ledger,JSON.stringify(d.binding),d.now));}
 for(const key of ['state_digest','source_digest'])assert.throws(()=>w.browser_unreleased_inventory_resolution_request(JSON.stringify(d.source),d.ledger,JSON.stringify({...d.binding,[key]:'cd'.repeat(32)}),d.now));
 for(const proof of invalidRecoveryProofs(r.body.keys,r.key_proof)){const altered={...r,key_proof:proof};assert.throws(()=>w.prepare_browser_unreleased_inventory_resolution(JSON.stringify(d.source),d.ledger,JSON.stringify(altered),d.now));}
 const stale=structuredClone(d.source);stale.private_material.terminal_controls.ABORT.prepared_at_utc=String(BigInt(d.now)+1n);assert.throws(()=>w.prepare_browser_unreleased_inventory_resolution(JSON.stringify(stale),d.ledger,JSON.stringify(r),d.now));assert.deepEqual(d.source,before);
});
test('read-only unreleased approval binds exact readers and independent three-key/boolean consent without persistence',async()=>{
 const {prepareBrowserUnreleasedInventoryApprovalSession}=await import('../../web/dist/unreleased-inventory.js'),d=unreleasedFixture(),before=structuredClone(d.source),writer={epoch:'1',check(){},read:async()=>({revision:'2',snapshot:structuredClone(d.source)})},order={read:async()=>({ledger_json:d.ledger,revision:'1',recovery_only:false,funds_authorized:false,outbox:[],transport:[]})};
 const p=await prepareBrowserUnreleasedInventoryApprovalSession(writer,order,w,{mode:'UnreleasedAborted',clock:()=>d.now,proof_provider:r=>JSON.stringify(recoveryProof(r.keys,r.context)),approve:()=>true});
 try{assert.equal(p.evidence.record.body.resolution,'UnreleasedAborted');assert.equal(p.evidence.inventory_release_authorized,false);assert.equal(JSON.parse(p.ledger_json).reserved_amount,'0');assert.equal(await p.revalidate(),p.ledger_json);assert.deepEqual(d.source,before);}finally{p.close();}
});
test('historical local ABORT remains usable for cleanup without leaking stored secret material or renewing signed controls',()=>{
 const d=unreleasedFixture();d.source.private_material.local_secret={secret_hex:'cd'.repeat(32),secret_hash:d.c.accept.payload.settlement.secret_hash};d.binding.state_digest=recoveryDigest('Purity/LocalRecoveryState/v1',d.source);d.binding.source_digest=recoveryDigest('Purity/BrowserUnreleasedInventorySource/v1',d.source);d.now=String(BigInt(d.now)+4000n);
 const r=signed(d),p=JSON.parse(w.prepare_browser_unreleased_inventory_resolution(JSON.stringify(d.source),d.ledger,JSON.stringify(r),d.now));assert.equal(JSON.parse(p.ledger_json).reserved_amount,'0');assert.equal(JSON.stringify(r).includes('secret_hex'),false);assert.equal(JSON.stringify(r).includes('cd'.repeat(32)),false);assert.equal(r.body.review.abort_json,d.abort);
});
test('unreleased approval rejects stale readers, cancellation, clock shifts, cold orders and unchecked consent',async()=>{
 const {prepareBrowserUnreleasedInventoryApprovalSession}=await import('../../web/dist/unreleased-inventory.js');
 for(const mode of ['order','swap','epoch','clock','rewind','cancel','cold_order','proof','nonboolean','deny']){
  const d=unreleasedFixture();let now=d.now,orderRevision='1',revision='2',cold=mode==='cold_order',approved=false;const stop=new AbortController(),writer={epoch:'1',check(){},read:async()=>({revision,snapshot:structuredClone(d.source)})},order={read:async()=>({ledger_json:d.ledger,revision:orderRevision,recovery_only:cold,funds_authorized:false,outbox:[],transport:[]})};
  const options={mode:'UnreleasedAborted',signal:stop.signal,clock:()=>now,proof_provider:r=>{if(mode==='order')orderRevision='2';if(mode==='swap')revision='3';if(mode==='epoch')writer.epoch='2';if(mode==='clock')now=String(BigInt(now)+31n);if(mode==='rewind')now=String(BigInt(now)-1n);if(mode==='cancel')stop.abort();return mode==='proof'?'{}':JSON.stringify(recoveryProof(r.keys,r.context));},approve:()=>{approved=true;return mode==='nonboolean'?'yes':mode!=='deny';}};
  const promise=prepareBrowserUnreleasedInventoryApprovalSession(writer,order,w,options);if(mode==='deny')assert.equal(await promise,null);else await assert.rejects(promise);if(['cold_order','proof','order','swap','epoch','clock','rewind','cancel'].includes(mode))assert.equal(approved,false);assert.equal(JSON.parse(d.ledger).reserved_amount,'100000000');
 }
});
test('the actual newly created browser draft may have source revision zero while approval and epoch counters remain positive',()=>{
 const d=unreleasedFixture();d.source.private_material.recovery_origin.source_revision='0';d.source.private_material.terminal_controls.ABORT.source_revision='0';d.binding.swap_revision='1';d.binding.state_digest=recoveryDigest('Purity/LocalRecoveryState/v1',d.source);d.binding.source_digest=recoveryDigest('Purity/BrowserUnreleasedInventorySource/v1',d.source);
 const r=signed(d),p=JSON.parse(w.prepare_browser_unreleased_inventory_resolution(JSON.stringify(d.source),d.ledger,JSON.stringify(r),d.now));assert.equal(JSON.parse(p.ledger_json).reserved_amount,'0');
 for(const key of ['swap_revision','writer_epoch'])assert.throws(()=>w.browser_unreleased_inventory_resolution_request(JSON.stringify(d.source),d.ledger,JSON.stringify({...d.binding,[key]:'0'}),d.now));
 const bad=structuredClone(d.source);bad.private_material.recovery_origin.source_epoch='0';assert.throws(()=>w.browser_unreleased_inventory_resolution_request(JSON.stringify(bad),d.ledger,JSON.stringify(d.binding),d.now));
});
test('Native post-READY unreleased maker source preserves READY duty and releases reservation in four roles',async()=>{
 const {postReadyUnreleasedFixture}=await import('../helpers/unreleased-inventory.mjs');
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker']){
  const d=postReadyUnreleasedFixture(side,party),before=structuredClone(d.source),r=signed(d),p=JSON.parse(w.prepare_browser_unreleased_inventory_resolution(JSON.stringify(d.source),d.ledger,JSON.stringify(r),d.now));
  assert.equal(r.body.review.format,'purity-browser-post-ready-unreleased-inventory-review-v1');assert.equal(r.body.review.ready_json,d.ready);assert.equal(JSON.parse(p.ledger_json).reserved_amount,'0');assert.equal(JSON.parse(p.ledger_json).remaining_amount,'100000000');assert.equal(w.validate_browser_order_ledger(p.ledger_json,d.now),p.ledger_json);assert.equal(p.inventory_release_authorized,false);assert.deepEqual(d.source,before);
 }
});
test('Native post-READY unreleased rejects funding, script hits, uncertain watch and changed signed READY',async()=>{
 const {postReadyUnreleasedFixture}=await import('../helpers/unreleased-inventory.mjs'),d=postReadyUnreleasedFixture(),own=d.source.state.role==='Initiator'?'first':'second';
 for(const change of [s=>s.private_material.frozen_funding={},s=>s.state.funding_released=true,s=>s.state.secret_exposure_possible=true,s=>s.runtime.watch.legs[own].known_outputs=[{}],s=>s.runtime.watch.legs[own].known_spends=[{}],s=>s.runtime.watch.legs.first.reorg_seen=true,s=>s.runtime.watch.legs.second.error='CHAIN_READ_FAILED',s=>s.runtime.local_ready_json=d.peer_ready,s=>s.runtime.watch.legs.first.script_pubkey='00',s=>s.runtime.watch_pause_causes.push({reason:'CHAIN_REORG',leg:'first',round:'0',observed_at_utc:d.now,tip_hash:null}),s=>s.outbox.push({action_id:'funding',kind:'BROADCAST_FUNDING',payload:{},acknowledged:false})]){
  const x=structuredClone(d.source);change(x);const b={...d.binding,state_digest:recoveryDigest('Purity/LocalRecoveryState/v1',x),source_digest:recoveryDigest('Purity/BrowserUnreleasedInventorySource/v1',x)};assert.throws(()=>w.browser_unreleased_inventory_resolution_request(JSON.stringify(x),d.ledger,JSON.stringify(b),d.now));
 }
});

test('post-READY inventory requires the saved observation birthday to equal the signed own READY anchor',async()=>{
 const {postReadyUnreleasedFixture}=await import('../helpers/unreleased-inventory.mjs');
 for(const value of [null,'ac'.repeat(32)]){const d=postReadyUnreleasedFixture();d.source.runtime.watch.legs.first.birthday_block_hash=value;d.binding.state_digest=recoveryDigest('Purity/LocalRecoveryState/v1',d.source);d.binding.source_digest=recoveryDigest('Purity/BrowserUnreleasedInventorySource/v1',d.source);assert.throws(()=>request(d));}
});
test('post-READY unreleased retains peer READY and peer-leg observations without treating peer state as own funding',async()=>{
 const {postReadyUnreleasedFixture}=await import('../helpers/unreleased-inventory.mjs');
 for(const party of ['maker','taker']){
  const d=postReadyUnreleasedFixture('SELL',party),peer=d.source.state.role==='Initiator'?'second':'first';
  d.source.state.peer_ready=true;d.source.runtime.control.state.peer_ready=true;d.source.runtime.peer_ready_json=d.peer_ready;
  d.source.runtime.watch.legs[peer].known_outputs.push({txid:'ac'.repeat(32),vout:'0',amount_sat:'1234',script_pubkey:d.source.runtime.watch.legs[peer].script_pubkey,creation_height:'1',creation_block_hash:'bc'.repeat(32),is_coinbase:false});
  d.binding.state_digest=recoveryDigest('Purity/LocalRecoveryState/v1',d.source);d.binding.source_digest=recoveryDigest('Purity/BrowserUnreleasedInventorySource/v1',d.source);const before=structuredClone(d.source),r=signed(d),p=JSON.parse(w.prepare_browser_unreleased_inventory_resolution(JSON.stringify(d.source),d.ledger,JSON.stringify(r),d.now));assert.equal(JSON.parse(p.ledger_json).reserved_amount,'0');assert.deepEqual(d.source,before);assert.equal(p.funds_authorized,false);
 }
});
test('post-READY source cannot include a peer READY created after its own durable local ABORT',async()=>{
 const {postReadyUnreleasedFixture}=await import('../helpers/unreleased-inventory.mjs'),{signRiskEvent}=await import('../helpers/reveal-risk.mjs'),d=postReadyUnreleasedFixture();
 const late=signRiskEvent(JSON.parse(d.peer_ready),e=>{e.created_at=String(BigInt(d.now)+1n);},2);d.source.state.peer_ready=true;d.source.runtime.control.state.peer_ready=true;d.source.runtime.peer_ready_json=JSON.stringify(late);d.binding.state_digest=recoveryDigest('Purity/LocalRecoveryState/v1',d.source);d.binding.source_digest=recoveryDigest('Purity/BrowserUnreleasedInventorySource/v1',d.source);assert.throws(()=>request(d));
});
test('post-READY own ABORT mentioning a local-leg transaction contradicts never-created funding source',async()=>{
 const {postReadyUnreleasedFixture}=await import('../helpers/unreleased-inventory.mjs'),{signRiskEvent}=await import('../helpers/reveal-risk.mjs');
 for(const party of ['maker','taker']){
  const d=postReadyUnreleasedFixture('SELL',party),own=d.source.state.role==='Initiator'?'first':'second',abort=signRiskEvent(JSON.parse(d.abort),e=>e.payload.known_transactions=[{leg:own,txid:'ab'.repeat(32),kind:'funding'}],1),raw=JSON.stringify(abort);d.source.private_material.terminal_controls.ABORT.inner_event_json=raw;d.source.outbox.at(-1).payload.inner_event_json=raw;d.source.outbox.at(-1).action_id=abort.event_id+':ABORT';d.binding.state_digest=recoveryDigest('Purity/LocalRecoveryState/v1',d.source);d.binding.source_digest=recoveryDigest('Purity/BrowserUnreleasedInventorySource/v1',d.source);assert.throws(()=>request(d));
 }
});
