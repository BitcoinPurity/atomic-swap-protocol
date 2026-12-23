import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {BrowserChainBackend} from '../../web/dist/chain-backend.js';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
import {matureRefund} from '../helpers/refund-review.mjs';
import {firstRevealInputs} from '../helpers/first-reveal.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {hash,profileId} from '../helpers/browser-chain.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>assert.equal(typeof BrowserChainBackend.prototype.getRecoveryContractObservation,'function'));
test('Electrum recovery binds exact confirmed and pending contract spends without block or Core calls',async()=>{
 for(const confirmed of [false,true]){
  const f=fundingReviewFixture(),leg='first',b=f.legs[leg];
  mineFundingObservation(f,leg);
  const spend=htlcObservedSpend(wasm,f,leg,'redeem'),funding=f.candidates[leg].final;
  if(confirmed)mineFundingObservation(f,leg,{funding:false,spend});
  const height=String(b.tipHeight),hashes=b.headers.map(hash),fundingHeight=b.transactions.findIndex(row=>row.includes(funding.signed_tx_hex))+1;
  const at=index=>String(Buffer.from(b.headers[index],'hex').readUInt32LE(68));
  const tip={hash:hashes.at(-1),height,mtp:at(b.tipHeight-5),block_time:at(b.tipHeight),
   chainwork:(BigInt(height)*2n+2n).toString(16).padStart(64,'0'),observed_at_utc:f.now};
  const indexed=(id,raw,position)=>({txid:id,wtxid:hash(raw),tx_hex:raw,location:position===null?{status:'mempool'}:
   {status:'confirmed',block_hash:hashes[position],height:String(position),confirmations:String(b.tipHeight-position+1)}});
  const fundingRow=indexed(funding.txid,funding.signed_tx_hex,fundingHeight),spendRow=indexed(spend.txid,spend.raw,confirmed?b.tipHeight:null);
  const calls=[],notice=firstRevealInputs(f).risk.first_notice;
  const binding=JSON.stringify({type:'notice',leg,event:notice});
  const expected=JSON.parse(wasm.validate_browser_recovery_binding(JSON.stringify(f.context),f.actor('second'),binding,f.now));
  let corrupt=false;
  const reader=new BrowserChainBackend(readerConfig(b),wasm,async(_url,options)=>{
   const q=JSON.parse(options.body);calls.push(q.op);let result;
   if(q.op==='tip')result={chain:'regtest',source:'electrum',blocks:b.tipHeight,bestblockhash:tip.hash};
   else if(q.op==='electrum_positions')result={tip,tip_hash:tip.hash,tip_height:height,positions:q.heights.map(at=>({height:at,block_hash:hashes[Number(at)]}))};
   else{
    assert.equal(q.script_pubkey,expected.script_pubkey);assert.equal(q.expected_tip_hash,tip.hash);
    const history=[fundingRow,...(confirmed?[spendRow]:[])].map(row=>({txid:row.txid,tx_hex:row.tx_hex,height:row.location.height,block_hash:row.location.block_hash}));
    if(q.op==='electrum_script_history')result={format:'regtest-electrum-script-history-v1',tip,
     script_pubkey:q.script_pubkey,from_height:q.from_height,next_height:String(b.tipHeight+1),transactions:history};
    else if(q.op==='electrum_script_mempool')result={format:'regtest-electrum-script-mempool-v1',tip,script_pubkey:q.script_pubkey,transactions:confirmed?[]:[spendRow]};
    else if(q.op==='electrum_outpoint')result={format:'regtest-electrum-outpoint-v1',tip,script_pubkey:q.script_pubkey,txid:q.txid,vout:q.vout,
     available:false,funding:fundingRow,spender:corrupt?{...spendRow,wtxid:'00'.repeat(32)}:spendRow,spend_parent_mtp:confirmed?at(b.tipHeight-6):null};
    else assert.fail(`unexpected recovery query ${q.op}`);
   }
   return Response.json({version:'experimental-1',network:'regtest',profile:profileId(b.profile),result});
  },()=>f.now);
  const snapshot=await reader.getVerifiedSnapshot(),read=()=>reader.getRecoveryContractObservation(snapshot,expected.script_pubkey,'1',[],
   JSON.stringify(f.context),f.actor('second'),binding);
  const result=await read();
  assert.equal(result.contract.status,confirmed?'confirmed_spent':'confirmed_no_confirmed_spend');
  assert.equal((confirmed?result.contract:result.pool_contract).spend.branch,'redeem');
  assert.equal((confirmed?result.contract:result.pool_contract).spend.agreed_payment,true);
  assert.equal(result.recovery_reactivated,false);
  assert(!JSON.stringify(result.contract).includes(spend.raw));assert(!JSON.stringify(result.pool_contract).includes(spend.raw));
  corrupt=true;await assert.rejects(read);
  assert(calls.every(op=>['tip','electrum_positions','electrum_script_history','electrum_script_mempool','electrum_outpoint'].includes(op)));
 }
});
async function setup(leg='first',branch='redeem',type='frozen',confirmed=true){
 const f=fundingReviewFixture(),notice=firstRevealInputs(f).risk[leg+'_notice'];if(branch==='refund')matureRefund(f,leg);else mineFundingObservation(f,leg);
 const spend=htlcObservedSpend(wasm,f,leg,branch);if(confirmed)mineFundingObservation(f,leg,{funding:false,spend});
 const {built,final,...funding}=f.candidates[leg],binding=type==='frozen'?{type,request_json:JSON.stringify(funding),frozen_at_utc:f.context.now_utc}:{type,leg,event:notice};
 let hook=(q,v)=>v,created=0,freed=0,poolCreated=0,poolFreed=0;
 const calls=[],pool=[],verifier={...wasm,BrowserRecoveryCandidateScan:class extends wasm.BrowserRecoveryCandidateScan{
  constructor(...args){super(...args);created++;}
  free(){freed++;super.free();}
 }};
 const poolHooks={confirmed:value=>value,finish:value=>value};
 verifier.BrowserRecoveryPoolScan={from_electrum(...args){
  const scan=wasm.BrowserRecoveryPoolScan.from_electrum(...args);poolCreated++;
  return {
   observe_mempool:(...args)=>scan.observe_mempool(...args),
   confirmed_observation:()=>poolHooks.confirmed(scan.confirmed_observation()),
   finish:now=>poolHooks.finish(scan.finish(now)),
   free(){poolFreed++;scan.free();}
  };
 }};
 const reader=new BrowserChainBackend(readerConfig(f.legs[leg]),verifier,async(_url,o)=>{
  const q=JSON.parse(o.body);calls.push(q);
  return Response.json(await hook(q,recoveryIndex(wasm,f.legs[leg],f.now,pool,q)));
 },()=>f.now);
 const snapshot=await reader.getVerifiedSnapshot(),agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(f.context.order),JSON.stringify(f.context.take),JSON.stringify(f.context.accept),JSON.stringify(f.context.asset_limits),f.context.now_utc));
 const items=[{action_id:'funding:'+final.txid,kind:'BROADCAST_FUNDING',txid:final.txid,raw_hex:final.signed_tx_hex}],
  actor=f.actor(type==='notice'?(leg==='first'?'second':'first'):leg),script=agreement[leg].script_pubkey;
 calls.length=0;
 const pendingPayment='0200000001'+'22'.repeat(32)+'0000000000fdffffff01e80300000000000022'+script+'00000000';
 return {f,leg,spend,reader,snapshot,binding,calls,items,actor,pool,poolHooks,
  counts:()=>({created,freed}),poolCounts:()=>({created:poolCreated,freed:poolFreed}),onRead:h=>hook=h,
  addPending(raw=pendingPayment,txid=hash(raw)){pool.push({txid,wtxid:hash(raw),tx_hex:raw});},
  read(signal){return reader.getRecoveryContractObservation(snapshot,script,'1',items,JSON.stringify(f.context),this.actor,JSON.stringify(binding),signal);}};
}
test('one complete script and stable pool window binds all candidates and exact confirmed contract spends',async()=>{
 for(const leg of ['first','second'])for(const branch of ['redeem','refund'])for(const type of ['frozen','notice']){
  const s=await setup(leg,branch,type),r=await s.read();assert.equal(r.format,'purity-browser-recovery-contract-observation-v1');assert.equal(r.contract.status,'confirmed_spent');assert.equal(r.contract.spend.branch,branch);assert.equal(r.contract.spend.agreed_payment,true);assert.equal(r.contract.spend.txid,s.spend.txid);assert.equal(r.contract.binding_type,type);assert.equal(r.candidate_scan.candidates.length,1);assert.equal(r.candidate_scan.candidates[0].status.state,'confirmed');assert.equal(r.recovery_reactivated,false);
  for(const v of [r,r.contract,r.contract.spend,r.candidate_scan,r.script.mempool])assert(Object.isFrozen(v));assert(!Object.hasOwn(r.contract.spend,'secret_hex'));
  assert.deepEqual(s.counts(),{created:1,freed:1});assert(s.calls.every(q=>['electrum_script_transaction','electrum_script_mempool','electrum_script_history','electrum_outpoint','electrum_positions','tip'].includes(q.op)));assert.equal(s.calls.filter(q=>q.op==='electrum_script_mempool').length,3);assert.equal(s.calls.filter(q=>q.op==='electrum_outpoint').length,1);assert(s.calls.every(q=>!Object.hasOwn(q,'raw')&&!Object.hasOwn(q,'candidates')));
 }
});
test('invalid binding signature, actor, profile and candidate bytes fail before any reader request',async()=>{
 for(const mode of ['signature','actor','profile','candidate']){
  const s=await setup('first','redeem','notice');if(mode==='signature')s.binding.event.signature='00'.repeat(64);if(mode==='actor')s.actor='00'.repeat(32);if(mode==='candidate')s.items[0].raw_hex+='00';if(mode==='profile')s.binding.leg='second';await assert.rejects(s.read());assert.deepEqual(s.calls,[]);
 }
});
test('wrong spender locator or witness, changed pool or changed final tip reject the whole review and free the scan',async()=>{
 for(const mode of ['locator','witness','pool','tip','cancel']){
  const s=await setup(),stop=new AbortController();
  s.onRead((q,v)=>{
   if(q.op==='electrum_outpoint'){
    if(mode==='locator')v.result.spender.location.block_hash='ff'.repeat(32);
    if(mode==='witness')v.result.spender.wtxid='ff'.repeat(32);
    if(mode==='pool')s.addPending();
    if(mode==='cancel')stop.abort();
   }
   if(q.op==='tip'&&mode==='tip')v.result.bestblockhash='ff'.repeat(32);
   return v;
  });
  await assert.rejects(s.read(stop.signal));
  assert.deepEqual(s.counts(),{created:1,freed:1});
  assert.deepEqual(s.poolCounts(),['locator','witness','cancel'].includes(mode)?{created:0,freed:0}:{created:1,freed:1});
 }
});
test('native contract binding mismatch or clock rewind cannot escape as a trusted result',async()=>{
 for(const mode of ['binding','clock']){
  const s=await setup();
  if(mode==='binding')s.poolHooks.confirmed=value=>JSON.stringify({...JSON.parse(value),agreement_id:'ff'.repeat(32)});
  else s.onRead((q,v)=>{if(q.op==='electrum_outpoint')s.f.now=String(BigInt(s.f.now)-1n);return v;});
  await assert.rejects(s.read());
  assert.deepEqual(s.counts(),{created:1,freed:1});
 }
});

