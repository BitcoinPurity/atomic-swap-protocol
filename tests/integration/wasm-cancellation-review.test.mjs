import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {cancellationReviewFixture as fixture} from '../helpers/cancellation-review.mjs';
import {hash,profileId} from '../helpers/browser-chain.mjs';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
function review(f){return new w.BrowserCancellationReview(...[f.request,f.profile,f.evidence,f.inclusion,f.policy].map(JSON.stringify),f.now);}
test('cancellation review requires Electrum positions and rejects a former full-block request',async()=>{
 const f=await fixture();
 const legacyEvidence={headers:f.branch.headers,observed_at_utc:f.now};
 const legacyInclusion={height:f.inclusion.height,block_hex:f.branch.blocks.at(-1)};
 assert.throws(()=>review({...f,evidence:legacyEvidence,inclusion:legacyInclusion}),/Electrum chain positions required/);
 assert.throws(()=>review({...f,inclusion:legacyInclusion}),/invalid browser confirmed funding cancellation review/);
});
test('Electrum cancellation review binds the exact confirmed signed candidate and retained tip without blocks',async()=>{
 const f=await fixture(),candidate=f.request.candidate,hashes=f.branch.headers.map(hash),tip=f.inclusion.report.tip;
 const location={height:f.inclusion.height,block_hash:f.inclusion.report.transaction.location.block_hash};
 const root=profileId(f.profile),calls=[];
 let wtxid=candidate.wtxid;
 const backend=new BrowserChainBackend({endpoint:'https://chain.example/v1/query',profile_json:JSON.stringify(f.profile),expected_profile_id:root,
  max_age_seconds:'30',timeout_ms:30000,max_headers:10001},w,async(_url,options)=>{
  const q=JSON.parse(options.body);calls.push(q.op);let result;
  if(q.op==='tip')result={chain:'regtest',source:'electrum',blocks:Number(tip.height),bestblockhash:tip.hash};
  else if(q.op==='electrum_positions')result={tip,tip_hash:tip.hash,tip_height:tip.height,
   positions:q.heights.map(height=>({height,block_hash:hashes[Number(height)]}))};
  else if(q.op==='electrum_transaction'){
   assert.deepEqual([q.txid,q.height,q.expected_tip_hash],[candidate.txid,location.height,tip.hash]);
   result={format:'regtest-electrum-transaction-v1',tip,transaction:{txid:candidate.txid,wtxid,tx_hex:candidate.signed_tx_hex,
    location:{status:'confirmed',...location,confirmations:'1'}}};
  }else assert.fail(`unexpected cancellation query ${q.op}`);
  return Response.json({version:'experimental-1',network:'regtest',profile:root,result});
 },()=>f.now);
 const snapshot=await backend.getVerifiedSnapshot();
 const history={anchors:[{spending_txid:candidate.txid,spending_block:location.block_hash,spending_height:location.height,
  tip:{tip_hash:tip.hash,tip_height:tip.height,tip_chainwork:tip.chainwork,observed_at_utc:f.now}}],
  prior_tip:null,prior_reorg_depth:'0',observation_fault:false,unanchored_spend_count:'0'};
 const read=()=>backend.withCancellationReview(snapshot,JSON.stringify(f.request),location,f.policy,(_review,result)=>result,undefined,history);
 const result=await read();
 assert.equal(result.cancel_txid,candidate.txid);assert.equal(result.cancel_wtxid,candidate.wtxid);
 assert.equal(result.reorg_history,'verified_supplied_recorded_paths');assert.equal(result.inventory_release_authorized,false);
 wtxid='00'.repeat(32);await assert.rejects(read);wtxid=candidate.wtxid;
 history.anchors[0].tip.tip_hash='ff'.repeat(32);await assert.rejects(read);
 assert(calls.every(op=>['tip','electrum_positions','electrum_transaction'].includes(op)));
});
test('Native cancellation review authenticates signed original inputs and exact confirmed cancellation witness in four maker roles',async()=>{
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){const f=await fixture(side,initiator),r=review(f);try{const s=JSON.parse(r.summary(f.now));assert.equal(s.format,'purity-browser-cancellation-review-v1');assert.equal(s.leg,f.leg);assert.equal(s.original_txid,f.request.candidate.frozen_funding_txid);assert.equal(s.cancel_txid,f.request.candidate.txid);assert.equal(s.cancel_wtxid,f.request.candidate.wtxid);assert.equal(s.confirmations,'1');assert.equal(s.decision,'passes_declared_cancellation_assumptions');assert.equal(s.funds_authorized,false);assert.equal(s.inventory_release_authorized,false);assert.equal(s.receipt_authorized,false);assert(s.conflicting_inputs.length>0);assert(!Object.hasOwn(s,'signed_tx_hex'));assert(!Object.hasOwn(s,'secret_hex'));}finally{r.free();}}
});
test('confirmed cancellation cannot be replaced by an absence hint, another transaction, malformed signature or wrong profile',async()=>{
 assert.equal(typeof w.BrowserCancellationReview,'function');
 const f=await fixture();const changes=[d=>d.inclusion={height:d.inclusion.height,missing:true},d=>d.inclusion.height='0',d=>d.inclusion.report.transaction.tx_hex=d.request.candidate.unsigned_tx_hex,d=>d.inclusion.report.transaction.wtxid='00'.repeat(32),d=>d.request.candidate.parameters.kind='CPFP',d=>d.request.candidate.signed_tx_hex=d.request.candidate.unsigned_tx_hex,d=>d.request.candidate.txid='00'.repeat(32),d=>d.request.signatures[0].signature_hex='00',d=>d.request.candidate.extra=true,d=>d.request.local_author_pubkey='00'.repeat(32),d=>d.profile.chain=d.profile.chain==='bitcoin'?'purity':'bitcoin',d=>d.request.extra=true];
 for(const change of changes){const d=structuredClone(f);change(d);assert.throws(()=>review(d));}
});
test('cancellation risk enforces confirmation work reorg clock floors and never renews the captured review',async()=>{
 const f=await fixture();for(const change of [d=>d.policy.chain.min_confirmations='2',d=>d.policy.chain.min_confirmations='0',d=>d.policy.chain.min_chainwork_delta='3',d=>d.policy.recent_reorg_depth='1',d=>d.policy.clock_uncertainty_seconds='1',d=>d.policy.chain.max_age='31',d=>d.policy.chain.max_age='0',d=>d.policy.chain.min_confirmations=1,d=>d.policy.extra=true,d=>d.now=String(BigInt(d.now)+31n)]){const d=structuredClone(f);change(d);assert.throws(()=>review(d));}
 const r=review(f);try{const original=JSON.parse(r.summary(f.now));assert.equal(JSON.parse(r.summary(String(BigInt(f.now)+10n))).expires_at_utc,original.expires_at_utc);assert.throws(()=>r.summary(String(BigInt(f.now)+31n)));assert.throws(()=>r.summary(String(BigInt(f.now)-1n)));}finally{r.free();}
});
test('indexed cancellation rejects duplicate, malformed or oversized inclusion fields',async()=>{
 const f=await fixture('SELL','maker',20000);
 assert(f.branch.blocks.at(-1).length>32768);
 assert(JSON.stringify(f.inclusion).length<32768);
 const r=review(f);try{assert.equal(JSON.parse(r.summary(f.now)).cancel_txid,f.request.candidate.txid);}finally{r.free();}
 const create=inclusion=>new w.BrowserCancellationReview(JSON.stringify(f.request),JSON.stringify(f.profile),JSON.stringify(f.evidence),inclusion,JSON.stringify(f.policy),f.now);
 const valid=JSON.stringify(f.inclusion);
 const bad=[
  valid.replace('"height":','"height":"1","height":'),
  valid.replace('"wtxid":','"wtxid":"'+ '00'.repeat(32)+'","wtxid":'),
  JSON.stringify({...f.inclusion,height:1}),
  JSON.stringify({...f.inclusion,extra:true}),
  valid.padEnd(802_049),
 ];
 for(const raw of bad)assert.throws(()=>create(raw));
});
