import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash,createCipheriv} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import canonicalize from 'canonicalize';
import {hchacha20} from '../regtest/checkpoint_crypto.mjs';
import {openPreparedCandidate,verifyCompetitionPolicy,verifyProtectiveApprovals,verifyRefundPinning,verifyAffordableDescendant,verifyProtectiveDispatchFaults,verifyPersistentPinning} from '../regtest/verify_native_refund_competition.mjs';

const hash=b=>createHash('sha256').update(b).digest('hex');
function fixture(keyByte=41,change=()=>{}) {
 const trade='aa'.repeat(32),candidate={txid:'bb'.repeat(32),raw_hex:'abcd'};
 const state={funding_released:true,observed_secret:{},queued_first_redeem:candidate};change(state);
 const seal=(aad,value)=>{
  const nonce=Buffer.alloc(24,3),cipher=createCipheriv('chacha20-poly1305',hchacha20(Buffer.alloc(32,keyByte),nonce.subarray(0,16)),Buffer.concat([Buffer.alloc(4),nonce.subarray(16)]));
  cipher.setAAD(Buffer.from(JSON.stringify(aad)));
  return Buffer.concat([nonce,cipher.update(JSON.stringify(value)),cipher.final(),cipher.getAuthTag()]).toString('hex');
 };
 const id='redeem:'+candidate.txid;
 const rows=[7,[[trade,12,seal(['state',trade,12],state)]],[[trade,id,seal(['action',trade,id],{type:'BROADCAST_REDEEM',...candidate}),0]]];
 const digest=hash(Buffer.from(JSON.stringify(rows)));
 return {trade,candidate,disk:{sealed_rows:rows,writer_epoch:7,actual_digest:digest,current_digest:digest,pending:null}};
}
test('prepared native candidate is authenticated against the exact unsent outbox',()=>{
 for(const key of [41,42]) {
  const f=fixture(key);assert.deepEqual(openPreparedCandidate(f.disk,key,f.trade),f.candidate);
  assert.throws(()=>openPreparedCandidate(f.disk,83-key,f.trade));
  const changed=structuredClone(f.disk);changed.sealed_rows[2][0][3]=1;
  changed.actual_digest=changed.current_digest=hash(Buffer.from(JSON.stringify(changed.sealed_rows)));
  assert.throws(()=>openPreparedCandidate(changed,key,f.trade));
  assert.throws(()=>openPreparedCandidate(f.disk,key,'cc'.repeat(32)));
 }
});
test('recovery isolation, funding permission and current checkpoint cannot be bypassed',()=>{
 for(const change of [s=>{s.recovery_only=true;},s=>{s.funding_released=false;},s=>{delete s.observed_secret;}]) {
  const f=fixture(41,change);assert.throws(()=>openPreparedCandidate(f.disk,41,f.trade));
 }
 const f=fixture();f.disk.pending=['previous','next'];assert.throws(()=>openPreparedCandidate(f.disk,41,f.trade));
});
test('node RBF acceptance is distinct from native runtime broadcast',()=>{
 const e={mode:'always',refund:{txid:'aa'.repeat(32)},native:{txid:'bb'.repeat(32)},
  pool_before:['aa'.repeat(32)],pool_after_native:['aa'.repeat(32)],
  chain_utxo:{confirmations:1},mempool_utxo:null,
  native_preflight:{txid:'bb'.repeat(32),allowed:true},native_dispatch:{error:'Backend',signer_calls:0},
  native_broadcast_delta:0};
 assert.deepEqual(verifyCompetitionPolicy(e),{node_replacement_allowed:true,native_replacement_performed:false});
 for(const change of [x=>{x.native_broadcast_delta=1;},x=>{x.chain_utxo=null;},x=>{x.pool_after_native=[];},x=>{x.native_preflight.txid=x.refund.txid;}]) {
  const copy=structuredClone(e);change(copy);assert.throws(()=>verifyCompetitionPolicy(copy));
 }
 const never={...e,mode:'never',native_preflight:{txid:e.native.txid,allowed:false,'reject-reason':'txn-mempool-conflict'}};
 assert.equal(verifyCompetitionPolicy(never).node_replacement_allowed,false);
});
test('CLI refusal does not print the decrypted candidate witness',()=>{
 const f=fixture(41,s=>{s.queued_first_redeem={...s.queued_first_redeem,raw_hex:'ee'.repeat(96)};});
 const result=spawnSync(process.execPath,['tests/regtest/verify_native_refund_competition.mjs','--native-candidate'],
  {input:JSON.stringify({disk:f.disk,key_byte:41,trade_id:f.trade}),encoding:'utf8'});
 assert.equal(result.status,1);assert.equal(result.stdout,'');
 assert.doesNotMatch(result.stderr,/e{32}/);
 assert.match(result.stderr,/native refund competition verification rejected/);
});

