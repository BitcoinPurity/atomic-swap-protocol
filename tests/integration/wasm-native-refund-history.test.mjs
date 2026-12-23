import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {createHash} from 'node:crypto';
import canonicalize from 'canonicalize';
import {nativeRefundHistory} from '../helpers/native-refund-history.mjs';
import {managedEnvironment} from '../helpers/managed-refunds.mjs';
const wasm=createRequire(import.meta.url)(process.env.PURITY_NATIVE_REFUND_WASM_MODULE??'../../target/wasm-node/purity_wasm.js');
function native(){assert.equal(typeof wasm.validate_browser_emergency_refund_history,'function','independent Native emergency/replacement history ABI required');return wasm.validate_browser_emergency_refund_history;}
function digest(tag,value){const h=createHash('sha256').update(tag).digest();return createHash('sha256').update(h).update(h).update(canonicalize(value)).digest('hex');}
function rehash(snapshot){const m=snapshot.private_material,contexts=new Map();for(const c of m.emergency_refunds){const old=c.context;c.context=digest(c.body.review.kind==='purity-browser-refund-replacement-v1'?'Purity/BrowserRefundReplacement/v1':'Purity/BrowserEmergencyRefund/v1',c.body.review);contexts.set(old,c.context);}for(const a of m.emergency_refund_attempts??[]){const old=a.context;a.body.candidate_context=contexts.get(a.body.candidate_context)??a.body.candidate_context;a.context=digest(a.body.kind==='purity-browser-refund-replacement-dispatch-v1'?'Purity/BrowserRefundReplacementDispatch/v1':'Purity/BrowserEmergencyRefundDispatch/v1',a.body);for(const d of m.emergency_refund_deliveries??[])if(d.attempt_context===old)d.attempt_context=a.context;}}

test('Native verifies original and replacement refund histories in both roles, sides and maker/taker mappings',async()=>{
 const check=native();for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second'])for(const replacement of [false,true]){
  const h=await nativeRefundHistory(side,party,leg,replacement),before=JSON.stringify(h.snapshot),r=JSON.parse(check(before,h.revision,h.epoch));
  assert.equal(r.format,'purity-browser-native-refund-history-v1');assert.equal(r.role,h.snapshot.state.role);assert.equal(r.trade_id,h.snapshot.trade_id);assert.equal(r.agreement_id,h.snapshot.agreement_id);assert.equal(r.local_author_pubkey,h.snapshot.private_material.local_author_pubkey);
  assert.equal(r.journal_revision,h.revision);assert.equal(r.writer_epoch,h.epoch);for(const k of ['candidate_count','attempt_count','delivery_count'])assert.equal(r[k],replacement?'2':'1');
  assert.equal(r.history_digest,digest('Purity/BrowserEmergencyRefundHistory/v1',{snapshot:h.snapshot,journal_revision:h.revision,writer_epoch:h.epoch}));
  for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(r[k],false);
  assert(!JSON.stringify(r).includes('signed_tx_hex'));assert(!JSON.stringify(r).includes('secret_hex'));assert.equal(JSON.stringify(h.snapshot),before);
 }
});
test('Native retains unspent replacement admission and staged/pending legacy histories',async()=>{
 const check=native(),h=await nativeRefundHistory('SELL','maker','first',true,'unspent');assert.equal(JSON.parse(check(JSON.stringify(h.snapshot),h.revision,h.epoch)).attempt_count,'2');
 const stage=structuredClone(h.snapshot);delete stage.private_material.emergency_refund_attempts;delete stage.private_material.emergency_refund_deliveries;assert.equal(JSON.parse(check(JSON.stringify(stage),h.revision,h.epoch)).delivery_count,'0');
 const pending=structuredClone(h.snapshot);delete pending.private_material.emergency_refund_deliveries;assert.equal(JSON.parse(check(JSON.stringify(pending),h.revision,h.epoch)).attempt_count,'2');
 for(const a of h.snapshot.private_material.emergency_refund_attempts)delete a.body.admission;rehash(h.snapshot);assert.throws(()=>check(JSON.stringify(h.snapshot),h.revision,h.epoch));
});
test('Native rejects consistently rehashed plan/signature/profile/timelock/origin mutations',async()=>{
 const check=native(),h=await nativeRefundHistory();
 for(const mutate of [c=>c.body.record.request_json=JSON.stringify({...JSON.parse(c.body.record.request_json),signature_hex:'00'}),c=>c.body.review.plan.template.signing_pubkey='02'+'00'.repeat(32),c=>c.body.review.plan.refund_locktime='0',c=>c.body.review.chain=c.body.review.chain==='purity'?'bitcoin':'purity',c=>c.body.review.origin.source_epoch='0',c=>c.body.review.node_hint.chain_utxo.coinbase=true,c=>c.body.review.writer_epoch='0']){
  const s=structuredClone(h.snapshot);mutate(s.private_material.emergency_refunds[0]);rehash(s);assert.throws(()=>check(JSON.stringify(s),h.revision,h.epoch));
 }
});
test('Native independently verifies replacement predecessor, full RBF package and dispatch fee semantics',async()=>{
 const check=native(),h=await nativeRefundHistory('SELL','maker','first',true);
 for(const mutate of [s=>s.private_material.emergency_refunds[1].body.review.predecessor.txid='00'.repeat(32),s=>s.private_material.emergency_refunds[1].body.review.node_hint.rbf='unknown',s=>s.private_material.emergency_refunds[1].body.review.package_hint.package_fee_sat='1000',s=>s.private_material.emergency_refunds[1].body.review.min_fee_increment_sat='501',s=>s.private_material.emergency_refund_attempts[1].body.max_fee_sat='999',s=>s.private_material.emergency_refund_attempts[1].body.assessment.required_fee_sat='0',s=>s.private_material.emergency_refund_attempts[1].body.admission='unspent']){
  const s=structuredClone(h.snapshot);mutate(s);rehash(s);assert.throws(()=>check(JSON.stringify(s),h.revision,h.epoch));
 }
});
test('Native rejects orphan, reversed, unknown financial family, counter and unsafe RPC histories',async()=>{
 const check=native(),h=await nativeRefundHistory('SELL','maker','first',true);
 for(const mutate of [s=>delete s.private_material.emergency_refunds,s=>s.private_material.emergency_refund_deliveries.reverse(),s=>s.private_material.emergency_refund_attempts.push(s.private_material.emergency_refund_attempts[0]),s=>s.private_material.emergency_refund_unknown={},s=>s.runtime.emergency_refund_dispatch={},s=>{const d=s.private_material.emergency_refund_deliveries[0];d.result={state:'rejected',txid:d.result.txid,code:9007199254740992};}]){
  const s=structuredClone(h.snapshot);mutate(s);assert.throws(()=>check(JSON.stringify(s),h.revision,h.epoch));
 }
 for(const [revision,epoch] of [['0','1'],['1048576','1'],[h.revision,'0'],[h.revision,'1048576']])assert.throws(()=>check(JSON.stringify(h.snapshot),revision,epoch));
});

