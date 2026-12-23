import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {settlementFixture,settlementHistoryInputs,settlementHistoryProofs,settlementLegProof} from '../helpers/settlement-review.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {hash} from '../helpers/browser-chain.mjs';
import {signRiskEvent} from '../helpers/reveal-risk.mjs';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
import {recoveryProof,invalidRecoveryProofs} from '../helpers/recovery-keys.mjs';
const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test('whole-block settlement leg factory is absent from the WASM SDK',()=>{
 assert.equal(w.create_browser_settlement_leg,undefined);
});
test.beforeEach(()=>{
 assert.equal(typeof w.create_browser_electrum_settlement_leg,'function','native leg factory');
 assert.equal(typeof w.BrowserSettlementReview,'function','native settlement review');
});
function fixture(...args){return settlementFixture(w,...args);}
function leg(c,name,{proof=settlementLegProof(w,c,name),binding=c.bindings[name],actor=c.actor}={}){
 return w.create_browser_electrum_settlement_leg(JSON.stringify(c.f.context),actor,JSON.stringify(binding),JSON.stringify(proof),c.f.now);
}
function request(c){
 const chain={min_confirmations:'1',min_chainwork_delta:'0',max_recent_reorg_depth:'0',max_age:'30'};
 const t=c.f.context.accept.payload.settlement;
 return {policy:{first:{...chain},second:{...chain},max_clock_uncertainty:'2',max_first_amount:t.first.amount,max_second_amount:t.second.amount},
  first_recent_reorg_depth:'0',second_recent_reorg_depth:'0',utc_lower:c.f.now,utc_upper:c.f.now};
}
function review(c,q=request(c),pair){
 const owned=!pair;pair??=['first','second'].map(n=>leg(c,n));
 try{return new w.BrowserSettlementReview(JSON.stringify(c.f.context),c.actor,typeof q==='string'?q:JSON.stringify(q),...pair);}
 finally{if(owned)pair.forEach(p=>p.free());}
}
function finish(c,q=request(c),now=c.f.now){const r=review(c,q);try{return JSON.parse(r.finish(now));}finally{r.free();}}
test('all role/side combinations positively prove both redeemed or both mature refunded contracts',()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const branch of ['redeem','refund']){
  const c=fixture(side,party,[branch,branch]),r=finish(c);
  assert.equal(r.format,'purity-browser-settlement-review-v1');assert.equal(r.outcome,branch==='redeem'?'redeemed':'refunded');
  assert.equal(r.trade_id,c.f.context.accept.payload.settlement.trade_id);assert.equal(r.agreement_id,c.f.context.accept.payload.agreement_id);
  assert.equal(r.local_author_pubkey,c.actor);assert.equal(r.reorg_history,'caller_must_verify');
  for(const n of ['first','second']){assert.equal(r[n].outpoint_txid,c.f.candidates[n].final.txid);assert.equal(r[n].spend.txid,c.spends[n].txid);assert.equal(r[n].spend.branch,branch);assert.equal(r[n].spend.confirmations,'1');assert.equal(r[n].spend.chainwork_delta,'0'.repeat(63)+'2');}
  for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(r[k],false);
  const text=JSON.stringify(r);assert(!text.includes(c.spends.first.raw));assert(!text.includes('07'.repeat(32)));assert(!text.includes('secret_hex'));
 }
});
test('frozen local funding and a signed peer notice interoperate for the same owner',()=>{
 const c=fixture(),{built,final,...frozen}=c.f.candidates.first;
 c.bindings.first={type:'frozen',request_json:JSON.stringify(frozen),frozen_at_utc:c.f.context.now_utc};
 const r=finish(c);assert.equal(r.first.binding_type,'frozen');assert.equal(r.second.binding_type,'notice');
});
test('missing funding, unchecked spender, wrong payment, signature and strict parent MTP cannot produce a leg',()=>{
 const absent=fixture();absent.f.legs.first.blocks.pop();absent.f.legs.first.headers.pop();absent.f.legs.first.transactions.pop();absent.f.legs.first.tipHeight--;
 assert.throws(()=>leg(absent,'first'));
 const c=fixture(),proof=settlementLegProof(w,c,'first');
 proof.outpoint.spender=null;
 assert.throws(()=>leg(c,'first',{proof}));
 for(const first of [{destination:'51'},{signatureCorrupt:true},{sequence:0xfffffffe},{fee_sat:'1001'},{output_count:2}])assert.throws(()=>leg(fixture('SELL','maker',['redeem','redeem'],{first}),'first'));
 assert.throws(()=>leg(fixture('SELL','maker',['refund','refund'],{mature:false}),'first'));
});
test('mixed branches, swapped legs, actor/context changes and ordinary JSON are rejected',()=>{
 assert.throws(()=>finish(fixture('SELL','maker',['redeem','refund'])));
 const c=fixture(),pair=['first','second'].map(n=>leg(c,n));
 try{
  assert.throws(()=>review(c,request(c),[pair[1],pair[0]]));
  assert.throws(()=>new w.BrowserSettlementReview(JSON.stringify(c.f.context),c.f.context.take.author_pubkey,JSON.stringify(request(c)),...pair));
  const context=structuredClone(c.f.context);context.asset_limits.base_dust='547';
  assert.throws(()=>new w.BrowserSettlementReview(JSON.stringify(context),c.actor,JSON.stringify(request(c)),...pair));
  assert.throws(()=>new w.BrowserSettlementReview(JSON.stringify(c.f.context),c.actor,JSON.stringify(request(c)),{},{}));
 }finally{pair.forEach(p=>p.free());}
 const p=leg(c,'first');p.free();assert.throws(()=>review(c,request(c),[p,{}]));
});
test('verified spend depth and full work meet both local and signed confirmation floors',()=>{
 const c=fixture(),q=request(c);q.policy.first.min_confirmations='2';assert.throws(()=>finish(c,q));
 q.policy.first.min_confirmations='1';q.policy.second.min_chainwork_delta='3';assert.throws(()=>finish(c,q));
 mineFundingObservation(c.f,'first',{funding:false});mineFundingObservation(c.f,'second',{funding:false});
 q.policy.first.min_confirmations='2';q.policy.second.min_confirmations='2';q.policy.second.min_chainwork_delta='4';
 const r=finish(c,q);assert.equal(r.first.spend.confirmations,'2');assert.equal(r.second.spend.chainwork_delta,'0'.repeat(63)+'4');
 for(const n of ['first','second']){const bad=structuredClone(q);bad.policy[n].min_confirmations='0';assert.throws(()=>finish(c,bad));}
});
test('clock width, explicit amount limits, local reorg bounds and freshness cannot be weakened',()=>{
 const c=fixture();
 for(const change of [q=>q.utc_lower=String(BigInt(c.f.now)+1n),q=>q.utc_upper=String(BigInt(c.f.now)+3n),q=>q.policy.max_clock_uncertainty='3',q=>q.policy.max_first_amount='1',q=>q.policy.max_second_amount='1',q=>q.first_recent_reorg_depth='1',q=>q.second_recent_reorg_depth='1',q=>q.policy.first.max_age='0']){const q=request(c);change(q);assert.throws(()=>finish(c,q));}
 const q=request(c);q.first_recent_reorg_depth='2';q.policy.first.max_recent_reorg_depth='2';q.policy.second.max_age='5';
 const r=review(c,q);try{
  assert.equal(JSON.parse(r.finish(c.f.now)).expires_at_utc,String(BigInt(c.f.now)+5n));
  assert.equal(JSON.parse(r.finish(String(BigInt(c.f.now)+5n))).first_recent_reorg_depth,'2');
  assert.throws(()=>r.finish(String(BigInt(c.f.now)+6n)));assert.throws(()=>r.finish(String(BigInt(c.f.now)-1n)));
 }finally{r.free();}
});
test('incomplete indexed histories, wrong chain, witness changes and forged notices fail closed',()=>{
 const c=fixture();
 const mutations=[
  proof=>proof.history.next_height=proof.evidence.electrum.tip.height,
  proof=>proof.outpoint.spender.tx_hex=c.spends.second.raw,
  proof=>proof.outpoint.spender.tx_hex+='00',
  proof=>proof.outpoint.spender.wtxid='00'.repeat(32),
  proof=>proof.evidence={headers:c.f.legs.first.headers,observed_at_utc:c.f.now},
 ];
 for(const mutate of mutations){
  const proof=settlementLegProof(w,c,'first');mutate(proof);
  assert.throws(()=>leg(c,'first',{proof}));
 }
 assert.throws(()=>leg(c,'first',{proof:settlementLegProof(w,c,'second')}));
 const b=structuredClone(c.bindings.first);b.event.signature='00'.repeat(64);
 assert.throws(()=>leg(c,'first',{binding:b}));
 const proof=settlementLegProof(w,c,'first');c.f.now=String(BigInt(c.f.now)+31n);
 assert.throws(()=>leg(c,'first',{proof}));
});
test('canonical integers, bounded counts, duplicate fields and unknown authority inputs are rejected',()=>{
 const c=fixture();
 for(const change of [q=>q.policy.first.max_age=30,q=>q.policy.first.max_age='030',q=>q.policy.first.min_chainwork_delta='18446744073709551616',q=>q.policy.first.min_confirmations='4294967296',q=>q.first_recent_reorg_depth='4294967296',q=>q.policy.first.chainwork_delta='1',q=>q.inventory_release_authorized=true]){const q=request(c);change(q);assert.throws(()=>finish(c,q));}
 const q=request(c);assert.throws(()=>review(c,JSON.stringify(q).replace('"utc_upper":','"utc_upper":"0","utc_upper":')));
});