test('protective approvals bind the separate operation and reject replay or fee weakening',()=>{
 const tag='Purity/LocalEmergencyFirstRedeemRefundReplacementDispatch/v1';
 const digest=body=>{const t=createHash('sha256').update(tag).digest();return hash(Buffer.concat([t,t,Buffer.from(canonicalize(body))]));};
 const terms={trade_id:'aa'.repeat(32),first:{fee_cap:'1000',chain_profile:'dd'.repeat(32),refund_locktime:'1800000000'}};
 const e={mode:'always',native:{txid:'bb'.repeat(32)},refund:{txid:'cc'.repeat(32)},
  preparation:{first_redeem_fee_sat:560},protective_dispatch:{no_signing_key_supplied:true,broadcast_delta:1,
   rejected:[{mode:'max_fee_sat',exit_code:1,stdout_empty:true},{mode:'min_fee_increment_sat',exit_code:1,stdout_empty:true}]}};
 const packet=(nonce,code,approved)=>{
  const body={operation:'emergency_first_redeem_refund_replacement_dispatch',approval_nonce:nonce.repeat(32),
   max_fee_sat:'1000',min_fee_increment_sat:'100',candidate:{trade_id:terms.trade_id,txid:e.native.txid,fee_sat:'560',
    new_trades_allowed:false,other_chain_checked:false,chain:{tip:{chain_profile:terms.first.chain_profile,mtp:'1800000001'},
     status:{state:'mempool_spend',txid:e.refund.txid,refund:true},refund_mature:true},
    replacement:{previous_txid:e.refund.txid,previous_fee_sat:'150',package_fee_sat:'150',package_count:'1',min_fee_increment_sat:'100',rbf:'always'}}};
  return {exit_code:code,review:{review:body,context:digest(body)},result:approved?{dispatch:{state:'broadcast',outcome:{state:'accepted',txid:e.native.txid}}}:code?null:{dispatch:{state:'not_approved'}}};
 };
 for(const [i,mode] of ['deny','wrong_context','stale_context','approval_tip','approval_writer'].entries()) {
  e.protective_dispatch.rejected.push({mode,...packet(String(i+1).padStart(2,'0'),i>=3?1:0,false)});
 }
 e.protective_dispatch.sent=packet('06',0,true);
 assert.equal(verifyProtectiveApprovals(e,terms),6);
 const packageCase=structuredClone(e);packageCase.protective_dispatch.affordable_descendant={};
 const body=packageCase.protective_dispatch.sent.review.review;
 body.candidate.replacement.package_fee_sat='400';body.candidate.replacement.package_count='2';
 packageCase.protective_dispatch.sent.review.context=digest(body);
 assert.equal(verifyProtectiveApprovals(packageCase,terms),6);
 for(const change of [p=>{p.protective_dispatch.broadcast_delta=0;},
  p=>{p.protective_dispatch.sent.review.review.candidate.txid=p.refund.txid;},
  p=>{p.protective_dispatch.sent.review=p.protective_dispatch.rejected[2].review;},
  p=>{p.protective_dispatch.sent.review.review.candidate.replacement.package_fee_sat='500';},
  p=>{p.protective_dispatch.sent.review.review.operation='emergency_first_redeem_dispatch';}]) {
  const bad=structuredClone(e);change(bad);assert.throws(()=>verifyProtectiveApprovals(bad,terms));
 }
});