test('Native accepts supported legacy admissions, safe rejected deliveries and no-raw fee assessments',async()=>{
 const check=native(),h=await nativeRefundHistory('BUY','taker','second',true);
 for(const a of h.snapshot.private_material.emergency_refund_attempts)delete a.body.admission;
 rehash(h.snapshot);assert.equal(JSON.parse(check(JSON.stringify(h.snapshot),h.revision,h.epoch)).attempt_count,'2');
 for(const code of [-9007199254740991,-26,0,9007199254740991]){
  const s=structuredClone(h.snapshot),d=s.private_material.emergency_refund_deliveries[0];d.result={state:'rejected',txid:d.result.txid,code};
  assert.equal(JSON.parse(check(JSON.stringify(s),h.revision,h.epoch)).delivery_count,'2');
 }
 const s=structuredClone(h.snapshot);for(const a of s.private_material.emergency_refund_attempts){
  const x=a.body.assessment,r=x.record,p=x.node_hint;
  x.node_hint={source:'core_fee_policy_hint',requested_blocks:p.requested_blocks,tip_hash:p.tip_hash,tip_height:p.tip_height,tip_mtp:r.tip_mtp,tip_chainwork:p.tip_chainwork,mempool_min_sat_per_kvb:'1500',relay_min_sat_per_kvb:'2000',estimate:{blocks:'3',sat_per_kvb:'2100'},funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false};
  x.effective_sat_per_kvb='2100';x.required_fee_sat=String((2100n*BigInt(r.vsize)+999n)/1000n);
 }
 rehash(s);assert.equal(JSON.parse(check(JSON.stringify(s),h.revision,h.epoch)).attempt_count,'2');
 for(const mutate of [x=>x.node_hint.secret_exposure_authorized=true,x=>x.node_hint.estimate.blocks='7',x=>x.effective_sat_per_kvb='1000',x=>x.required_fee_sat='1',x=>x.node_hint.relay_min_sat_per_kvb='10001',x=>x.node_hint.mempool_acceptance='allowed']){
  const bad=structuredClone(s);mutate(bad.private_material.emergency_refund_attempts[0].body.assessment);rehash(bad);assert.throws(()=>check(JSON.stringify(bad),h.revision,h.epoch));
 }
});

