import test from 'node:test';
import assert from 'node:assert/strict';
import {BrowserSwapWatcher} from '../../web/dist/watcher.js';
import {recoveryWasm as wasm,recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
import {watchApprovalFixture as fixture} from '../helpers/browser-watch-resume-approval.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {electrumEvidence,hash} from '../helpers/browser-chain.mjs';
const modulePath='../../web/dist/watch-resume-approval.js';
test('regtest can approve and authenticate watch resume using only Electrum',async()=>{
 const {prepareBrowserWatchResumeApproval}=await import(modulePath);
 for(const scope of ['funded','locally-unfunded']){
  const e=await fixture(scope),before=await e.writer.read();
  const model=Object.fromEntries(['first','second'].map(name=>{
   const b=e.f.legs[name],hashes=b.headers.map(hash),verified=JSON.parse(wasm.verify_browser_chain(
    JSON.stringify(b.profile),JSON.stringify(electrumEvidence(b.headers,e.f.now,[])),e.f.now,'30'));
   const tip={hash:verified.tip_hash,height:verified.height,chainwork:verified.chainwork,mtp:verified.mtp,block_time:verified.block_time,observed_at_utc:e.f.now};
   const funding=e.f.candidates?.[name]?.final;
   const row=scope==='funded'?(()=>{
    const at=b.transactions.findIndex(t=>t.includes(funding.signed_tx_hex))+1;
    assert(at>0);
    return {txid:funding.txid,wtxid:funding.wtxid,tx_hex:funding.signed_tx_hex,location:{status:'confirmed',height:String(at),block_hash:hashes[at],confirmations:String(b.tipHeight-at+1)}};
   })():null;
   return [name,{profile:verified.profile,tip,hashes,row}];
  }));
  e.onQuery((q,name)=>{
   const {profile,tip,hashes,row}=model[name];let result;
   if(q.op==='tip')result={chain:'regtest',source:'electrum',blocks:Number(tip.height),bestblockhash:tip.hash};
   else if(q.op==='electrum_positions')result={tip,tip_hash:tip.hash,tip_height:tip.height,positions:q.heights.map(height=>({height,block_hash:hashes[Number(height)]}))};
   else if(q.op==='electrum_script_history')result={format:'regtest-electrum-script-history-v1',tip,script_pubkey:q.script_pubkey,from_height:q.from_height,next_height:String(Number(tip.height)+1),transactions:row?[{txid:row.txid,tx_hex:row.tx_hex,height:row.location.height,block_hash:row.location.block_hash}]:[]};
   else if(q.op==='electrum_script_mempool')result={format:'regtest-electrum-script-mempool-v1',tip,script_pubkey:q.script_pubkey,transactions:[]};
   else if(q.op==='electrum_script_transaction')result={format:'regtest-electrum-script-transaction-v1',tip,script_pubkey:q.script_pubkey,txid:q.txid,transaction:row?.txid===q.txid?row:null};
   else if(q.op==='electrum_outpoint')result={format:'regtest-electrum-outpoint-v1',tip,txid:q.txid,vout:q.vout,script_pubkey:q.script_pubkey,available:true,funding:row,spender:null,spend_parent_mtp:null};
   else if(q.op==='electrum_transaction')result={format:'regtest-electrum-transaction-v1',tip,transaction:row};
   else if(q.op==='electrum_fee')result={format:'regtest-electrum-fee-v1',tip,requested_blocks:q.blocks,estimate:{blocks:q.blocks,sat_per_kvb:'1000'}};
   else assert.fail(`unexpected watch resume request ${q.op}`);
   return {version:'experimental-1',network:'regtest',profile,result};
  });
  const evidence=await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options);
  for(const chain of Object.values(evidence.record.body.risk.chains)){
   assert.equal(chain.tip.source,'electrum');assert.equal(chain.discovery.source,'electrum');assert.equal(chain.fee_hint.source,'electrum_fee_quote');
  }
  const {signed_context_json,local_author_pubkey}=before.snapshot.private_material;
  wasm.validate_browser_watch_resume_authorization(signed_context_json,local_author_pubkey,JSON.stringify(evidence.record),String(BigInt(before.revision)+1n),e.writer.epoch);
  assert.deepEqual(await e.writer.read(),before);
 }
});
test('watch approval uses a separate fresh domain, three actual reviews and no journal or funds effects',async()=>{
 const {prepareBrowserWatchResumeApproval}=await import(modulePath);assert.equal(typeof prepareBrowserWatchResumeApproval,'function');
 for(const scope of ['funded','locally-unfunded'])for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){
  const e=await fixture(scope,side,party,leg),before=await e.writer.read();let proofSeen=false,approved=false;
  const result=await prepareBrowserWatchResumeApproval(e.writer,wasm,{...e.options,proof_provider:r=>{assert.equal(r.purpose,'local-watch-resume-ownership');assert(Object.isFrozen(r.keys));proofSeen=true;return JSON.stringify(recoveryProof(r.keys,r.context));},approve:r=>{assert.equal(proofSeen,true);assert.equal(r.operation,'APPROVE_WATCH_RESUME');assert(Object.isFrozen(r.body.risk.policy));approved=true;return true;}});
  assert.equal(approved,true);assert.equal(result.format,'purity-browser-watch-resume-approval-v1');assert.equal(result.record.body.kind,'browser-watch-resume-authorization-v1');assert.equal(result.record.context,recoveryDigest('Purity/LocalWatchResumeAuthorization/v1',result.record.body));
  assert.notEqual(result.record.context,recoveryDigest('Purity/LocalRecoveryAuthorization/v1',result.record.body));assert.equal(result.record.body.watch_review.review.state_digest,recoveryDigest('Purity/LocalRecoveryState/v1',before.snapshot));assert.equal(result.record.body.watch_review.review.preserved_state.recovery_only,true);
  assert.deepEqual(await e.writer.read(),before);assert.equal(result.watch_reactivation_authorized,false);assert.equal(result.funds_authorized,false);assert.equal(result.broadcast_authorized,false);assert.equal(result.secret_exposure_authorized,false);assert(Object.isFrozen(result));assert(!JSON.stringify(result).includes('raw_hex'));assert(!JSON.stringify(result).includes('signed_tx_hex'));
  assert(e.calls.every(({q})=>!['broadcast','funding_preflight'].includes(q.op)));for(const name of ['first','second'])assert.equal(e.calls.filter(c=>c.name===name&&c.q.op==='electrum_fee').length,3);
 }
});
test('old ownership proof cannot be reused even at the same revision and clock',async()=>{
 const {prepareBrowserWatchResumeApproval}=await import(modulePath),e=await fixture();const first=await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options);let approved=false;
 await assert.rejects(prepareBrowserWatchResumeApproval(e.writer,wasm,{...e.options,proof_provider:()=>JSON.stringify(first.record.key_proof),approve:()=>{approved=true;return true;}}));assert.equal(approved,false);
});
test('unsafe local policies and permanent ABORT are rejected before keys or approval',async()=>{
 const {prepareBrowserWatchResumeApproval}=await import(modulePath);
 for(const change of [o=>o.policy.max_first_amount='0',o=>o.policy.first.min_confirmations='0',o=>o.policy.first.min_confirmations='999',o=>o.policy.first.min_chainwork_delta='99999999',o=>o.policy.first.max_age='0',o=>o.policy.first.fee_policy.max_sat_per_kvb='999',o=>o.policy.first.require_replacement=true,o=>o.policy.extra=true]){
  const e=await fixture(),options=structuredClone(e.policy);e.options.policy=options;change(e.options);let asked=false;await assert.rejects(prepareBrowserWatchResumeApproval(e.writer,wasm,{...e.options,proof_provider:()=>{asked=true;throw Error('must not request keys');}}));assert.equal(asked,false);
 }
 const e=await fixture(),s=e.saved();s.runtime.watch_pause_causes.push({reason:'PEER_ABORT',leg:null,round:'1',observed_at_utc:e.f.now,tip_hash:null});e.replace(s);await assert.rejects(prepareBrowserWatchResumeApproval(e.writer,wasm,e.options));assert.deepEqual(e.calls,[]);
});
test('refusal, nonboolean consent and strict proof decoding leave the checkpoint intact',async()=>{
 const {prepareBrowserWatchResumeApproval}=await import(modulePath);
 for(const answer of [false,'yes',1,null]){const e=await fixture(),before=await e.writer.read(),op=prepareBrowserWatchResumeApproval(e.writer,wasm,{...e.options,approve:()=>answer});if(answer===false)assert.equal(await op,null);else await assert.rejects(op);assert.deepEqual(await e.writer.read(),before);}
 const e=await fixture();let approved=false;await assert.rejects(prepareBrowserWatchResumeApproval(e.writer,wasm,{...e.options,proof_provider:r=>JSON.stringify(recoveryProof(r.keys,r.context)).replace('"identity_signature":','"identity_signature":"bad","identity_signature":'),approve:()=>{approved=true;return true;}}));assert.equal(approved,false);
});
test('changes during proof or approval invalidate the complete current evidence',async()=>{
 const {prepareBrowserWatchResumeApproval}=await import(modulePath);
 for(const boundary of ['proof','approval'])for(const mode of ['pool','tip','revision','clock','cancel']){
  const e=await fixture(),stop=new AbortController(),change=async()=>{if(mode==='pool')e.changePool();if(mode==='tip')mineFundingObservation(e.f,'first',{funding:false});if(mode==='revision'){const x=await e.writer.read();await e.writer.commit(x.revision,x.snapshot);}if(mode==='clock')e.f.now=String(BigInt(e.f.now)+31n);if(mode==='cancel')stop.abort();};
  await assert.rejects(prepareBrowserWatchResumeApproval(e.writer,wasm,{...e.options,signal:stop.signal,proof_provider:async r=>{if(boundary==='proof')await change();return JSON.stringify(recoveryProof(r.keys,r.context));},approve:async()=>{if(boundary==='approval')await change();return true;}}));assert.equal(e.saved().runtime.watch.paused,true);
 }
});
test('proof callbacks cannot replace captured approval, backend or policy options',async()=>{
 const {prepareBrowserWatchResumeApproval}=await import(modulePath),e=await fixture();let approved=false;const options={...e.options,approve:()=>{approved=true;return false;}};
 options.proof_provider=r=>{options.approve=()=>true;options.first_backend=options.second_backend;options.policy.first.max_age='0';return JSON.stringify(recoveryProof(r.keys,r.context));};assert.equal(await prepareBrowserWatchResumeApproval(e.writer,wasm,options),null);assert.equal(approved,true);
});
test('normal forward UTC progress during chain reads remains valid without renewing the outer window',async()=>{
 const {prepareBrowserWatchResumeApproval}=await import(modulePath),e=await fixture();let advanced=false;
 e.onRead((q,name)=>{if(!advanced&&name==='first'&&q.op==='electrum_fee'){advanced=true;e.f.now=String(BigInt(e.f.now)+1n);}});
 const at=e.f.now,result=await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options);assert.equal(advanced,true);assert.equal(result.record.body.reviewed_at_utc,at);assert.equal(result.record.body.expires_at_utc,String(BigInt(at)+30n));
});
test('private metadata accidentally retained in a watch cannot enter an approval body',async()=>{
 const {prepareBrowserWatchResumeApproval}=await import(modulePath),e=await fixture(),s=e.saved();s.runtime.watch.legs.first.last.private_metadata={preimage:'07'.repeat(32)};e.replace(s);let asked=false;
 await assert.rejects(prepareBrowserWatchResumeApproval(e.writer,wasm,{...e.options,proof_provider:r=>{asked=true;return JSON.stringify(recoveryProof(r.keys,r.context));}}));assert.equal(asked,false);
});
test('watch ownership signatures cannot activate the ordinary recovery domain',async()=>{
 const {prepareBrowserWatchResumeApproval}=await import(modulePath),e=await fixture(),r=await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options),s=e.saved();
 assert.throws(()=>wasm.validate_browser_recovery_authorization(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(r.record),'99','1'));
 const b=r.record.body,legacy={kind:'browser-recovery-authorization-v1',nonce:b.nonce,review:b.watch_review.review,origin:b.origin,keys:b.keys,deadlines_utc:b.deadlines_utc,reviewed_at_utc:b.reviewed_at_utc,expires_at_utc:b.expires_at_utc,new_trades_allowed:false},context=recoveryDigest('Purity/LocalRecoveryAuthorization/v1',legacy);
 assert.throws(()=>wasm.validate_browser_recovery_authorization(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify({body:legacy,context,key_proof:r.record.key_proof}),'99','1'));
});
for(const [extra,minimum] of [[4,'10'],[8,'17']])test(`watch approval compares Native hexadecimal accumulated work exactly: ${minimum}`,async()=>{
 const {prepareBrowserWatchResumeApproval}=await import(modulePath);
 {
  const e=await fixture();for(const name of ['first','second']){
   for(let i=0;i<extra;i++)mineFundingObservation(e.f,name,{funding:false});
   const b=e.f.legs[name],tip=JSON.parse(wasm.verify_browser_chain(JSON.stringify(b.profile),JSON.stringify(electrumEvidence(b.headers,e.f.now,[])),e.f.now,'30'));Object.assign(e.pools[name],{tip_hash:tip.tip_hash,tip_height:tip.height,tip_mtp:tip.mtp,tip_chainwork:tip.chainwork});e.options.policy[name].min_chainwork_delta=minimum;
  }
  const r=await prepareBrowserWatchResumeApproval(e.writer,wasm,e.options);assert(r);for(const c of Object.values(r.record.body.risk.chains))assert(BigInt('0x'+c.funding_proof.chainwork_delta)>=BigInt(minimum));
 }
});