import {secp256k1} from '@noble/curves/secp256k1.js';
function pinningFixture(childFee=1000) {
 const key=Buffer.alloc(32);key[31]=10;
 const pub=Buffer.from(secp256k1.getPublicKey(key,true));
 const pkh=createHash('ripemd160').update(createHash('sha256').update(pub).digest()).digest();
 const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;};
 const u64=n=>{const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;};
 const sha=b=>createHash('sha256').update(b).digest(),double=b=>sha(sha(b));
 const field=b=>Buffer.concat([Buffer.from([b.length]),b]);
 const e={preparation:{first_redeem_fee_sat:560},native:{txid:'bb'.repeat(32)},refund:{txid:'aa'.repeat(32),fee_sat:'150',amount_sat:'100000',destination:'0014'+pkh.toString('hex')}};
 const outpoint=Buffer.concat([Buffer.from(e.refund.txid,'hex').reverse(),u32(0)]);
 const version=u32(2),sequence=u32(0xfffffffd),lock=u32(0),destination=Buffer.from('0014'+'cc'.repeat(20),'hex');
 const output=Buffer.concat([u64(100000-childFee),field(destination)]);
 const code=Buffer.concat([Buffer.from('76a914','hex'),pkh,Buffer.from('88ac','hex')]);
 const sighash=double(Buffer.concat([version,double(outpoint),double(sequence),outpoint,field(code),u64(100000),sequence,double(output),lock,u32(1)]));
 const signature=Buffer.concat([secp256k1.sign(sighash,key,{prehash:false,lowS:true,format:'der'}),Buffer.from([1])]);
 const input=Buffer.concat([outpoint,Buffer.from([0]),sequence]);
 const base=Buffer.concat([version,Buffer.from([1]),input,Buffer.from([1]),output,lock]);
 const raw=Buffer.concat([version,Buffer.from([0,1,1]),input,Buffer.from([1]),output,Buffer.from([2]),field(signature),field(pub),lock]);
 const child={txid:Buffer.from(double(base)).reverse().toString('hex'),raw_hex:raw.toString('hex'),fee_sat:String(childFee),destination:destination.toString('hex'),
  prevout:{txid:e.refund.txid,vout:'0',amount_sat:e.refund.amount_sat,script_pubkey:e.refund.destination}};
 const terms={trade_id:'dd'.repeat(32),first:{fee_cap:'1000',chain_profile:'ee'.repeat(32),refund_locktime:'1800000000'}};
 const packet=nonce=>{
  const review={operation:'emergency_first_redeem_refund_replacement_dispatch',approval_nonce:nonce.repeat(32),max_fee_sat:'1000',min_fee_increment_sat:'100',
   candidate:{trade_id:terms.trade_id,txid:e.native.txid,fee_sat:'560',new_trades_allowed:false,other_chain_checked:false,
    chain:{tip:{hash:'ff'.repeat(32),chain_profile:terms.first.chain_profile,mtp:'1800000001'},refund_mature:true,status:{state:'mempool_spend',txid:e.refund.txid,refund:true}},
    replacement:{previous_txid:e.refund.txid,previous_fee_sat:'150',package_fee_sat:'150',package_count:'1',min_fee_increment_sat:'100',rbf:'always'}}};
  const tag=sha(Buffer.from('Purity/LocalEmergencyFirstRedeemRefundReplacementDispatch/v1'));
  return {exit_code:1,result:null,review:{review,context:sha(Buffer.concat([tag,tag,Buffer.from(canonicalize(review))])).toString('hex')}};
 };
 const pool=[e.refund.txid,child.txid].sort();
 const sealed=[1,[],[]],d=hash(Buffer.from(JSON.stringify(sealed))),snapshot={sealed_rows:sealed,pending:null,actual_digest:d,current_digest:d};
 const scenarios=['high_fee_descendant','approval_descendant','post_admission_descendant'].map((mode,i)=>({mode,
  entry:{descendantcount:2,fees:{base:0.0000015,descendant:0.0000115}},pool_after:pool,
  broadcast_delta:0,signer_calls:0,state_preserved:true,tip_unchanged:true,before:snapshot,after:snapshot,rpc_methods:i===2?['testmempoolaccept','getrawmempool']:[],
  result:i?packet(i===1?'01':'02'):{exit_code:1,stdout_empty:true},
  admission_allowed:i===2,hook_triggered:i===2}));
 e.protective_dispatch={before:snapshot,pinning:{scope:'native-refund-descendant-pinning-v1',child,scenarios,
  reset_tip_hashes:['ff'.repeat(32),'ff'.repeat(32),'ff'.repeat(32)],pool_restored:[e.refund.txid],
  candidate_preserved:true,recovery_only:true,pending_count:0},rejected:[]};
 return {e,terms};
}
test('pinning verifier binds signed child package fee and both approval race windows',()=>{
 const {e,terms}=pinningFixture();assert.equal(verifyRefundPinning(e,terms),3);
});
test('pinning verifier rejects child amounts signatures fee evidence and unauthorized broadcasts',()=>{
 for(const mutate of [
  e=>{e.protective_dispatch.pinning.child.prevout.amount_sat='100001';},
  e=>{e.protective_dispatch.pinning.child.fee_sat='999';},
  e=>{e.protective_dispatch.pinning.child.txid='00'.repeat(32);},
  e=>{e.protective_dispatch.pinning.scenarios[0].entry.fees.descendant=0.0000015;},
  e=>{e.protective_dispatch.pinning.scenarios[1].broadcast_delta=1;},
  e=>{e.protective_dispatch.pinning.scenarios[2].hook_triggered=false;},
  e=>{e.protective_dispatch.pinning.scenarios[2].admission_allowed=false;},
  e=>{e.protective_dispatch.pinning.scenarios[2].result.review=e.protective_dispatch.pinning.scenarios[1].result.review;},
  e=>{e.protective_dispatch.pinning.reset_tip_hashes[1]='00'.repeat(32);},
  e=>{e.protective_dispatch.pinning.scenarios[1].state_preserved=false;},
 ]) {
  const {e,terms}=pinningFixture();mutate(e);assert.throws(()=>verifyRefundPinning(e,terms));
 }
});


