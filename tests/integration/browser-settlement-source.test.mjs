import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {sourceEnvironment,settledSourceEnvironment} from '../helpers/browser-settlement-source.mjs';
import {recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
import {watchApprovalFixture} from '../helpers/browser-watch-resume-approval.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {prepareBrowserRecoveryApproval} from '../../web/dist/recovery-approval.js';
import {prepareBrowserWatchResumeApproval} from '../../web/dist/watch-resume-approval.js';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {projectSettlementSourceHistory} from '../../web/dist/settlement-source-history.js';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test.beforeEach(()=>assert.equal(typeof BrowserSwapWatcher.prototype.getSettlementSourceCatalogue,'function'));
async function setup(...args){return sourceEnvironment(...args);}
test('all eight mappings derive both native bindings and the whole current source without chain queries or money authority',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await setup(side,party,leg),before=await e.writer.read(),w=e.watcher(),c=await w.getSettlementSourceCatalogue();
  assert.equal(c.format,'purity-browser-settlement-source-v1');assert.equal(c.state_digest,recoveryDigest('Purity/LocalRecoveryState/v1',before.snapshot));
  assert.equal(c.journal_revision,before.revision);assert.equal(c.writer_epoch,e.writer.epoch);assert.equal(c.role,before.snapshot.state.role);
  for(const n of ['first','second']){assert.equal(c.contracts[n].leg,n);assert.equal(c.contracts[n].outpoint_txid,e.f.candidates[n].final.txid);assert.equal(c.contracts[n].chain_profile,e.f.context.accept.payload.settlement[n].chain_profile);assert(Object.isFrozen(c.contracts[n]));}
  assert.deepEqual(c.current_watch,before.snapshot.runtime.watch);assert.deepEqual(c.recovery_authorizations,[]);assert.deepEqual(c.funding_spends,[]);
  const {source_digest,...body}=c;assert.equal(source_digest,recoveryDigest('Purity/BrowserSettlementSourceCatalogue/v1',body));
  for(const n of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(c[n],false);
  assert(Object.isFrozen(c)&&Object.isFrozen(c.current_watch.legs.first.known_spends));assert.deepEqual(await e.writer.read(),before);assert.deepEqual(e.calls,[]);await assert.rejects(w.getSettlementSourceCatalogue());
 }
});
test('all own confirmed spends and tips survive source selection without exposing unrelated private fields',async()=>{
 const e=await setup('SELL','maker','first',true),before=await e.writer.read(),c=await e.watcher().getSettlementSourceCatalogue();
 assert.deepEqual(c.funding_spends,[{source:'funding_spend_1',record:before.snapshot.private_material.funding_spend_1}]);
 const confirmations=Object.keys(before.snapshot.private_material).filter(k=>k.startsWith('funding_confirmation_')).sort((a,b)=>Number(a.split('_').at(-1))-Number(b.split('_').at(-1)));
 assert.deepEqual(c.funding_confirmations,confirmations.map(source=>({source,observation:before.snapshot.private_material[source].observation})));
 assert.deepEqual(c.current_watch.legs.first.known_spends,before.snapshot.runtime.watch.legs.first.known_spends);assert(c.current_watch.legs.first.known_spends[0].first_tip);
 assert.deepEqual(c.funding_status.observation,before.snapshot.runtime.funding_observation);assert.equal(c.funding_status.lost,false);
 assert.equal('private_material' in c,false);assert.equal('candidates' in c,false);assert.deepEqual(e.calls,[]);assert.deepEqual(await e.writer.read(),before);
});
test('every signed archived watch remains present even when the current watch no longer contains its spend',async()=>{
 const e=await watchApprovalFixture('funded','SELL','maker','second'),approved=structuredClone((await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options)).record),s=e.saved(),watch=approved.body.watch_review.preserved_watch;
 const out=approved.body.watch_review.review.chains.first.contract.funding;
 watch.legs.first.known_outputs=[{txid:out.txid,vout:out.vout,amount_sat:out.amount_sat,script_pubkey:out.script_pubkey,creation_height:out.creation_height,creation_block_hash:out.creation_block_hash,is_coinbase:out.is_coinbase}];
 watch.legs.first.known_spends=[{outpoint_txid:out.txid,outpoint_vout:out.vout,txid:'ab'.repeat(32),block_hash:'cd'.repeat(32),height:out.creation_height}];
 approved.context=recoveryDigest('Purity/LocalWatchResumeAuthorization/v1',approved.body);approved.key_proof=recoveryProof(approved.body.keys,approved.context);
 const ordinary=structuredClone((await prepareBrowserRecoveryApproval(e.writer,wasm,{...e.options,scope:undefined})).record);ordinary.body.review.journal_revision=String(BigInt(approved.body.watch_review.review.journal_revision)+1n);ordinary.context=recoveryDigest('Purity/LocalRecoveryAuthorization/v1',ordinary.body);ordinary.key_proof=recoveryProof(ordinary.body.keys,ordinary.context);
 const later=structuredClone(approved);later.body.watch_review.review.journal_revision=String(BigInt(ordinary.body.review.journal_revision)+1n);later.body.nonce='ef'.repeat(32);later.body.watch_review.preserved_watch.legs.first.known_spends[0].first_tip={tip_hash:later.body.risk.chains.first.tip.tip_hash,tip_height:later.body.risk.chains.first.tip.height,tip_chainwork:later.body.risk.chains.first.tip.chainwork,observed_at_utc:later.body.watch_review.preserved_watch.checked_at_utc};later.context=recoveryDigest('Purity/LocalWatchResumeAuthorization/v1',later.body);later.key_proof=recoveryProof(later.body.keys,later.context);
 s.private_material.recovery_authorizations=[approved,ordinary,later];e.replace(s);const revision=String(BigInt(later.body.watch_review.review.journal_revision)+1n),writer={...e.writer,read:async()=>({revision,snapshot:structuredClone(s)})};
 const w=new BrowserSwapWatcher(writer,s.private_material.signed_context_json,s.private_material.local_author_pubkey,wasm,e.readers,{clock:()=>e.f.now});e.calls.length=0;const c=await w.getSettlementSourceCatalogue();
 assert.deepEqual(c.recovery_authorizations,[approved,ordinary,later]);assert.deepEqual(c.recovery_authorizations[2].body.watch_review.preserved_watch.legs.first.known_spends[0].first_tip,later.body.watch_review.preserved_watch.legs.first.known_spends[0].first_tip);assert.equal(c.current_watch.legs.first.known_spends.length,0);assert.equal(c.recovery_authorizations[0].body.watch_review.preserved_watch.legs.first.known_spends.length,1);
 assert.equal('first_tip' in c.recovery_authorizations[0].body.watch_review.preserved_watch.legs.first.known_spends[0],false);assert(Object.isFrozen(c.recovery_authorizations[0].body.watch_review.preserved_watch));assert.deepEqual(e.calls,[]);
 const projected=projectSettlementSourceHistory(c);assert.equal(projected.first.unanchored_spend_count,'1');assert(projected.first.anchors.some(a=>a.spending_txid==='ab'.repeat(32)&&a.spending_block==='cd'.repeat(32)));assert(projected.first.prior_tips.some(t=>t.tip_hash===later.body.risk.chains.first.tip.tip_hash));assert(Object.isFrozen(projected.first.anchors));
 s.private_material.recovery_authorizations[0].body.watch_review.preserved_watch.legs.first.reorg_seen=true;
 await assert.rejects(new BrowserSwapWatcher(writer,s.private_material.signed_context_json,s.private_material.local_author_pubkey,wasm,e.readers,{clock:()=>e.f.now}).getSettlementSourceCatalogue());assert.deepEqual(e.calls,[]);
});
test('missing peer commitments, orphan histories and invalid saved notices fail without fresh chain reads',async()=>{
 const e=await setup(),original=e.saved();
 for(const change of [s=>delete s.private_material.private_peer_funding_notice,s=>s.private_material.private_peer_funding_notice.txid='ab'.repeat(32),s=>s.private_material.funding_spend_2={},s=>s.private_material.queued_cancel={},s=>s.private_material.recovery_authorizations=[{}]]){
  const s=structuredClone(original);change(s);e.replace(s);await assert.rejects(e.watcher().getSettlementSourceCatalogue());assert.deepEqual(e.calls,[]);
 }
});
test('source selection rejects changed revisions, writer epochs, cancellations and expired clocks without partial output',async()=>{
 const e=await setup(),before=await e.writer.read(),snapshot=before.snapshot;
 for(const mode of ['revision','epoch','cancel','expiry']){
  let reads=0,time=e.f.now;const stop=new AbortController(),writer={...e.writer,read:async()=>{reads++;if(reads===2){if(mode==='epoch')writer.epoch='2';if(mode==='cancel')stop.abort();if(mode==='expiry')time=String(BigInt(time)+31n);}return {...structuredClone(before),revision:mode==='revision'&&reads>1?String(BigInt(before.revision)+1n):before.revision};}};
  await assert.rejects(new BrowserSwapWatcher(writer,snapshot.private_material.signed_context_json,snapshot.private_material.local_author_pubkey,wasm,e.readers,{clock:()=>time}).getSettlementSourceCatalogue(stop.signal));assert.deepEqual(e.calls,[]);
 }
 await assert.rejects(new BrowserSwapWatcher(e.writer,snapshot.private_material.signed_context_json,snapshot.private_material.local_author_pubkey,wasm,e.readers,{clock:()=> '18446744073709551615'}).getSettlementSourceCatalogue());assert.deepEqual(e.calls,[]);
});
test('invalid standalone funding risk flags cannot be normalized into a clean catalogue',async()=>{
 const e=await setup(),original=e.saved();
 for(const change of [s=>s.runtime.funding_confirmation_lost='true',s=>s.runtime.funding_confirmation_risk_round='01',s=>s.runtime.funding_confirmation_risk_round=String(BigInt(s.runtime.watch.round)+1n)]){
  const s=structuredClone(original);change(s);e.replace(s);await assert.rejects(e.watcher().getSettlementSourceCatalogue());assert.deepEqual(e.calls,[]);
 }
});