function historyInputs(c){return settlementHistoryInputs(c);}
function verifyHistory(r,c,data){
 assert.equal(typeof r.verify_recorded_history,'function','native historical proof verifier');
 return JSON.parse(r.verify_recorded_history(JSON.stringify(data.history),JSON.stringify(data.proofs),c.f.now));
}
function inventory(c){
 const x=c.f.context,initial=w.create_browser_order_ledger(JSON.stringify(x.order),JSON.stringify(x.asset_limits),x.order.author_pubkey,x.now_utc);
 return JSON.parse(w.prepare_browser_order_accept(initial,JSON.stringify(x.take),JSON.stringify(x.accept),x.now_utc)).ledger_json;
}
const inventoryBinding=()=>({order_revision:'1',swap_revision:'12',writer_epoch:'1',state_digest:'bc'.repeat(32),source_digest:'cd'.repeat(32),nonce:'de'.repeat(32)});
test('Native inventory preparation binds the original maker acceptance and three keys before exact ledger resolution',()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const branch of ['redeem','refund']){
  const c=fixture(side,party,[branch,branch]),r=review(c),raw=inventory(c);
  try{verifyHistory(r,c,historyInputs(c));assert.equal(typeof r.inventory_resolution_request,'function');
   const request=JSON.parse(r.inventory_resolution_request(raw,JSON.stringify(inventoryBinding()),c.f.now)),proof=recoveryProof(request.body.keys,request.context);
   assert.equal(request.context,recoveryDigest('Purity/BrowserInventoryResolution/v1',request.body));assert.equal(request.body.ledger_digest,recoveryDigest('Purity/BrowserMakerLedgerState/v1',JSON.parse(raw)));
   assert.equal(request.body.resolution,branch==='redeem'?'Settled':'RefundConfirmed');assert.equal(request.inventory_release_authorized,false);
   assert.equal(request.body.order_id,c.f.context.order.event_id);assert.equal(request.body.accept_event_id,c.f.context.accept.event_id);
   const prepared=JSON.parse(r.prepare_inventory_resolution(raw,JSON.stringify({...request.record,key_proof:proof}),c.f.now)),ledger=JSON.parse(prepared.ledger_json);
   assert.equal(ledger.reserved_amount,'0');assert.equal(ledger.remaining_amount,branch==='redeem'?'0':'100000000');assert.equal(ledger.entries.at(-1).kind,'Resolution');
   assert.equal(w.validate_browser_order_ledger(prepared.ledger_json,String(BigInt(c.f.now)+3600n)),prepared.ledger_json);assert.equal(prepared.inventory_release_authorized,false);
   const again=JSON.parse(r.prepare_inventory_resolution(prepared.ledger_json,JSON.stringify({...request.record,key_proof:proof}),c.f.now));assert.equal(again.duplicate,true);assert.equal(again.ledger_json,prepared.ledger_json);
  }finally{r.free();}
 }
});
test('inventory requests reject missing history, a taker actor, foreign ledger, malformed metadata and forged ownership',()=>{
 const c=fixture(),raw=inventory(c),r=review(c);
 try{assert.throws(()=>r.inventory_resolution_request(raw,JSON.stringify(inventoryBinding()),c.f.now));verifyHistory(r,c,historyInputs(c));
  for(const change of [b=>b.order_revision='01',b=>b.writer_epoch='0',b=>b.nonce='AA'.repeat(32),b=>b.state_digest='bad',b=>b.extra=true]){const b=inventoryBinding();change(b);assert.throws(()=>r.inventory_resolution_request(raw,JSON.stringify(b),c.f.now));}
  const request=JSON.parse(r.inventory_resolution_request(raw,JSON.stringify(inventoryBinding()),c.f.now)),proof=recoveryProof(request.body.keys,request.context);
  for(const bad of invalidRecoveryProofs(request.body.keys,proof))assert.throws(()=>r.prepare_inventory_resolution(raw,JSON.stringify({...request.record,key_proof:bad}),c.f.now));
  assert.throws(()=>r.prepare_inventory_resolution(raw,JSON.stringify({...request.record,key_proof:proof}),String(BigInt(c.f.now)+31n)));
  assert.throws(()=>r.inventory_resolution_request(inventory(fixture('BUY')),JSON.stringify(inventoryBinding()),c.f.now));
 }finally{r.free();}
 c.actor=c.f.context.take.author_pubkey;const taker=review(c);try{verifyHistory(taker,c,historyInputs(c));assert.throws(()=>taker.inventory_resolution_request(raw,JSON.stringify(inventoryBinding()),c.f.now));}finally{taker.free();}
});
test('historical inventory resolutions preserve exact predecessor and refuse rewritten certificates or duplicate entries',()=>{
 const c=fixture(),r=review(c),raw=inventory(c);
 try{verifyHistory(r,c,historyInputs(c));const req=JSON.parse(r.inventory_resolution_request(raw,JSON.stringify(inventoryBinding()),c.f.now)),record={...req.record,key_proof:recoveryProof(req.body.keys,req.context)},prepared=JSON.parse(r.prepare_inventory_resolution(raw,JSON.stringify(record),c.f.now));
  for(const change of [x=>x.entries.push(x.entries.at(-1)),x=>x.entries.pop(),x=>{const v=JSON.parse(x.entries.at(-1).record_json);v.body.resolution='RefundConfirmed';x.entries.at(-1).record_json=JSON.stringify(v);},x=>x.entries.at(-1).recorded_at_utc=String(BigInt(c.f.now)+31n),x=>x.entries.reverse()]){const x=JSON.parse(prepared.ledger_json);change(x);assert.throws(()=>w.validate_browser_order_ledger(JSON.stringify(x),String(BigInt(c.f.now)+3600n)));}
  const b=JSON.parse(raw);b.closed=true;assert.throws(()=>r.inventory_resolution_request(JSON.stringify(b),JSON.stringify(inventoryBinding()),c.f.now));
 }finally{r.free();}
});
test('native history verifies unchanged or extended paths and exact historical spends without action permission',()=>{
 const c=fixture(),data=historyInputs(c);for(const n of ['first','second'])mineFundingObservation(c.f,n,{funding:false});
 data.proofs=settlementHistoryProofs(c,data.history);
 const r=review(c);try{const s=verifyHistory(r,c,data);assert.equal(s.reorg_history,'verified_supplied_recorded_paths');assert.equal(s.first_verified_reorg_floor,'0');assert.equal(s.second_verified_reorg_floor,'0');assert.equal(s.inventory_release_authorized,false);assert.equal(s.history_scope,'supplied_records_only');assert.equal(JSON.parse(r.finish(c.f.now)).recorded_history_digest,s.recorded_history_digest);assert.deepEqual(verifyHistory(r,c,data),s);assert(!JSON.stringify(s).includes(c.spends.first.raw));}finally{r.free();}
});
function forkAfterSpend(c,removed){
 for(let i=0;i<removed;i++)mineFundingObservation(c.f,'first',{funding:false});
 const data=historyInputs(c),b=c.f.legs.first,height=b.tipHeight-removed;
 b.headers=b.headers.slice(0,height+1);b.blocks=b.blocks.slice(0,height);b.transactions=b.transactions.slice(0,height);b.tipHeight=height;
 const timestamp=Buffer.from(b.headers.at(-1),'hex').readUInt32LE(68)+601;
 mineFundingObservation(c.f,'first',{funding:false,timestamp});
 for(let i=0;i<removed;i++)mineFundingObservation(c.f,'first',{funding:false});
 data.proofs=settlementHistoryProofs(c,data.history);
 return data;
}
test('an orphaned historical tip blocks settlement approval while its spend stays confirmed',()=>{
 const c=fixture(),data=forkAfterSpend(c,3);
 for(const budget of ['0','3']){
  const q=request(c);q.first_recent_reorg_depth=budget;q.policy.first.max_recent_reorg_depth=budget;
  const r=review(c,q);
  try{assert.throws(()=>verifyHistory(r,c,data));assert.equal(JSON.parse(r.finish(c.f.now)).reorg_history,'caller_must_verify');}
  finally{r.free();}
 }
});
test('historical tip/work/height, exact inclusion and spent outpoint are authenticated, not imported from JSON',()=>{
 const c=fixture(),original=historyInputs(c);
 for(const change of [d=>d.history.first.anchors[0].tip.tip_hash='11'.repeat(32),d=>d.history.first.anchors[0].tip.tip_height='1',d=>d.history.first.anchors[0].tip.tip_chainwork='00'.repeat(32),d=>d.history.first.anchors[0].spending_txid=c.f.candidates.first.final.txid,d=>d.history.first.anchors[0].spending_height='1',d=>d.proofs.first[0].headers=['00'],d=>d.proofs.first[0].electrum.positions[0].block_hash='33'.repeat(32),
 d=>d.proofs.first=[],d=>d.proofs.second=structuredClone(d.proofs.first),
 d=>d.proofs.first[0].electrum.positions.push(d.proofs.first[0].electrum.positions[0])]){
  const d=structuredClone(original);change(d);const r=review(c);try{assert.throws(()=>verifyHistory(r,c,d));assert.equal(JSON.parse(r.finish(c.f.now)).reorg_history,'caller_must_verify');}finally{r.free();}
 }
});
test('faults, legacy unanchored counts and prior declared depths remain nonzero risk floors',()=>{
 const c=fixture(),original=historyInputs(c);
 for(const change of [d=>d.history.first.observation_fault=true,d=>d.history.first.unanchored_spend_count='1',d=>d.history.first.prior_reorg_depth='1']){
  const d=structuredClone(original);change(d);const denied=review(c);try{assert.throws(()=>verifyHistory(denied,c,d));}finally{denied.free();}
  const q=request(c);q.first_recent_reorg_depth='1';q.policy.first.max_recent_reorg_depth='1';const r=review(c,q);try{assert.equal(verifyHistory(r,c,d).first_verified_reorg_floor,'1');}finally{r.free();}
 }
});
test('a verified history digest cannot be replaced and historical schema is strictly bounded',()=>{
 const c=fixture(),original=historyInputs(c),r=review(c);try{const first=verifyHistory(r,c,original);const changed=structuredClone(original);changed.history.first.anchors=[];changed.proofs.first=[];assert.throws(()=>verifyHistory(r,c,changed));assert.equal(JSON.parse(r.finish(c.f.now)).recorded_history_digest,first.recorded_history_digest);}finally{r.free();}
 for(const change of [d=>d.history.first.prior_reorg_depth='01',d=>d.history.second.unanchored_spend_count='4294967296',d=>d.history.first.observation_fault='false',d=>d.history.first.extra=true,d=>d.history.first.anchors.push(structuredClone(d.history.first.anchors[0])),d=>d.history.first.anchors[0].tip.observed_at_utc=String(BigInt(c.f.now)+1n)]){
  const d=structuredClone(original);change(d);const p=review(c);try{assert.throws(()=>verifyHistory(p,c,d));}finally{p.free();}
 }
});