test('Native reconstructs an ordinary signed predecessor before a replacement',async()=>{
 const check=native(),e=await managedEnvironment(),first=await e.stage(),s=e.snapshot();
 delete s.private_material.emergency_refunds;
 s.private_material.queued_refund={format:'purity-browser-refund-queue-v1',writer_epoch:e.writer.epoch,queued_at_utc:e.f.now,record:first.body.record};
 e.replace(s);await e.stage(true);await e.dispatch();const h=await e.writer.read();
 assert.equal(JSON.parse(check(JSON.stringify(h.snapshot),h.revision,e.writer.epoch)).candidate_count,'1');
 for(const mutate of [s=>s.private_material.queued_refund.record.signed_tx_hex='00',s=>s.private_material.queued_refund.record.request_json=JSON.stringify({...JSON.parse(s.private_material.queued_refund.record.request_json),signature_hex:'00'}),s=>delete s.private_material.queued_refund]){
  const bad=structuredClone(h.snapshot);mutate(bad);assert.throws(()=>check(JSON.stringify(bad),h.revision,e.writer.epoch));
 }
});

test('Native rejects consistently rehashed malformed recorded funding observations',async()=>{
 const check=native(),h=await nativeRefundHistory();
 const mutations=[o=>o.tip_hash='bad',o=>o.tip_chainwork='00',o=>o.tip_height='0108',o=>o.funding.confirmations='0',o=>o.funding.creation_height='109',o=>o.funding.creation_block_hash='bad',o=>o.funding.confirmed_wtxid='bad',o=>o.funding.is_coinbase=true,o=>o.funding.confirmations='6',o=>o.network='mainnet',o=>o.source='relay',o=>o.format='other',o=>o.utxo_status='spent',o=>o.extra=true,o=>o.funding.extra=true,o=>o.observed_at_utc=String(BigInt(o.checked_at_utc)+1n)];
 for(const mutate of mutations){
  const s=structuredClone(h.snapshot);
  for(const c of s.private_material.emergency_refunds){mutate(c.body.review.plan.funding_observation);mutate(c.body.record.funding_observation);}
  for(const a of s.private_material.emergency_refund_attempts)mutate(a.body.assessment.record.funding_observation);
  for(const c of s.private_material.emergency_refunds){const o=c.body.review.plan.funding_observation,p=c.body.review.node_hint;for(const k of ['tip_hash','tip_height','tip_chainwork'])p[k]=o[k];for(const k of ['chain_utxo','mempool_utxo'])p[k].confirmations=o.funding.confirmations;}
  for(const a of s.private_material.emergency_refund_attempts){const o=a.body.assessment.record.funding_observation;for(const p of [a.body.node_hint,a.body.assessment.node_hint])for(const k of ['tip_hash','tip_height','tip_chainwork'])p[k]=o[k];for(const k of ['chain_utxo','mempool_utxo'])a.body.node_hint[k].confirmations=o.funding.confirmations;}
  rehash(s);assert.throws(()=>check(JSON.stringify(s),h.revision,h.epoch),String(mutate));
 }
});

test('Native preserves historical funding witness identity without granting new authority',async()=>{
 const check=native(),h=await nativeRefundHistory();
 for(const mode of ['legacy','different-confirmed-witness']){
  const s=structuredClone(h.snapshot);
  for(const c of s.private_material.emergency_refunds)for(const o of [c.body.record.funding_observation,c.body.review.plan.funding_observation]){
   if(mode==='legacy')delete o.funding.confirmed_wtxid;else o.funding.confirmed_wtxid='ab'.repeat(32);
  }
  const o=s.private_material.emergency_refund_attempts[0].body.assessment.record.funding_observation;
  if(mode==='legacy')delete o.funding.confirmed_wtxid;else o.funding.confirmed_wtxid='ab'.repeat(32);
  rehash(s);const r=JSON.parse(check(JSON.stringify(s),h.revision,h.epoch));assert.equal(r.funds_authorized,false);assert.equal(r.broadcast_authorized,false);
 }
});