async function settled(...args){return settledSourceEnvironment(...args);}
test('journal settlement stops at the chain tip if the configured service returns a legacy source',async()=>{
 const e=await settled();e.onQuery(()=>undefined);e.useLegacySource();
 await assert.rejects(e.watcher().withSettlementReview(e.parameters,()=>assert.fail('legacy settlement reached the consumer')),/Electrum/);
 assert.deepEqual(e.calls.map(({name,q})=>[name,q.op]),[['first','tip']]);
});
test('journal paired review derives all history and exact bindings in all eight mappings without writes or uploads',async()=>{
 assert.equal(typeof BrowserSwapWatcher.prototype.withSettlementReview,'function');
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await settled(side,party,leg),before=await e.writer.read(),source=await e.watcher().getSettlementSourceCatalogue();let borrowed;
  const summary=await e.watcher().withSettlementReview(e.parameters,(p,s)=>{borrowed=p;assert(Object.isFrozen(s)&&Object.isFrozen(s.history.first.prior_tips));return s;});
  assert.equal(summary.format,'purity-browser-journal-settlement-review-v1');assert.equal(summary.source_digest,source.source_digest);assert.equal(summary.state_digest,source.state_digest);assert.equal(summary.journal_revision,before.revision);assert.equal(summary.writer_epoch,e.writer.epoch);
  assert.equal(summary.assessment.outcome,'redeemed');assert.equal(summary.assessment.reorg_history,'verified_supplied_recorded_paths');assert(summary.history[leg].anchors.length>0);assert(summary.history.first.prior_tips.length>0&&summary.history.second.prior_tips.length>0);
  for(const k of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])assert.equal(summary[k],false);
  assert.deepEqual(await e.writer.read(),before);assert(e.calls.every(c=>['tip','electrum_positions','electrum_script_history','electrum_outpoint'].includes(c.q.op)&&!Object.hasOwn(c.q,'raw')));assert.throws(()=>borrowed.finish(e.f.now));
 }
});
test('legacy missing first tips remain uncertain even when another saved source authenticates the same spender',async()=>{
 assert.equal(typeof BrowserSwapWatcher.prototype.withSettlementReview,'function');const e=await settled(),s=e.saved();delete s.runtime.watch.legs.first.known_spends[0].first_tip;e.replace(s);let called=0;
 await assert.rejects(e.watcher().withSettlementReview(e.parameters,()=>called++));assert.equal(called,0);
 e.parameters.first_recent_reorg_depth='1';e.parameters.policy.first.max_recent_reorg_depth='1';const result=await e.watcher().withSettlementReview(e.parameters,(_p,s)=>s);
 assert.equal(result.history.first.unanchored_spend_count,'1');assert.equal(result.assessment.first_verified_reorg_floor,'1');assert(result.history.first.anchors.length>0);
});
test('journal changes, cancellation, callback failure and expired approval cannot escape the complete review scope',async()=>{
 assert.equal(typeof BrowserSwapWatcher.prototype.withSettlementReview,'function');
 for(const mode of ['writer','cancel','expiry','callback']){
  const e=await settled(),before=await e.writer.read(),stop=new AbortController();let borrowed,entered=false;
  await assert.rejects(e.watcher().withSettlementReview(e.parameters,(p)=>{entered=true;borrowed=p;if(mode==='writer')e.writer.epoch='2';if(mode==='cancel')stop.abort();if(mode==='expiry')e.f.now=String(BigInt(e.f.now)+31n);if(mode==='callback')throw Error('declined independent review');},stop.signal));
  assert(entered);assert.throws(()=>borrowed.finish(e.f.now));assert.deepEqual(await e.writer.read(),before);assert(e.calls.every(c=>!['broadcast','funding_preflight'].includes(c.q.op)));
 }
});
test('legacy paused watches without a recorded cause retain uncertainty on both chains',async()=>{
 const e=await settled(),s=e.saved();s.runtime.watch.paused=true;s.runtime.watch_pause_causes=[];e.replace(s);let entered=false;
 await assert.rejects(e.watcher().withSettlementReview(e.parameters,()=>entered=true));assert.equal(entered,false);
 for(const n of ['first','second']){e.parameters[n+'_recent_reorg_depth']='1';e.parameters.policy[n].max_recent_reorg_depth='1';}
 const r=await e.watcher().withSettlementReview(e.parameters,(_p,s)=>s);assert.equal(r.history.first.observation_fault,true);assert.equal(r.history.second.observation_fault,true);assert.equal(r.assessment.first_verified_reorg_floor,'1');assert.equal(r.assessment.second_verified_reorg_floor,'1');
});
