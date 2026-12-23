import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {environment} from '../helpers/browser-funding-runtime.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {electrumEvidence,hash,profileId} from '../helpers/browser-chain.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>assert.equal(typeof wasm.observe_browser_mempool_preimage,'function','native exact-outpoint public preimage observer is required'));
function setup(side='SELL',role='maker',leg='second',options={}){
 const e=environment(side,role,leg),w=e.watcher();let spending=null,afterHint=()=>{},outpointReads=0;
 const hint=()=>{
  const tip=JSON.parse(wasm.verify_browser_chain(JSON.stringify(e.f.legs[leg].profile),JSON.stringify(electrumEvidence(e.f.legs[leg].headers,e.f.now,[])),e.f.now,'30')),agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(e.f.context.order),JSON.stringify(e.f.context.take),JSON.stringify(e.f.context.accept),JSON.stringify(e.f.context.asset_limits),e.f.now)),output={amount_sat:e.f.context.accept.payload.settlement[leg].amount,script_pubkey:agreement[leg].script_pubkey,confirmations:'1',coinbase:false};
  return {source:'core_outpoint_hint',txid:e.f.candidates[leg].final.txid,vout:'0',tip_hash:tip.tip_hash,tip_height:tip.height,tip_mtp:tip.mtp,tip_chainwork:tip.chainwork,node_version:e.f.legs[leg].profile.chain==='bitcoin'?'310100':'290400',mempool_sequence:'1',rbf:'always',chain_utxo:output,mempool_utxo:spending?null:{...output},spend:spending,funds_authorized:false,broadcast_authorized:false};
 };
 e.onQuery((q,name)=>{
  if(q.op!=='electrum_outpoint'||name!==leg||q.txid!==e.f.candidates[leg].final.txid)return;
  const pending=spending?[{txid:spending.txid,wtxid:spending.wtxid,tx_hex:spending.raw_hex}]:[];
  const response=recoveryIndex(wasm,e.f.legs[leg],e.f.now,pending,q);
  if(spending&&++outpointReads%2===0)afterHint();
  return response;
 });
 return {e,w,hint,onHint:h=>afterHint=h,publish(){const value=htlcObservedSpend(wasm,e.f,leg,'redeem',options),bytes=Buffer.from(value.raw,'hex'),wtxid=Buffer.from(createHash('sha256').update(createHash('sha256').update(bytes).digest()).digest()).reverse().toString('hex');spending={txid:value.txid,wtxid,raw_hex:value.raw};},remove(){spending=null;}};
}
test('Electrum mempool knowledge uses the exact frozen contract and survives cold validation without Core',async()=>{
 const x=setup(),stop=new AbortController(),calls=[];
 await x.w.run(async()=>{
  await x.e.stage(x.w);mineFundingObservation(x.e.f,'second');x.publish();
  const f=x.e.f,b=f.legs.second,frozen=x.e.saved().private_material.frozen_funding,funding=f.candidates.second.final;
  const hashes=b.headers.map(hash),source=x.hint(),at=b.transactions.findIndex(row=>row.includes(funding.signed_tx_hex))+1;
  const tip={hash:source.tip_hash,height:source.tip_height,mtp:source.tip_mtp,chainwork:source.tip_chainwork,
   block_time:String(Buffer.from(b.headers.at(-1),'hex').readUInt32LE(68)),observed_at_utc:f.now};
  let corrupt=false,withdrawn=false;
  const reader=new BrowserChainBackend(readerConfig(b),wasm,async(_url,options)=>{
   const q=JSON.parse(options.body);calls.push(q.op);let result;
   if(q.op==='tip')result={chain:'regtest',source:'electrum',blocks:Number(tip.height),bestblockhash:tip.hash};
   else if(q.op==='electrum_positions')result={tip,tip_hash:tip.hash,tip_height:tip.height,
    positions:q.heights.map(height=>({height,block_hash:hashes[Number(height)]}))};
   else if(q.op==='electrum_outpoint'){
    assert.deepEqual([q.txid,q.vout,q.script_pubkey],[funding.txid,'0',source.chain_utxo.script_pubkey]);
    result={format:'regtest-electrum-outpoint-v1',tip,txid:q.txid,vout:q.vout,script_pubkey:q.script_pubkey,available:withdrawn,
     funding:{txid:funding.txid,wtxid:corrupt?'00'.repeat(32):funding.wtxid,tx_hex:funding.signed_tx_hex,
      location:{status:'confirmed',height:String(at),block_hash:hashes[at],confirmations:String(b.tipHeight-at+1)}},
     spender:withdrawn?null:{txid:source.spend.txid,wtxid:source.spend.wtxid,tx_hex:source.spend.raw_hex,location:{status:'mempool'}},
     spend_parent_mtp:null};
   }else assert.fail(`unexpected operation ${q.op}`);
   return Response.json({version:'experimental-1',network:'regtest',profile:profileId(b.profile),result});
  },()=>f.now);
  const snapshot=await reader.getVerifiedSnapshot(),context=JSON.stringify(f.context),actor=f.actor('second');
  let retained;
  const read=()=>reader.getMempoolPreimage(snapshot,context,frozen.request_json,actor,frozen.frozen_at_utc,async record=>{retained=record;});
  const observed=await read();
  assert.deepEqual(observed,retained);
  assert.equal(observed.secret_hex,'07'.repeat(32));
  assert.equal(observed.node_hint.source,'electrum_outpoint_mempool_hint');
  assert.equal(observed.funds_authorized,false);
  corrupt=true;await assert.rejects(read);
  corrupt=false;withdrawn=true;assert.equal(await read(),null);
  assert.deepEqual(JSON.parse(wasm.validate_browser_mempool_preimage(context,frozen.request_json,actor,frozen.frozen_at_utc,JSON.stringify(retained))),observed);
  assert(calls.every(op=>['tip','electrum_positions','electrum_outpoint'].includes(op)));
  stop.abort();
 },stop.signal);
});
test('native mempool preimage fact binds frozen output and source bytes independently of the canonical spending branch',async()=>{
 for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const leg of ['first','second'])for(const options of [{},{sequence:0xfffffffc},{destination:'0014'+'ff'.repeat(20)}]){
  const x=setup(side,role,leg,options),stop=new AbortController();
  await x.w.run(async()=>{await x.e.stage(x.w);mineFundingObservation(x.e.f,leg);x.publish();const frozen=x.e.saved().private_material.frozen_funding,record=JSON.parse(wasm.observe_browser_mempool_preimage(JSON.stringify(x.e.f.context),frozen.request_json,x.e.f.actor(leg),frozen.frozen_at_utc,JSON.stringify(x.hint()),x.e.f.now));assert.equal(record.secret_hex,'07'.repeat(32));assert.equal(record.secret_hash,x.e.f.context.accept.payload.settlement.secret_hash);assert.equal(record.spending_txid,x.hint().spend.txid);assert.equal(record.spending_wtxid,x.hint().spend.wtxid);assert.equal(record.funds_authorized,false);assert.equal(record.secret_exposure_authorized,false);stop.abort();},stop.signal);
 }
});
test('watcher saves mempool preimage before callback and retains it after source disappearance, reorg and cold reopen',async()=>{
 for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const leg of ['first','second']){
  const x=setup(side,role,leg),stop=new AbortController();let round=0,record,base;
  await x.w.run(async()=>{if(++round===1){await x.e.stage(x.w);base=structuredClone(x.e.f.legs[leg]);mineFundingObservation(x.e.f,leg);x.publish();return;}if(round===2){record=x.e.saved().private_material.observed_mempool_preimage;assert(record,'public secret must be saved before callback');assert.equal(record.secret_hex,'07'.repeat(32));assert.equal(x.e.saved().state.secret_exposure_possible,leg==='first');assert.equal(x.e.saved().state.settled,false);x.remove();Object.assign(x.e.f.legs[leg],structuredClone(base));return;}assert.deepEqual(x.e.saved().private_material.observed_mempool_preimage,record);assert.equal(x.e.saved().outbox.at(-1).acknowledged,false);stop.abort();},stop.signal);
  const cold=new AbortController();await x.e.watcher().run(status=>{assert.equal(status.recovery_only,true);assert.deepEqual(x.e.saved().private_material.observed_mempool_preimage,record);cold.abort();},cold.signal);assert.equal(x.e.broadcasts.length,1);
 }
});
test('matching public knowledge never invents settlement and wrong commitment or foreign input is rejected',async()=>{
 const x=setup(),stop=new AbortController();await x.w.run(async()=>{await x.e.stage(x.w);mineFundingObservation(x.e.f,'second');const frozen=x.e.saved().private_material.frozen_funding;
  const observe=hint=>JSON.parse(wasm.observe_browser_mempool_preimage(JSON.stringify(x.e.f.context),frozen.request_json,x.e.f.actor('second'),frozen.frozen_at_utc,JSON.stringify(hint),x.e.f.now));
  assert.equal(observe(x.hint()),null);x.publish();const valid=x.hint();assert(observe(valid));
  const wrong=htlcObservedSpend(wasm,x.e.f,'second','redeem',{secret:Buffer.alloc(32,8)}),bad=structuredClone(valid);bad.spend={txid:wrong.txid,wtxid:Buffer.from(createHash('sha256').update(createHash('sha256').update(Buffer.from(wrong.raw,'hex')).digest()).digest()).reverse().toString('hex'),raw_hex:wrong.raw};assert.equal(observe(bad),null);
  for(const mutate of [h=>h.txid='00'.repeat(32),h=>h.vout='1',h=>h.funds_authorized=true,h=>h.spend.wtxid='00'.repeat(32),h=>h.spend.extra='unknown',h=>delete h.chain_utxo,h=>delete h.mempool_utxo,h=>delete h.spend]){const h=structuredClone(valid);mutate(h);assert.throws(()=>observe(h));}
  assert.equal(x.e.saved().state.settled,false);stop.abort();},stop.signal);
});
test('mempool secret storage failure fences before next callback without a partially learned record',async()=>{
 const x=setup(),stop=new AbortController();let callbacks=0,before;
 await assert.rejects(()=>x.w.run(async()=>{callbacks++;if(callbacks>1){stop.abort();return;}await x.e.stage(x.w);mineFundingObservation(x.e.f,'second');before=x.e.saved();x.publish();x.e.fail(s=>Boolean(s.private_material.observed_mempool_preimage));},stop.signal),/storage revoked/);
 assert.equal(callbacks,1);assert.deepEqual(x.e.saved(),before);assert.equal(x.w.active,false);
});