function affordableFixture() {
 const {e,terms}=pinningFixture();
 const child=pinningFixture(250).e.protective_dispatch.pinning.child;
 const tagText='Purity/LocalEmergencyFirstRedeemRefundReplacementDispatch/v1';
 const packet=(nonce,state)=>{
  const b={operation:'emergency_first_redeem_refund_replacement_dispatch',approval_nonce:nonce.repeat(32),max_fee_sat:'1000',min_fee_increment_sat:'100',
   candidate:{trade_id:terms.trade_id,txid:e.native.txid,fee_sat:'560',new_trades_allowed:false,other_chain_checked:false,
    chain:{tip:{chain_profile:terms.first.chain_profile,mtp:'1800000001'},refund_mature:true,status:{state:'mempool_spend',txid:e.refund.txid,refund:true}},
    replacement:{previous_txid:e.refund.txid,previous_fee_sat:'150',package_fee_sat:'400',package_count:'2',min_fee_increment_sat:'100',rbf:'always'}}};
  const tag=createHash('sha256').update(tagText).digest();
  return {exit_code:0,review:{review:b,context:hash(Buffer.concat([tag,tag,Buffer.from(canonicalize(b))]))},result:{dispatch:state==='broadcast'?{state,outcome:{state:'accepted',txid:e.native.txid}}:{state}}};
 };
 e.protective_dispatch.rejected.push({review:e.protective_dispatch.pinning.scenarios[2].result.review});
 e.protective_dispatch.sent=packet('03','broadcast');
 e.protective_dispatch.affordable_descendant={scope:'native-affordable-refund-descendant-v1',child,
  entry_before:{descendantcount:2,fees:{base:0.0000015,descendant:0.000004}},
  pool_before:[e.refund.txid,child.txid].sort(),pool_after:[e.native.txid],
  preflight:{txid:e.native.txid,allowed:true},previous_context:e.protective_dispatch.rejected.at(-1).review.context,stale_approval:packet('04','not_approved'),
  before:e.protective_dispatch.before,after:e.protective_dispatch.before,
  broadcast_delta:1,quote_delta:0,rpc_methods:['getmempoolentry','testmempoolaccept','sendrawtransaction']};
 return {e,terms};
}
test('affordable descendant verifier binds the complete package and exact signed candidate',()=>{
 const {e,terms}=affordableFixture();assert.equal(verifyAffordableDescendant(e,terms),250n);
});
test('affordable descendant verifier rejects stale approvals reprice and incomplete package evidence',()=>{
 for(const mutate of [
  e=>{e.protective_dispatch.affordable_descendant.child.prevout.amount_sat='100001';},
  e=>{e.protective_dispatch.affordable_descendant.child.fee_sat='251';},
  e=>{e.protective_dispatch.affordable_descendant.entry_before.descendantcount=1;},
  e=>{e.protective_dispatch.affordable_descendant.entry_before.fees.descendant=0.0000015;},
  e=>{e.protective_dispatch.affordable_descendant.quote_delta=1;},
  e=>{e.protective_dispatch.affordable_descendant.rpc_methods.push('signrawtransactionwithkey');},
  e=>{e.protective_dispatch.affordable_descendant.broadcast_delta=2;},
  e=>{e.protective_dispatch.affordable_descendant.pool_after.push(e.refund.txid);},
  e=>{e.protective_dispatch.affordable_descendant.stale_approval=e.protective_dispatch.sent;},
  e=>{e.protective_dispatch.sent.review=e.protective_dispatch.affordable_descendant.stale_approval.review;},
  e=>{e.protective_dispatch.affordable_descendant.preflight.allowed=false;},
 ]) {
  const {e,terms}=affordableFixture();mutate(e);assert.throws(()=>verifyAffordableDescendant(e,terms));
 }
});