test('Native requires independently authenticated zero-origin lineage for later funded refunds',async()=>{
 const check=native(),{unfundedEnvironment}=await import('../helpers/browser-unfunded-recovery.mjs'),{watchApprovalFixture}=await import('../helpers/browser-watch-resume-approval.mjs'),{prepareBrowserWatchResumeApproval}=await import('../../web/dist/watch-resume-approval.js'),{prepareBrowserRecoveryAuthorization}=await import('../../web/dist/recovery-authorization.js'),{recoveryProof}=await import('../helpers/recovery-keys.mjs'),{recoveryWasm}=await import('../helpers/browser-recovery-approval.mjs');
 for(const mode of ['ordinary','watch'])for(const leg of ['first','second']){
  const side=leg==='first'?'SELL':'BUY',e=await managedEnvironment(side,'maker',leg);
  const u=mode==='ordinary'?await unfundedEnvironment(side,'maker',leg==='first'?'Initiator':'Participant'):await watchApprovalFixture('locally-unfunded',side,'maker',leg);
  if(mode==='watch'){
   const s=u.saved();s.private_material.recovery_origin.source_revision='0';u.replace(s);
  }
  const p=mode==='ordinary'?await prepareBrowserRecoveryAuthorization(u.writer,recoveryWasm,{...u.options,proof_provider:r=>JSON.stringify(recoveryProof(r.keys,r.context)),approve:()=>true}):await prepareBrowserWatchResumeApproval(u.writer,recoveryWasm,u.options);
  const authorization=p.record;if(mode==='ordinary')p.close();const s=e.snapshot();assert.equal(s.private_material.signed_context_json,u.saved().private_material.signed_context_json);s.private_material.recovery_origin=authorization.body.origin;s.private_material.recovery_authorizations=[authorization];e.replace(s);
  await e.stage();await e.dispatch();const h=await e.writer.read();assert.equal(h.snapshot.private_material.recovery_origin.source_revision,'0');assert.equal(JSON.parse(check(JSON.stringify(h.snapshot),h.revision,e.writer.epoch)).candidate_count,'1');
  for(const mutate of [s=>delete s.private_material.recovery_authorizations,s=>s.private_material.recovery_authorizations[0].context='00'.repeat(32),s=>s.private_material.recovery_authorizations[0].key_proof={}]){
   const bad=structuredClone(h.snapshot);mutate(bad);assert.throws(()=>check(JSON.stringify(bad),h.revision,e.writer.epoch));
  }
 }
});

test('Native enforces archive limits, strict MTP, numeric bounds and original action chronology',async()=>{
 const check=native(),h=await nativeRefundHistory('SELL','maker','first',true),raw=JSON.stringify(h.snapshot);
 assert.throws(()=>check(raw.replace('"trade_id":','"trade_id":"duplicate","trade_id":'),h.revision,h.epoch));
 const deep=structuredClone(h.snapshot);let cursor=deep.private_material;for(let i=0;i<100;i++){cursor.note={};cursor=cursor.note;}
 assert.throws(()=>check(JSON.stringify(deep),h.revision,h.epoch));
 const large=structuredClone(h.snapshot);large.private_material.note='a'.repeat(8*1024*1024);assert.throws(()=>check(JSON.stringify(large),h.revision,h.epoch));
 for(const mutate of [s=>s.private_material.emergency_refunds.push(...Array(129).fill(s.private_material.emergency_refunds[0])),s=>s.private_material.emergency_refund_attempts.push(...Array(65).fill(s.private_material.emergency_refund_attempts[0])),s=>s.private_material.emergency_refunds.reverse(),s=>s.private_material.emergency_refund_attempts.reverse(),s=>s.private_material.emergency_refunds[0].body.review.plan.tip_mtp=s.private_material.emergency_refunds[0].body.review.plan.refund_locktime,s=>s.private_material.emergency_refunds[0].body.record.tip_mtp=s.private_material.emergency_refunds[0].body.record.refund_locktime,s=>s.private_material.emergency_refunds[1].body.review.min_fee_increment_sat='18446744073709551616',s=>s.private_material.emergency_refunds[1].body.review.package_hint.package_count='257',s=>s.private_material.emergency_refund_attempts[0].body.journal_revision=s.private_material.emergency_refunds[0].body.review.journal_revision,s=>s.private_material.emergency_refund_attempts[0].body.expires_at_utc=String(BigInt(s.private_material.emergency_refund_attempts[0].body.expires_at_utc)+1n),s=>s.private_material.emergency_refund_deliveries[0].observed_at_utc='0',s=>s.private_material.emergency_refund_deliveries[0].result={state:'accepted',txid:s.private_material.emergency_refund_deliveries[0].result.txid,code:0}]){
  const s=structuredClone(h.snapshot);mutate(s);rehash(s);assert.throws(()=>check(JSON.stringify(s),h.revision,h.epoch));
 }
});