test('a transaction re-included on a different block cannot replace the retained settlement anchor',()=>{
 const c=fixture(),data=historyInputs(c),b=c.f.legs.first,h=b.tipHeight-1;
 b.headers=b.headers.slice(0,h+1);b.blocks=b.blocks.slice(0,h);b.transactions=b.transactions.slice(0,h);b.tipHeight=h;
 mineFundingObservation(c.f,'first',{funding:false,spend:c.spends.first,timestamp:Buffer.from(b.headers.at(-1),'hex').readUInt32LE(68)+601});
 data.proofs=settlementHistoryProofs(c,data.history);
 const q=request(c);q.first_recent_reorg_depth='1';q.policy.first.max_recent_reorg_depth='1';const r=review(c,q);
 try{
  assert.notEqual(JSON.parse(r.finish(c.f.now)).first.spend.block_hash,data.history.first.anchors[0].spending_block);
  assert.throws(()=>verifyHistory(r,c,data));
 }finally{r.free();}
});
test('valid historical transaction inclusion cannot impersonate a spender of the agreed funding output',()=>{
 const c=fixture(),data=historyInputs(c),b=c.f.legs.first,h=b.transactions.findIndex(txs=>txs.includes(c.f.candidates.first.final.signed_tx_hex))+1;
 assert(h>0);const a=data.history.first.anchors[0];a.spending_txid=c.f.candidates.first.final.txid;a.spending_height=String(h);a.spending_block=hash(b.headers[h]);
 const r=review(c);try{assert.throws(()=>verifyHistory(r,c,data));}finally{r.free();}
});
test('prior tips, invalid evidence, missing required null and duplicate JSON fields fail closed',()=>{
 const c=fixture(),original=historyInputs(c);
 for(const change of [d=>delete d.history.first.prior_tip,d=>d.history.first.prior_tip={...d.history.first.anchors[0].tip,tip_height:'0'},d=>d.proofs.first[0].blocks=[{block_hash:'11'.repeat(32),hex:'00'}],d=>d.history.first.anchors=Array(257).fill(d.history.first.anchors[0])]){
  const d=structuredClone(original);change(d);const r=review(c);try{assert.throws(()=>verifyHistory(r,c,d));}finally{r.free();}
 }
 const r=review(c);try{assert.throws(()=>r.verify_recorded_history(JSON.stringify(original.history),JSON.stringify(original.proofs).replace('"first":','"first":[],"first":'),c.f.now));assert.throws(()=>r.verify_recorded_history(' '.repeat(262145),JSON.stringify(original.proofs),c.f.now));assert.throws(()=>r.verify_recorded_history(JSON.stringify(original.history),' '.repeat(16002049),c.f.now));}finally{r.free();}
 const d=structuredClone(original);d.history.first.prior_tip=d.history.first.anchors[0].tip;const p=review(c);try{assert.equal(verifyHistory(p,c,d).first_verified_reorg_floor,'0');}finally{p.free();}
});