function dispatchFaultFixture() {
 const {e,terms}=pinningFixture();const p=e.protective_dispatch;
 p.before=p.pinning.scenarios[0].before;
 const packet=(n,state,exit=0)=>{
  const r=structuredClone(p.pinning.scenarios[1].result);r.exit_code=exit;
  r.review.review.approval_nonce=n.toString(16).padStart(2,'0').repeat(32);
  const tag=Buffer.from(hash(Buffer.from('Purity/LocalEmergencyFirstRedeemRefundReplacementDispatch/v1')),'hex');
  r.review.context=hash(Buffer.concat([tag,tag,Buffer.from(canonicalize(r.review.review))]));
  r.result=exit?null:{dispatch:state};return r;
 };
 const scenarios=['unknown_before_send','unknown_after_accept','crash_before_send','crash_after_accept'].map((mode,i)=>{
  const delivered=i%2===1,crash=i>=2,observed={state:'observed',status:{state:'mempool_spend',txid:e.native.txid,refund:false}};
  return {mode,result:packet(10+i,{state:'broadcast',outcome:{state:'unknown',txid:e.native.txid}},crash?-9:0),
   fault_counts:{broadcast_calls:1,broadcast_forwarded:delivered?1:0},accepted_event:delivered,blocked_event:crash,
   pool_after_fault:[delivered?e.native.txid:e.refund.txid],pool_after_recovery:[e.native.txid],
   before:p.before,after_fault:p.before,after_recovery:p.before,state_preserved:true,tip_unchanged:true,
   restart:delivered?{dispatch:observed}:packet(20+i,{state:'not_approved'}),
   restart_broadcast_delta:0,recovery:delivered?null:packet(30+i,{state:'broadcast',outcome:{state:'accepted',txid:e.native.txid}}),
   recovery_broadcast_delta:delivered?0:1,rpc_methods:['testmempoolaccept','sendrawtransaction',...(!delivered?['testmempoolaccept','sendrawtransaction']:[])]};
 });
 p.dispatch_faults={scope:'native-protective-dispatch-faults-v1',scenarios,reset_tip_hashes:Array(4).fill('ff'.repeat(32)),
  pool_restored:[e.refund.txid],candidate_preserved:true,recovery_only:true,pending_count:0};
 return {e,terms};
}
test('isolated protective dispatch verifies unknown delivery and actual process crash recovery',()=>{
 const {e,terms}=dispatchFaultFixture();assert.equal(verifyProtectiveDispatchFaults(e,terms),4);
});
test('protective dispatch faults cannot invent delivery, auto retry, signatures or approval reuse',()=>{
 for(const change of [d=>{d.scenarios[0].fault_counts.broadcast_forwarded=1;},
  d=>{d.scenarios[1].pool_after_fault=[];},d=>{d.scenarios[2].result.exit_code=0;},
  d=>{d.scenarios[3].accepted_event=false;},d=>{d.scenarios[0].restart_broadcast_delta=1;},
  d=>{d.scenarios[1].recovery={};},d=>{d.scenarios[0].rpc_methods.push('signrawtransactionwithkey');},
  d=>{d.scenarios[2].recovery.review=d.scenarios[2].result.review;},
  d=>{d.scenarios[0].after_fault.pending=['old','new'];},d=>{d.reset_tip_hashes.pop();},
  d=>{d.scenarios[3].restart.dispatch.status.refund=true;}]) {
  const {e,terms}=dispatchFaultFixture();change(e.protective_dispatch.dispatch_faults);
  assert.throws(()=>verifyProtectiveDispatchFaults(e,terms));
 }
});