test('current complete local pool spends use native contract semantics inside the same observation window',async()=>{
 for(const leg of ['first','second'])for(const branch of ['redeem','refund'])for(const type of ['frozen','notice']){
  const s=await setup(leg,branch,type,false);s.addPending(s.spend.raw,s.spend.txid);
  const r=await s.read();assert.equal(r.contract.status,'confirmed_no_confirmed_spend');assert.equal(r.pool_contract.format,'purity-browser-recovery-pool-v1');assert.equal(r.pool_contract.spend.branch,branch);assert.equal(r.pool_contract.spend.agreed_payment,true);assert.equal(r.pool_contract.spend.secret_publicly_observed,branch==='redeem');assert.equal(r.pool_contract.pool_transactions_supplied,'1');assert.equal(r.pool_contract.mempool_admission,'unverified_node_hint');assert.equal(r.pool_contract.recovery_reactivated,false);assert(Object.isFrozen(r.pool_contract.spend));assert(!JSON.stringify(r.pool_contract).includes(s.spend.raw));assert(s.calls.every(q=>['electrum_script_transaction','electrum_script_mempool','electrum_script_history','electrum_outpoint','electrum_positions','tip'].includes(q.op)));assert.equal(s.calls.filter(q=>q.op==='electrum_script_mempool').length,3);assert.equal(s.calls.filter(q=>q.op==='electrum_outpoint').length,1);assert.deepEqual(s.counts(),{created:1,freed:1});assert.deepEqual(s.poolCounts(),{created:1,freed:1});
 }
});
test('pool semantic mismatch, scope change and cancellation never return a partial recovery review',async()=>{
 for(const mode of ['native','format','pool','cancel','failure']){
  const s=await setup('first','redeem','frozen',false),stop=new AbortController();
  s.addPending(s.spend.raw,s.spend.txid);
  if(mode==='native'||mode==='format')s.poolHooks.finish=value=>JSON.stringify({...JSON.parse(value),
   ...(mode==='native'?{tip_mtp:'1'}:{format:'wrong'})});
  s.onRead((q,v)=>{
   if(q.op==='electrum_script_history'){
    if(mode==='pool')s.pool.length=0;
    if(mode==='cancel')stop.abort();
    if(mode==='failure')throw Error('source closed');
   }
   return v;
  });
  await assert.rejects(s.read(stop.signal));
  assert.deepEqual(s.counts(),{created:1,freed:1});
  assert.deepEqual(s.poolCounts(),['pool','cancel','failure'].includes(mode)?{created:0,freed:0}:{created:1,freed:1});
 }
});