test('every independent prior tip and repeated spend observation is verified without replacing older paths',()=>{
 const c=fixture(),old=historyInputs(c);mineFundingObservation(c.f,'first',{funding:false});const newer=historyInputs(c),d=structuredClone(old);
 d.history.first.prior_tips=[newer.history.first.anchors[0].tip];
 d.history.first.anchors.push(newer.history.first.anchors[0]);d.proofs=settlementHistoryProofs(c,d.history);const r=review(c);try{assert.equal(verifyHistory(r,c,d).first_verified_reorg_floor,'0');}finally{r.free();}
 for(const mutate of [x=>x.history.first.prior_tips.push(x.history.first.prior_tips[0]),x=>x.history.first.prior_tip=x.history.first.prior_tips[0],x=>x.history.first.prior_tips=null,x=>x.history.first.prior_tips=Array(257).fill(x.history.first.prior_tips[0]),x=>x.proofs.first[0].electrum.positions.splice(1,1),x=>x.history.first.anchors.push(x.history.first.anchors[1])]){
  const bad=structuredClone(d);mutate(bad);const p=review(c);try{assert.throws(()=>verifyHistory(p,c,bad));}finally{p.free();}
 }
});

test('an orphaned prior tip blocks approval even without a spend anchor',()=>{
 const c=fixture(),d=forkAfterSpend(c,4);d.history.first.prior_tips=[d.history.first.anchors[0].tip];d.history.first.anchors=[];
 const denied=review(c);try{assert.throws(()=>verifyHistory(denied,c,d));}finally{denied.free();}
 const q=request(c);q.first_recent_reorg_depth='4';q.policy.first.max_recent_reorg_depth='4';const r=review(c,q);try{assert.throws(()=>verifyHistory(r,c,d));}finally{r.free();}
});


