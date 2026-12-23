import test from 'node:test';
import assert from 'node:assert/strict';
import {recoveryApprovalEnvironment,recoveryWasm as wasm,recoveryDigest} from '../helpers/browser-recovery-approval.mjs';
import {prepareBrowserRecoveryApproval} from '../../web/dist/recovery-approval.js';
import {recoveryProof,invalidRecoveryProofs} from '../helpers/recovery-keys.mjs';
const record=async e=>(await prepareBrowserRecoveryApproval(e.writer,wasm,{...e.options,proof_provider:r=>JSON.stringify(recoveryProof(r.keys,r.context)),approve:()=>true})).record;
const verify=(e,r,revision,epoch)=>wasm.validate_browser_recovery_authorization(e.saved().private_material.signed_context_json,e.saved().private_material.local_author_pubkey,JSON.stringify(r),revision??String(BigInt(r.body.review.journal_revision)+1n),epoch??r.body.review.writer_epoch);
test('Native verifies the entire local authorization commitment and all three signed ownership keys in eight configurations',async()=>{
 for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const leg of ['first','second']){const e=await recoveryApprovalEnvironment(side,party,leg),r=await record(e),v=JSON.parse(verify(e,r));assert.equal(v.context,r.context);assert.equal(v.keys_verified,true);assert.equal(v.recovery_reactivated,false);assert.equal(v.trade_id,e.saved().trade_id);assert.equal(r.context,recoveryDigest('Purity/LocalRecoveryAuthorization/v1',r.body));}
});
test('Native recovery authorization binds Electrum evidence on both chains and rejects invented node capabilities',async()=>{
 const e=await recoveryApprovalEnvironment(),r=structuredClone(await record(e));
 for(const chain of Object.values(r.body.review.chains)){
  chain.tip.source='electrum';chain.contract.source='electrum';chain.pool_contract.source='electrum';
  Object.assign(chain.pool,{node_version:null,mempool_sequence:null,rbf:'unknown'});
 }
 const sign=v=>{
  v.context=recoveryDigest('Purity/LocalRecoveryAuthorization/v1',v.body);
  v.key_proof=recoveryProof(v.body.keys,v.context);
  return v;
 };
 assert.equal(JSON.parse(verify(e,sign(r))).keys_verified,true);
 for(const change of [
  v=>v.body.review.chains.first.pool.node_version='310100',
  v=>v.body.review.chains.first.pool.rbf='always',
  v=>v.body.review.chains.first.pool.mempool_sequence='1',
  v=>v.body.review.chains.first.tip.source='browser_header_proof',
  v=>v.body.review.chains.first.contract.source='browser_header_proof',
 ]){
  const changed=structuredClone(r);change(changed);assert.throws(()=>verify(e,sign(changed)));
 }
});
test('Native rejects duplicate JSON, wrong context, wrong source and altered body even with newly signed malformed bodies',async()=>{
 const e=await recoveryApprovalEnvironment(),r=await record(e);
 for(const change of [v=>v.body.kind='other',v=>v.body.review.trade_id='ab'.repeat(32),v=>v.body.keys.first_pubkey=v.body.keys.second_pubkey,v=>v.body.origin.source_revision='999999',v=>v.body.review.preserved_state.recovery_only=false,v=>v.body.review.funds_authorized=true,v=>v.body.new_trades_allowed=true,v=>v.body.expires_at_utc=String(BigInt(v.body.reviewed_at_utc)+31n),v=>v.body.deadlines_utc.first_funding_utc='1',v=>v.body.review.chains.first.tip.profile='ab'.repeat(32),v=>v.body.review.chains.second.contract.tip_hash='ab'.repeat(32),v=>v.body.extra='unknown']){
  const v=structuredClone(r);change(v);v.context=recoveryDigest('Purity/LocalRecoveryAuthorization/v1',v.body);v.key_proof=recoveryProof(v.body.keys,v.context);assert.throws(()=>verify(e,v));
 }
 assert.throws(()=>verify(e,r,r.body.review.journal_revision));assert.throws(()=>verify(e,r,undefined,'0'));
 for(const p of invalidRecoveryProofs(r.body.keys,r.key_proof))assert.throws(()=>verify(e,{...r,key_proof:p}));
 assert.throws(()=>wasm.validate_browser_recovery_authorization(e.saved().private_material.signed_context_json,e.saved().private_material.local_author_pubkey,JSON.stringify(r).replace('"context":','"context":"bad","context":'),'99','1'));
});
test('only the explicit Native authorized restore preserves flags and clears isolation; ordinary restore remains isolated',async()=>{
 const e=await recoveryApprovalEnvironment(),r=await record(e),s=e.saved(),checkpoint=structuredClone(s.runtime.control);checkpoint.state=structuredClone(s.state);checkpoint.state.recovery_only=false;
 const c=wasm.BrowserSwapState.recover_authorized(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(checkpoint),JSON.stringify(r));try{assert.deepEqual(JSON.parse(c.snapshot()).state,checkpoint.state);}finally{c.free();}
 const ordinary=wasm.BrowserSwapState.recover(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(checkpoint));try{assert.equal(JSON.parse(ordinary.snapshot()).state.recovery_only,true);}finally{ordinary.free();}
 for(const field of ['ready_sent','peer_ready','watch_installed','funding_released']){const p=structuredClone(checkpoint);p.state[field]=false;assert.throws(()=>wasm.BrowserSwapState.recover_authorized(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(p),JSON.stringify(r)));}
 checkpoint.state.recovery_only=true;assert.throws(()=>wasm.BrowserSwapState.recover_authorized(s.private_material.signed_context_json,s.private_material.local_author_pubkey,JSON.stringify(checkpoint),JSON.stringify(r)));
});

test('Native rejects secret-bearing historical approval records even when all local keys sign them',async()=>{
 const e=await recoveryApprovalEnvironment(),r=await record(e);
 for(const key of ['secret_hex','raw_hex','signed_tx_hex','private_key','preimage']){const v=structuredClone(r);v.body.review.chains.first.contract[key]='public-fixture-only';v.context=recoveryDigest('Purity/LocalRecoveryAuthorization/v1',v.body);v.key_proof=recoveryProof(v.body.keys,v.context);assert.throws(()=>verify(e,v));}
});
