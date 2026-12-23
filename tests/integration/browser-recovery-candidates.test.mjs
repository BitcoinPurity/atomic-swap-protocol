import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {config,hash} from '../helpers/browser-chain.mjs';
import {scanFixture} from '../helpers/outpoint-scan.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const script='0014'+'11'.repeat(20),raw='0200000001'+'22'.repeat(32)+'0000000000fdffffff01e80300000000000016'+script+'00000000',id=hash(raw);
const candidate=(raw,kind='BROADCAST_FUNDING')=>({action_id:(kind==='BROADCAST_FUNDING'?'funding':'refund')+':'+hash(raw),kind,txid:hash(raw),raw_hex:raw});
test('Electrum recovery reads only the signed contract script and related confirmed and pending transactions',async()=>{
 const f=scanFixture(),calls=[];
 const tip={hash:f.hashes[4],height:'4',chainwork:'a'.padStart(64,'0'),mtp:'1296689802',
  block_time:'1296691002',observed_at_utc:f.now};
 const pending=f.transaction.replace('e803000000000000','8403000000000000'),pendingId=hash(pending);
 let rows=[{txid:pendingId,wtxid:pendingId,tx_hex:pending,location:{status:'mempool'}}];
 const reader=new BrowserChainBackend(config(),w,async(_url,options)=>{
  const query=JSON.parse(options.body);calls.push(query);
  assert(!('raw' in query)&&!('raw_hex' in query));
  let result;
  if(query.op==='tip')result={chain:'regtest',source:'electrum',blocks:4,bestblockhash:tip.hash};
  else if(query.op==='electrum_positions')result={tip,tip_hash:tip.hash,tip_height:tip.height,
   positions:query.heights.map(height=>({height,block_hash:f.hashes[Number(height)]}))};
  else if(query.op==='electrum_script_history'){
   assert.equal(query.script_pubkey,script);assert.equal(query.expected_tip_hash,tip.hash);
   result={format:'regtest-electrum-script-history-v1',tip,script_pubkey:script,from_height:'1',next_height:'5',
    transactions:[{txid:f.request.txid,tx_hex:f.transaction,height:'2',block_hash:f.hashes[2]}]};
  }else if(query.op==='electrum_script_mempool'){
   assert.equal(query.script_pubkey,script);assert.equal(query.expected_tip_hash,tip.hash);
   result={format:'regtest-electrum-script-mempool-v1',tip,script_pubkey:script,transactions:rows};
  }else if(query.op==='electrum_script_transaction'){
   assert.equal(query.script_pubkey,script);assert.equal(query.expected_tip_hash,tip.hash);
   const transaction=query.txid===f.request.txid?{txid:f.request.txid,wtxid:f.request.txid,tx_hex:f.transaction,
    location:{status:'confirmed',height:'2',block_hash:f.hashes[2],confirmations:'3'}}:rows.find(row=>row.txid===query.txid)??null;
   result={format:'regtest-electrum-script-transaction-v1',tip,script_pubkey:script,txid:query.txid,transaction};
  }else assert.fail(`unexpected recovery query ${query.op}`);
  return Response.json({version:'experimental-1',network:'regtest',profile:config().expected_profile_id,result});
 },()=>f.now);
 const snapshot=await reader.getVerifiedSnapshot();
 const result=await reader.getRecoveryScriptObservation(snapshot,script,'1');
 assert.equal(result.confirmed.source,'electrum');
 assert.equal(result.confirmed.matches[0].txid,f.request.txid);
 assert.equal(result.mempool.pool.source,'electrum_script_mempool');
 assert.equal(result.mempool_matches[0].txid,pendingId);
 assert.equal(result.recovery_reactivated,false);
 const candidates=[candidate(f.transaction),candidate(pending,'BROADCAST_REFUND'),candidate(f.transaction.replace('e803','0804'))];
 const recovery=await reader.getRecoveryCandidateObservation(snapshot,script,'1',candidates);
 assert.deepEqual(recovery.candidate_scan.candidates.map(entry=>entry.status.state),['confirmed','local_mempool_hint','not_observed']);
 assert.equal(recovery.candidate_scan.pool_transactions_supplied,'1');
 assert.equal(recovery.candidate_scan.funds_authorized,false);
 await assert.rejects(()=>reader.getRecoveryCandidateObservation(snapshot,script,'1',[{...candidates[0],txid:'11'.repeat(32)}]));
 rows=[{...rows[0],wtxid:'00'.repeat(32)}];
 await assert.rejects(()=>reader.getRecoveryScriptObservation(snapshot,script,'1'));
 await assert.rejects(()=>reader.getRecoveryCandidateObservation(snapshot,script,'1',candidates));
 assert(calls.every(q=>['tip','electrum_positions','electrum_script_history','electrum_script_mempool','electrum_script_transaction'].includes(q.op)));
});