test('cold mempool knowledge is independently reconstructed before chain I/O and changed records never reach the callback',async()=>{
 const x=setup(),stop=new AbortController();let round=0;
 await x.w.run(async()=>{if(++round===1){await x.e.stage(x.w);mineFundingObservation(x.e.f,'second');x.publish();return;}assert(x.e.saved().private_material.observed_mempool_preimage);stop.abort();},stop.signal);
 const baseline=x.e.saved();
 for(const mutate of [s=>s.private_material.observed_mempool_preimage.secret_hex='08'.repeat(32),s=>s.private_material.observed_mempool_preimage.funding_txid='00'.repeat(32),s=>s.private_material.observed_mempool_preimage.node_hint.outpoint.spender.wtxid='00'.repeat(32),s=>s.private_material.observed_mempool_preimage.extra='unknown',s=>s.private_material.observed_mempool_preimage.funds_authorized=true,s=>s.private_material.observed_mempool_preimage.observed_at_utc='0',s=>s.runtime.public_mempool_preimage_observed=false,s=>delete s.private_material.observed_mempool_preimage]){
  const changed=structuredClone(baseline);mutate(changed);x.e.replace(changed);x.e.calls.length=0;let callback=false;const cold=new AbortController();await assert.rejects(()=>x.e.watcher().run(()=>{callback=true;cold.abort();},cold.signal));assert.equal(callback,false);assert.equal(x.e.calls.length,0);
 }
});

