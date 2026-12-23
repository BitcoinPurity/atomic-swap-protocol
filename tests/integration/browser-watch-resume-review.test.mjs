import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {recoveryApprovalEnvironment,recoveryDigest,recoveryWasm as wasm} from '../helpers/browser-recovery-approval.mjs';
import {unfundedEnvironment} from '../helpers/browser-unfunded-recovery.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
async function paused(scope='funded',side='SELL',party='maker',leg='first'){
 const e=scope==='funded'?await recoveryApprovalEnvironment(side,party,leg):await unfundedEnvironment(side,party,leg==='first'?'Initiator':'Participant',true);
 const s=e.saved();s.runtime.watch.paused=true;s.runtime.watch_pause_causes=[{reason:'CHAIN_READ_FAILED',leg:'first',round:s.runtime.watch.round,observed_at_utc:e.f.now,tip_hash:null}];e.replace(s);e.calls.length=0;
 const watcher=()=>new BrowserSwapWatcher(e.writer,e.saved().private_material.signed_context_json,e.saved().private_material.local_author_pubkey,wasm,e.readers,{clock:()=>e.f.now});
 return {...e,watcher,review:(signal)=>watcher().getWatchResumeReview({scope,...(scope==='funded'?{peer_notice_json:JSON.stringify(e.notice)}:{}),signal})};
}
test('dedicated paused-watch review binds both funded and unfunded true source states without actions',async()=>{
 assert.equal(typeof BrowserSwapWatcher.prototype.getWatchResumeReview,'function');
 for(const scope of ['funded','locally-unfunded'])for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await paused(scope,side,party,leg),before=await e.writer.read(),result=await e.review();
  assert.equal(result.format,'purity-browser-watch-resume-review-v1');assert.equal(result.scope,scope);assert.equal(result.review.state_digest,recoveryDigest('Purity/LocalRecoveryState/v1',before.snapshot));
  assert.deepEqual(result.review.preserved_state,before.snapshot.state);assert.equal(result.review.preserved_state.recovery_only,true);assert.deepEqual(result.preserved_watch,before.snapshot.runtime.watch);assert.deepEqual(result.pause_causes,before.snapshot.runtime.watch_pause_causes);
  for(const key of ['watch_reactivation_authorized','funds_authorized','broadcast_authorized','secret_exposure_authorized','new_trades_allowed'])assert.equal(result[key],false);
  assert(Object.isFrozen(result));assert(Object.isFrozen(result.preserved_watch.legs.first));assert(Object.isFrozen(result.pause_causes[0]));assert.deepEqual(await e.writer.read(),before);assert(e.calls.every(({q})=>!['broadcast','funding_preflight'].includes(q.op)));assert(!JSON.stringify(result).includes('raw_hex'));
 }
});
test('terminal or ambiguous pauses refuse before either chain read',async()=>{
 for(const reason of ['LOCAL_ABORT','PEER_ABORT','LEGACY_UNKNOWN','FUNDING_TERMINATED']){
  const e=await paused(),s=e.saved();s.runtime.watch_pause_causes.push({reason,leg:null,round:'1',observed_at_utc:e.f.now,tip_hash:null});e.replace(s);await assert.rejects(e.review(),/nonresumable watch pause/);assert.deepEqual(e.calls,[]);
 }
 for(const mode of ['absent','empty','peer-evidence','terminated','not-paused','active']){
  const e=await paused(),s=e.saved();if(mode==='absent')delete s.runtime.watch_pause_causes;if(mode==='empty')s.runtime.watch_pause_causes=[];if(mode==='peer-evidence')s.private_material.private_peer_abort={};if(mode==='terminated')s.private_material.funding_fee_termination={};if(mode==='not-paused')s.runtime.watch.paused=false;if(mode==='active')s.state.recovery_only=false;e.replace(s);await assert.rejects(e.review());assert.deepEqual(e.calls,[]);
 }
});
test('explicit scopes and exact notice rules are checked before reads',async()=>{
 for(const options of [{},{scope:'future'},{scope:'funded'},{scope:'locally-unfunded',peer_notice_json:'{}'}]){
  const e=await paused();await assert.rejects(e.watcher().getWatchResumeReview(options));assert.deepEqual(e.calls,[]);
 }
});
test('reorg history is preserved and only full current dual-chain observations are returned',async()=>{
 const e=await paused(),s=e.saved();s.runtime.watch.legs.first.reorg_seen=true;s.runtime.watch_pause_causes.push({reason:'CHAIN_REORG',leg:'first',round:'1',observed_at_utc:e.f.now,tip_hash:null});e.replace(s);
 const r=await e.review();assert.equal(r.preserved_watch.legs.first.reorg_seen,true);assert.equal(r.review.chains.first.contract.status,'confirmed_no_confirmed_spend');assert.deepEqual(e.saved(),s);
});
test('tip, pool, writer and clock changes discard the full watch review',async()=>{
 for(const mode of ['tip','pool','revision','clock','cancel']){
  const e=await paused(),stop=new AbortController();let changed=false;e.onRead(async(q,name)=>{if(name==='second'&&q.op==='electrum_script_history'&&!changed){changed=true;if(mode==='tip')mineFundingObservation(e.f,'first',{funding:false});if(mode==='pool')e.changePool();if(mode==='revision'){const now=await e.writer.read();await e.writer.commit(now.revision,now.snapshot);}if(mode==='clock')e.f.now=String(BigInt(e.f.now)+31n);if(mode==='cancel')stop.abort();}});await assert.rejects(e.review(stop.signal));assert.equal(e.saved().runtime.watch.paused,true);
 }
});