function persistentFixture() {
 const {e,terms}=pinningFixture();const child=e.protective_dispatch.pinning.child;
 const snapshot=e.protective_dispatch.before,pool=[e.refund.txid,child.txid].sort();
 const attempts=Array.from({length:4},(_,i)=>({tip:{blocks:112+i,bestblockhash:(i+1).toString(16).padStart(64,'0'),mediantime:1800000001+i},
  entry:{descendantcount:2,fees:{base:0.0000015,descendant:0.0000115}},pool,
  result:{exit_code:1,stdout_empty:true},ordinary:{recovery_only:true,pending_count:0,
   dispatch:{state:'observed',status:{state:'mempool_spend',txid:e.refund.txid,refund:true}}},
  before:snapshot,after:snapshot,broadcast_delta:0,quote_delta:0,rpc_methods:['getrawmempool','getmempoolentry']}));
 e.protective_dispatch={before:snapshot,after:snapshot,sent:null,broadcast_delta:0,
  persistent_pinning:{scope:'native-persistent-refund-pinning-v1',child,attempts,
   final:{recovery_only:true,pending_count:0,dispatch:{state:'observed',status:{state:'confirmed_spend',txid:e.refund.txid,refund:true,confirmations:1}}},
   final_before:snapshot,final_after:snapshot,final_broadcast_delta:0,final_quote_delta:0,
   final_methods:['getrawtransaction'],final_pool:[],native_preflight:{allowed:false,txid:e.native.txid},
   child_confirmed:{txid:child.txid,hex:child.raw_hex,blockhash:'ff'.repeat(32),confirmations:1}}};
 return {e,terms};
}
test('persistent pinning keeps signed package through four process retries and recognizes confirmed refund',()=>{
 for(const profile of ['aa','bb']){const {e,terms}=persistentFixture();terms.first.chain_profile=profile.repeat(32);assert.equal(verifyPersistentPinning(e,terms),4);}
});
test('persistent pinning cannot fake package clearing replacement success or secret/candidate mutation',()=>{
 for(const change of [e=>{e.protective_dispatch.persistent_pinning.attempts[1].pool=[e.refund.txid];},
  e=>{e.protective_dispatch.persistent_pinning.attempts[2].tip.blocks=112;},
  e=>{e.protective_dispatch.persistent_pinning.attempts[0].entry.fees.descendant=0.000004;},
  e=>{e.protective_dispatch.persistent_pinning.attempts[3].broadcast_delta=1;},
  e=>{e.protective_dispatch.persistent_pinning.attempts[0].quote_delta=1;},
  e=>{e.protective_dispatch.persistent_pinning.attempts[0].rpc_methods.push('signrawtransactionwithkey');},
  e=>{e.protective_dispatch.persistent_pinning.final.dispatch.status.refund=false;},
  e=>{e.protective_dispatch.persistent_pinning.final.recovery_only=false;},
  e=>{e.protective_dispatch.persistent_pinning.final_broadcast_delta=1;},
  e=>{e.protective_dispatch.persistent_pinning.native_preflight.allowed=true;},
  e=>{e.protective_dispatch.persistent_pinning.child.prevout.amount_sat='1';},
  e=>{e.protective_dispatch.persistent_pinning.final_pool=[e.native.txid];}]) {
  const {e,terms}=persistentFixture();change(e);assert.throws(()=>verifyPersistentPinning(e,terms));
 }
});