test('a source tip change after the matching raw hint cannot erase public preimage knowledge before the callback',async()=>{
 const x=setup(),stop=new AbortController();let round=0,changed=false;
 await x.w.run(async()=>{if(++round===1){await x.e.stage(x.w);mineFundingObservation(x.e.f,'second');x.publish();x.onHint(()=>{if(!changed){changed=true;mineFundingObservation(x.e.f,'second',{funding:false});}});return;}assert(changed);assert(x.e.saved().private_material.observed_mempool_preimage,'validated public preimage must survive post-read source changes');assert.equal(x.e.saved().private_material.observed_mempool_preimage.secret_hex,'07'.repeat(32));assert.equal(x.e.saved().state.settled,false);assert.equal(x.e.saved().runtime.mempool_preimage_observation_error,'CHAIN_READ_FAILED');stop.abort();},stop.signal);
});

test('cancellation after the knowledge commit preserves its exact record without another callback',async()=>{
 const x=setup(),stop=new AbortController(),commit=x.e.writer.commit;let callbacks=0;
 x.e.writer.commit=async(revision,next)=>{const saved=await commit(revision,next);if(next.private_material.observed_mempool_preimage)stop.abort();return saved;};
 await x.w.run(async()=>{assert.equal(++callbacks,1);await x.e.stage(x.w);mineFundingObservation(x.e.f,'second');x.publish();},stop.signal);
 assert.equal(callbacks,1);assert.equal(x.e.saved().private_material.observed_mempool_preimage.secret_hex,'07'.repeat(32));assert.equal(x.e.saved().state.settled,false);assert.equal(x.e.broadcasts.length,1);
 const cold=new AbortController();await x.e.watcher().run(status=>{assert.equal(status.recovery_only,true);assert.equal(x.e.saved().private_material.observed_mempool_preimage.secret_hex,'07'.repeat(32));cold.abort();},cold.signal);
});

test('duplicate keys in a raw Electrum outpoint reply cannot normalize into public preimage knowledge',async()=>{
 const x=setup(),stop=new AbortController();await x.w.run(async()=>{
  await x.e.stage(x.w);mineFundingObservation(x.e.f,'second');x.publish();
  const source=x.hint(),pending=[{txid:source.spend.txid,wtxid:source.spend.wtxid,tx_hex:source.spend.raw_hex}];
  const b=x.e.f.legs.second;
  const reader=new BrowserChainBackend(readerConfig(b),wasm,async(_url,options)=>{
   const q=JSON.parse(options.body),raw=JSON.stringify(recoveryIndex(wasm,b,x.e.f.now,pending,q));
   const body=q.op==='electrum_outpoint'?raw.replace('"result":','"result":null,"result":'):raw;
   return new Response(body,{headers:{'content-type':'application/json'}});
  },()=>x.e.f.now);
  const snapshot=await reader.getVerifiedSnapshot(),frozen=x.e.saved().private_material.frozen_funding;let consumed=false;
  await assert.rejects(()=>reader.getMempoolPreimage(snapshot,JSON.stringify(x.e.f.context),frozen.request_json,
    x.e.f.actor('second'),frozen.frozen_at_utc,async()=>{consumed=true;}));
  assert.equal(consumed,false);stop.abort();
 },stop.signal);
});
