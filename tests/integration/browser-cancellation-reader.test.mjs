import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {cancellationReviewFixture,cancellationHistoryInputs,cancellationElectrumEnvelope} from '../helpers/cancellation-review.mjs';
import {branchEnvelope,readerConfig} from '../helpers/isolation-reader.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>assert.equal(typeof BrowserChainBackend.prototype.withCancellationReview,'function','compiled cancellation reader required'));
test('cancellation review rejects a legacy chain source before any block or transaction query',async()=>{
 const f=await cancellationReviewFixture(),calls=[];
 const reader=new BrowserChainBackend(readerConfig(f.branch),w,async(_url,options)=>{
  const q=JSON.parse(options.body);calls.push(q.op);
  return Response.json(branchEnvelope(f.branch)(q));
 },()=>f.now);
 await assert.rejects(()=>reader.getVerifiedSnapshot(),/requires Electrum/);
 assert.deepEqual(calls,['tip']);
});
async function setup(side='SELL',initiator='maker',padding=0,config={}){
 const f=await cancellationReviewFixture(side,initiator,padding),calls=[],counts={created:0,freed:0};
 const source=cancellationElectrumEnvelope(f.branch,f.now,f.request.candidate);let hook=async(_q,v)=>v,created=()=>{};
 const native={...w,BrowserCancellationReview:class extends w.BrowserCancellationReview{constructor(...a){super(...a);counts.created++;created();}free(){counts.freed++;super.free();}}};
 const reader=new BrowserChainBackend(readerConfig(f.branch,config),native,async(_url,o)=>{const q=JSON.parse(o.body);calls.push(q);return new Response(JSON.stringify(await hook(q,source(q))),{headers:{'content-type':'application/json'}});},()=>f.now);
 const snapshot=await reader.getVerifiedSnapshot(),location={height:f.inclusion.height,block_hash:f.inclusion.report.transaction.location.block_hash};calls.length=0;
 return {f,reader,snapshot,location,calls,counts,native,onRead:h=>hook=h,onCreated:h=>created=h,read(consume=(_r,s)=>s,signal){return reader.withCancellationReview(this.snapshot,JSON.stringify(f.request),this.location,f.policy,consume,signal);}};
}
test('reader verifies four maker cancellation witnesses and a candidate from a large block through indexed Electrum queries',async()=>{
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){const e=await setup(side,initiator,side==='SELL'?20000:0);let borrowed;const s=await e.read((r,s)=>{borrowed=r;assert(Object.isFrozen(s));assert(Object.isFrozen(s.policy.chain));assert(Object.isFrozen(s.conflicting_inputs));return s;});assert.equal(s.cancel_txid,e.f.request.candidate.txid);assert.equal(s.cancel_block,e.location.block_hash);assert.equal(s.tip_hash,e.snapshot.tip.tip_hash);assert.equal(s.inventory_release_authorized,false);assert.deepEqual(e.counts,{created:1,freed:1});assert.throws(()=>borrowed.summary(e.f.now));assert.equal(e.calls.filter(q=>q.op==='electrum_transaction').length,1);assert(e.calls.every(q=>['tip','electrum_positions','electrum_transaction'].includes(q.op)&&!Object.hasOwn(q,'raw')&&!Object.hasOwn(q,'request')));}
});
test('foreign snapshots and mismatched profile actor or malformed locators fail before endpoint access',async()=>{
 for(const mode of ['snapshot','profile','actor','height','extra']){const e=await setup();if(mode==='snapshot')e.snapshot={...e.snapshot};if(mode==='profile')e.f.request.candidate.chain_profile='00'.repeat(32);if(mode==='actor')e.f.request.local_author_pubkey='00'.repeat(32);if(mode==='height')e.location.height='99999';if(mode==='extra')e.location.extra=true;await assert.rejects(e.read());assert.deepEqual(e.calls,[]);assert.deepEqual(e.counts,{created:0,freed:0});}
});
test('missing or mismatched transaction position and insufficient cancellation policy never invoke the consumer',async()=>{
 for(const mode of ['missing','wrong_block','wrong_locator','corrupt','policy','signature']){const e=await setup();let consumed=0;e.onRead(async(q,v)=>{if(q.op==='electrum_transaction'){if(mode==='missing')v.result=null;if(mode==='wrong_block')v.result.transaction.location.block_hash='00'.repeat(32);if(mode==='corrupt')v.result.transaction.tx_hex+='00';}return v;});if(mode==='wrong_locator')e.location.block_hash='00'.repeat(32);if(mode==='policy')e.f.policy.chain.min_confirmations='2';if(mode==='signature')e.f.request.signatures[0].signature_hex='00';await assert.rejects(e.read(()=>consumed++));assert.equal(consumed,0);assert.equal(e.counts.created,e.counts.freed);if(mode==='wrong_locator')assert(!e.calls.some(q=>q.op==='electrum_transaction'));}
});
test('tip changes during inclusion or after the consumer discard the read and release the native handle',async()=>{
 for(const mode of ['transaction','callback','source']){const e=await setup();let changed=false,consumed=0;e.onRead(async(q,v)=>{if(q.op==='electrum_transaction'&&mode==='transaction')changed=true;if(q.op==='tip'&&changed){if(mode==='source')delete v.result.source;else v.result.bestblockhash='00'.repeat(32);}return v;});await assert.rejects(e.read(()=>{consumed++;if(mode!=='transaction')changed=true;}));assert.equal(consumed,mode==='transaction'?0:1);assert.equal(e.counts.created,e.counts.freed);}
});
test('consumer failure or cancellation including a never-settling consumer frees one borrowed handle',async()=>{
 for(const mode of ['throw','abort','pending']){const e=await setup(),stop=new AbortController();await assert.rejects(e.read(()=>{if(mode==='throw')throw Error('declined');stop.abort();if(mode==='pending')return new Promise(()=>{});},stop.signal));assert.deepEqual(e.counts,{created:1,freed:1});}
});
test('immutable captured policy locator and constructor survive caller mutation while UTC rewind still rejects',async()=>{
 for(const mode of ['mutation','rewind']){const e=await setup(),original=structuredClone(e.f.policy),location={...e.location};e.onRead(async(q,v)=>{if(q.op==='electrum_transaction'){if(mode==='mutation'){e.f.policy.chain.min_confirmations='999';e.location.block_hash='00'.repeat(32);e.native.BrowserCancellationReview=class{constructor(){throw Error('replaced constructor');}};}else e.f.now=String(BigInt(e.f.now)-1n);}return v;});if(mode==='mutation'){const s=await e.read();assert.deepEqual(s.policy,original);assert.equal(s.cancel_block,location.block_hash);}else await assert.rejects(e.read());assert.equal(e.counts.created,e.counts.freed);}
});
test('constructor-time expiry or cancellation and forged native summary cannot escape into a consumer',async()=>{
 for(const mode of ['expiry','cancel','summary']){const e=await setup(),stop=new AbortController();let consumed=0;if(mode==='summary'){const Native=e.native.BrowserCancellationReview;e.native.BrowserCancellationReview=class extends Native{summary(at){return JSON.stringify({...JSON.parse(super.summary(at)),inventory_release_authorized:true});}};}else e.onCreated(()=>{if(mode==='expiry')e.f.now=String(BigInt(e.f.now)+31n);else stop.abort();});await assert.rejects(e.read(()=>consumed++,stop.signal));assert.equal(consumed,0);assert.deepEqual(e.counts,{created:1,freed:1});}
});
test('one bounded cancellation scope rejects uncooperative fetch or consumer without waiting for their promises',async()=>{
 for(const mode of ['fetch','consumer']){const e=await setup('SELL','maker',0,{timeout_ms:1000}),stop=new AbortController();if(mode==='fetch')e.onRead(async (q,v)=>{if(q.op==='electrum_transaction'){queueMicrotask(()=>stop.abort());return new Promise(()=>{});}return v;});const started=performance.now();await assert.rejects(e.read(()=>new Promise(()=>{}),mode==='fetch'?stop.signal:undefined));assert(performance.now()-started<5000);assert.deepEqual(e.counts,mode==='fetch'?{created:0,freed:0}:{created:1,freed:1});}
});