test('approval tolerates advancing UTC while historical inventory remains bound after order cancellation',()=>{
 for(const branch of ['redeem','refund']){
  const c=fixture('SELL','maker',[branch,branch]),r=review(c),raw=inventory(c);
  const cancel=signRiskEvent(c.f.context.order,e=>{e.message_type='CANCEL';e.nonce='af'.repeat(32);e.payload={order_id:c.f.context.order.event_id,revision:'1',previous_update_id:c.f.context.order.event_id,reason_code:'maker-cancel'};},1);
  const closed=JSON.parse(w.prepare_browser_order_control(raw,JSON.stringify(cancel),c.f.context.now_utc)).ledger_json;
  try{verifyHistory(r,c,historyInputs(c));const req=JSON.parse(r.inventory_resolution_request(closed,JSON.stringify(inventoryBinding()),c.f.now)),record={...req.record,key_proof:recoveryProof(req.body.keys,req.context)};
   const prepared=JSON.parse(r.prepare_inventory_resolution(closed,JSON.stringify(record),String(BigInt(c.f.now)+1n))),l=JSON.parse(prepared.ledger_json);
   assert.equal(l.closed,true);assert.equal(l.reserved_amount,'0');assert.equal(l.remaining_amount,branch==='redeem'?'0':'100000000');assert.equal(l.entries.at(-1).recorded_at_utc,String(BigInt(c.f.now)+1n));
   assert.equal(w.validate_browser_order_ledger(prepared.ledger_json,String(BigInt(c.f.now)+3600n)),prepared.ledger_json);
  }finally{r.free();}
 }
});
test('inventory certificates cannot change approval context, chain evidence, outcome or exact predecessor',()=>{
 const c=fixture(),r=review(c),raw=inventory(c);try{
  verifyHistory(r,c,historyInputs(c));const req=JSON.parse(r.inventory_resolution_request(raw,JSON.stringify(inventoryBinding()),c.f.now)),record={...req.record,key_proof:recoveryProof(req.body.keys,req.context)};
  for(const change of [x=>x.format='other',x=>x.context='00'.repeat(32),x=>x.body.ledger_digest='11'.repeat(32),x=>x.body.binding.source_digest='22'.repeat(32),x=>x.body.review.first.tip_hash='33'.repeat(32),x=>x.body.review.policy.first.min_confirmations='0',x=>x.body.review.outcome='refunded',x=>x.body.review.secret_hex='07'.repeat(32),x=>x.body.resolution='CancelConfirmed',x=>x.body.extra=true,x=>x.extra=true,x=>x.body.expires_at_utc=String(BigInt(c.f.now)+31n)]){
   const bad=structuredClone(record);change(bad);assert.throws(()=>r.prepare_inventory_resolution(raw,JSON.stringify(bad),c.f.now));
  }
  const data=historyInputs(c);for(const n of ['first','second'])mineFundingObservation(c.f,n,{funding:false});data.proofs=settlementHistoryProofs(c,data.history);const fresh=review(c);try{verifyHistory(fresh,c,data);assert.throws(()=>fresh.prepare_inventory_resolution(raw,JSON.stringify(record),c.f.now));}finally{fresh.free();}
 }finally{r.free();}
});

test('a fresh opaque review at the same chain tips can revalidate approval without renewing the original deadline',()=>{
 const c=fixture(),r=review(c),raw=inventory(c),data=historyInputs(c);let req;
 try{verifyHistory(r,c,data);req=JSON.parse(r.inventory_resolution_request(raw,JSON.stringify(inventoryBinding()),c.f.now));}finally{r.free();}
 const record={...req.record,key_proof:recoveryProof(req.body.keys,req.context)};
 c.f.now=String(BigInt(c.f.now)+1n);data.proofs=settlementHistoryProofs(c,data.history);const fresh=review(c);
 try{verifyHistory(fresh,c,data);const prepared=JSON.parse(fresh.prepare_inventory_resolution(raw,JSON.stringify(record),c.f.now));assert.equal(JSON.parse(prepared.ledger_json).reserved_amount,'0');
  assert.equal(JSON.parse(JSON.parse(prepared.ledger_json).entries.at(-1).record_json).body.expires_at_utc,req.body.expires_at_utc);
  assert.throws(()=>fresh.prepare_inventory_resolution(raw,JSON.stringify(record),String(BigInt(req.body.expires_at_utc)+1n)));
 }finally{fresh.free();}
});