async function setup(transform=e=>e,items){
 const f=scanFixture(),calls=[];let created=0,freed=0;
 const branch={profile:f.profile,headers:f.proof.headers,transactions:[[],[null,f.transaction]]};
 const verifier={...w,BrowserRecoveryCandidateScan:class{
  constructor(...a){created++;this.scan=new w.BrowserRecoveryCandidateScan(...a);}
  indexed_requests(){return this.scan.indexed_requests();}
  observe_indexed(...a){this.scan.observe_indexed(...a);}
  observe_mempool(...a){this.scan.observe_mempool(...a);}
  finish(...a){return this.scan.finish(...a);}
  free(){freed++;this.scan.free();}
 }};
 const fetcher=async(_u,o)=>{
  const q=JSON.parse(o.body);calls.push(q);
  return Response.json(transform(recoveryIndex(w,branch,f.now,[{txid:id,wtxid:id,tx_hex:raw}],q),q,calls));
 };
 const backend=new BrowserChainBackend(config(),verifier,fetcher,()=>f.now),snapshot=await backend.getVerifiedSnapshot();
 calls.length=0;
 return {f,backend,snapshot,calls,items:items??[candidate(f.transaction),candidate(raw,'BROADCAST_REFUND')],counts:()=>({created,freed})};
}
test('browser reconciles every supplied candidate in the same confirmed-script and script mempool window',async()=>{
 const s=await setup(),r=await s.backend.getRecoveryCandidateObservation(s.snapshot,script,'1',s.items);
 assert.equal(r.format,'purity-browser-recovery-candidate-observation-v1');assert.equal(r.candidate_scan.candidates[0].status.state,'confirmed');assert.equal(r.candidate_scan.candidates[1].status.state,'local_mempool_hint');
 assert.equal(r.candidate_scan.pool_transactions_supplied,'1');assert.equal(r.script.confirmed.matches[0].txid,s.f.request.txid);assert.equal(r.recovery_reactivated,false);
 for(const x of [r,r.script,r.candidate_scan,r.candidate_scan.candidates,r.candidate_scan.candidates[0],r.candidate_scan.candidates[0].status])assert(Object.isFrozen(x));
 assert.deepEqual(s.counts(),{created:1,freed:1});
 assert.deepEqual(s.calls.map(q=>q.op),['electrum_script_transaction','electrum_script_transaction',
  'electrum_script_mempool','electrum_script_history','electrum_script_mempool','tip']);
 assert(s.calls.every(q=>!Object.hasOwn(q,'raw')&&!Object.hasOwn(q,'raw_hex')&&!Object.hasOwn(q,'candidates')));
});
test('changed pool after candidate reconciliation never produces a partial review',async()=>{
 let reads=0;const s=await setup((e,q)=>{if(q.op==='electrum_script_mempool'&&++reads===2)e.result.transactions=[];return e;});
 await assert.rejects(()=>s.backend.getRecoveryCandidateObservation(s.snapshot,script,'1',s.items));assert.deepEqual(s.counts(),{created:1,freed:1});
});
test('invalid candidate IDs are rejected locally before any network query',async()=>{
 const s=await setup();await assert.rejects(()=>s.backend.getRecoveryCandidateObservation(s.snapshot,script,'1',[{...s.items[0],txid:'11'.repeat(32)}]));assert.equal(s.calls.length,0);
});
test('candidate scan is freed on source failure and cancellation',async()=>{
 for(const mode of ['error','cancel']){
  const abort=new AbortController(),s=await setup((e,q)=>{if(q.op==='electrum_script_history'){if(mode==='cancel')abort.abort();else throw Error('owned source failure');}return e;});
  await assert.rejects(()=>s.backend.getRecoveryCandidateObservation(s.snapshot,script,'1',s.items,abort.signal));assert.deepEqual(s.counts(),{created:1,freed:1});
 }
});
test('empty candidate list still performs complete script and pool reads without authority',async()=>{
 const s=await setup(),r=await s.backend.getRecoveryCandidateObservation(s.snapshot,script,'1',[]);
 assert.deepEqual(r.candidate_scan.candidates,[]);assert.equal(r.candidate_scan.pool_transactions_supplied,'1');assert.equal(r.script.mempool.transactions.length,1);assert.equal(r.funds_authorized,false);assert.equal(r.recovery_reactivated,false);
});