test('reader collects Native historical conflict proofs and binds them before the borrowed consumer',async()=>{
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){const e=await setup(side,initiator),d=cancellationHistoryInputs(e.f);const s=await e.reader.withCancellationReview(e.snapshot,JSON.stringify(e.f.request),e.location,e.f.policy,(_r,s)=>s,undefined,d.history);assert.equal(s.reorg_history,'verified_supplied_recorded_paths');assert.equal(s.verified_reorg_floor,'0');assert.equal(s.history_scope,'supplied_records_only');assert.match(s.recorded_history_digest,/^[0-9a-f]{64}$/);assert.equal(s.inventory_release_authorized,false);assert.deepEqual(e.counts,{created:1,freed:1});}
});
test('historical uncertainty forged work or a nonconflicting anchor cannot enter the cancellation consumer',async()=>{
 for(const mode of ['fault','unanchored','depth','work','txid']){const e=await setup(),d=cancellationHistoryInputs(e.f);if(mode==='fault')d.history.observation_fault=true;if(mode==='unanchored')d.history.unanchored_spend_count='1';if(mode==='depth')d.history.prior_reorg_depth='1';if(mode==='work')d.history.anchors[0].tip.tip_chainwork='00'.repeat(32);if(mode==='txid')d.history.anchors[0].spending_txid='00'.repeat(32);let called=0;await assert.rejects(e.reader.withCancellationReview(e.snapshot,JSON.stringify(e.f.request),e.location,e.f.policy,()=>called++,undefined,d.history));assert.equal(called,0);assert.deepEqual(e.counts,{created:1,freed:1});}
});
test('history is captured before I/O and immutable review cannot renew when the consumer advances past expiry',async()=>{
 for(const mode of ['mutation','expiry']){const e=await setup(),d=cancellationHistoryInputs(e.f);e.onRead(async(q,v)=>{if(q.op==='electrum_transaction'&&mode==='mutation'){d.history.observation_fault=true;d.history.anchors=[];}return v;});const read=e.reader.withCancellationReview(e.snapshot,JSON.stringify(e.f.request),e.location,e.f.policy,(_r,s)=>{if(mode==='expiry')e.f.now=String(BigInt(e.f.now)+31n);return s;},undefined,d.history);if(mode==='expiry')await assert.rejects(read);else assert.equal((await read).verified_reorg_floor,'0');assert.deepEqual(e.counts,{created:1,freed:1});}
});
