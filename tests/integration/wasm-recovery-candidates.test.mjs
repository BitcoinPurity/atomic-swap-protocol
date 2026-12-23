import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {scanFixture} from '../helpers/outpoint-scan.mjs';
import {hash,profileId} from '../helpers/browser-chain.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const raw='0200000001'+'22'.repeat(32)+'0000000000fdffffff01e803000000000000015100000000';
const candidate=(raw,kind='BROADCAST_FUNDING')=>({action_id:({BROADCAST_FUNDING:'funding',BROADCAST_CANCEL:'cancel',BROADCAST_CPFP:'cpfp',BROADCAST_REFUND:'refund',BROADCAST_REDEEM:'redeem',BROADCAST_SECOND_REDEEM:'second-redeem'})[kind]+':'+hash(raw),kind,txid:hash(raw),raw_hex:raw});
function evidence(f){
 const {tip,positions}=f.indexedEnvelope({op:'electrum_positions',expected_tip_hash:f.hashes[4],heights:['1','2','4']}).result;
 return {headers:[],observed_at_utc:f.now,electrum:{tip,positions}};
}
function start(f,items,request,source=evidence(f)){
 return new w.BrowserRecoveryCandidateScan(JSON.stringify(f.profile),JSON.stringify(source),f.now,'30',request??JSON.stringify({start_height:'1',candidates:items}));
}
function observation(scan,f,c,state){
 const scope=JSON.parse(scan.indexed_requests()).find(row=>row.txid===c.txid);
 const location=state==='confirmed'
  ?{status:'confirmed',height:'2',block_hash:f.hashes[2],confirmations:'3'}
  :{status:'mempool'};
 const transaction=state==='not_observed'?null:{txid:c.txid,wtxid:hash(c.raw_hex),tx_hex:c.raw_hex,location};
 return {...scope,format:'regtest-electrum-script-transaction-v1',tip:evidence(f).electrum.tip,transaction};
}
const observe=(scan,f,c,state)=>scan.observe_indexed(JSON.stringify(observation(scan,f,c,state)));
test('retired raw block recovery scan is absent from the WASM interface',()=>{
 const f=scanFixture();
 assert.equal(w.BrowserRecoveryCandidateScan.prototype.advance,undefined);
 assert.throws(()=>start(f,[candidate(raw)],undefined,f.proof));
});
test('candidate scan binds every retained candidate to exact confirmed, pool or unobserved bytes',()=>{
 const f=scanFixture(),items=[candidate(f.transaction),candidate(raw,'BROADCAST_REFUND')],s=start(f,items);
 try{
  assert.throws(()=>s.finish(f.now));assert.throws(()=>s.observe_mempool(hash(raw),hash(raw),raw));observe(s,f,items[0],'confirmed');assert.throws(()=>s.finish(f.now));observe(s,f,items[1],'mempool');s.observe_mempool(hash(raw),hash(raw),raw);
  const r=JSON.parse(s.finish(f.now));assert.equal(r.profile,profileId(f.profile));
  assert.equal(r.candidates.length,2);assert.equal(r.candidates[0].status.state,'confirmed');assert.equal(r.candidates[0].status.block_hash,f.hashes[2]);assert.equal(r.candidates[0].status.confirmations,'3');
  assert.deepEqual(r.candidates[1].status,{state:'local_mempool_hint'});assert.equal(r.candidates[1].wtxid,hash(raw));
  for(const [i,c] of items.entries()){
   const tag=createHash('sha256').update('Purity/LocalRecoveryCandidate/v1').digest();
   const h=createHash('sha256').update(Buffer.concat([tag,tag,Buffer.from(canonicalize({type:c.kind,txid:c.txid,raw_hex:c.raw_hex}))])).digest('hex');
   assert.equal(r.candidates[i].candidate_digest,h);assert.equal(r.candidates[i].action_id,c.action_id);
   assert(!Object.hasOwn(r.candidates[i],'raw_hex'));
  }
  for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'])assert.equal(r[k],false);
 }finally{s.free();}
});
test('unobserved requires an explicit Electrum reply for the scoped candidate',()=>{
 const f=scanFixture(),c=candidate(raw),s=start(f,[c]);try{assert.throws(()=>s.finish(f.now));observe(s,f,c,'not_observed');assert.throws(()=>s.observe_mempool(c.txid,c.txid,c.raw_hex));const r=JSON.parse(s.finish(f.now));assert.deepEqual(r.candidates[0].status,{state:'not_observed'});assert.equal(r.start_height,'1');assert.equal(r.utxo_status,'unknown');assert.equal(r.recovery_reactivated,false);}finally{s.free();}
});
test('unknown kinds, ambiguous IDs, wrong bytes, duplicate or oversized candidate sets reject',()=>{
 const f=scanFixture(),c=candidate(raw);
 const requests=[{start_height:'0',candidates:[c]},{start_height:'01',candidates:[c]},{start_height:'5',candidates:[c]},{start_height:'1',candidates:[{...c,kind:'OTHER'}]},{start_height:'1',candidates:[{...c,action_id:'refund:'+c.txid}]},{start_height:'1',candidates:[{...c,txid:'11'.repeat(32)}]},{start_height:'1',candidates:[{...c,raw_hex:raw+'00'}]},{start_height:'1',candidates:[{...c,raw_hex:raw.toUpperCase()}]},{start_height:'1',candidates:[{...c,extra:'1'}]},{start_height:'1',candidates:[c,c]},{start_height:'1',candidates:Array(1025).fill(c)}];
 for(const r of requests)assert.throws(()=>start(f,[],JSON.stringify(r)));
 assert.throws(()=>start(f,[],JSON.stringify({start_height:'1',candidates:[c]}).replace('"kind":','"kind":"BROADCAST_CANCEL","kind":')));
 assert.throws(()=>start(f,[],' '.repeat(1_048_577)));
});
test('invalid positions never record a candidate and stale observations never finish',()=>{
 const f=scanFixture(),c=candidate(f.transaction),s=start(f,[c]);try{
  const reply=observation(s,f,c,'confirmed');
  for(const change of [
   v=>v.tip.hash=f.hashes[3],
   v=>v.transaction.location.confirmations='4',
   v=>v.transaction.location.block_hash=f.hashes[1],
   v=>v.script_pubkey='51',
   v=>delete v.transaction,
  ]){
   const invalid=structuredClone(reply);change(invalid);
   assert.throws(()=>s.observe_indexed(JSON.stringify(invalid)));
   assert.throws(()=>s.finish(f.now));
  }
  observe(s,f,c,'confirmed');
  assert.throws(()=>observe(s,f,c,'confirmed'));
  assert.throws(()=>s.finish(String(BigInt(f.now)+31n)));
  assert.equal(JSON.parse(s.finish(f.now)).candidates[0].status.state,'confirmed');
 }finally{s.free();}
});
test('observed bytes and witness identities must equal the exact candidate',()=>{
 const f=scanFixture(),c=candidate(raw),s=start(f,[c]);try{
  const reply=observation(s,f,c,'mempool'),changed=raw.slice(0,8)+'0001'+raw.slice(8,-8)+'010101'+raw.slice(-8);
  for(const [wtxid,tx_hex] of [['11'.repeat(32),raw],[hash(changed),changed],[hash(raw),raw+'00']]){
   assert.throws(()=>s.observe_indexed(JSON.stringify({...reply,transaction:{...reply.transaction,wtxid,tx_hex}})));
  }
  assert.throws(()=>s.finish(f.now));
  observe(s,f,c,'mempool');
  for(const args of [[hash(raw),'11'.repeat(32),raw],[hash(raw),hash(changed),changed],[hash(raw),hash(raw),raw+'00']]){
   assert.throws(()=>s.observe_mempool(...args));
  }
  assert.equal(JSON.parse(s.finish(f.now)).pool_transactions_supplied,'0');
  s.observe_mempool(hash(raw),hash(raw),raw);
  assert.equal(JSON.parse(s.finish(f.now)).pool_transactions_supplied,'1');
  assert.throws(()=>s.observe_mempool(hash(raw),hash(raw),raw));
 }finally{s.free();}
});
test('confirmed candidate cannot simultaneously be reported in the local mempool',()=>{
 const f=scanFixture(),c=candidate(f.transaction),s=start(f,[c]);try{observe(s,f,c,'confirmed');assert.throws(()=>s.observe_mempool(hash(f.transaction),hash(f.transaction),f.transaction));assert.equal(JSON.parse(s.finish(f.now)).candidates[0].status.state,'confirmed');}finally{s.free();}
});
test('all supported action prefixes work and original candidate order is retained',()=>{
 const f=scanFixture(),kinds=['BROADCAST_SECOND_REDEEM','BROADCAST_REDEEM','BROADCAST_REFUND','BROADCAST_CPFP','BROADCAST_CANCEL','BROADCAST_FUNDING'];
 const items=kinds.map((k,i)=>candidate(raw.slice(0,-8)+i.toString(16).padStart(8,'0'),k)),s=start(f,items);try{for(const c of items)observe(s,f,c,'not_observed');assert.deepEqual(JSON.parse(s.finish(f.now)).candidates.map(c=>c.kind),kinds);}finally{s.free();}
});
