import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {riskFixture} from '../helpers/reveal-risk.mjs';
import {recoveryChallenge,recoveryProof,invalidRecoveryProofs} from '../helpers/recovery-keys.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){
 const f=riskFixture(side,initiator),context=JSON.stringify(f.context),terms=f.context.accept.payload.settlement;
 for(const party of ['maker','taker']){
  const actor=f.context[party==='maker'?'order':'take'].author_pubkey,role=party===initiator?'Initiator':'Participant';
  test(`compiled recovery ownership uses signed ${side}/${initiator}/${party} keys without granting funds`,()=>{
   const commitment=JSON.parse(wasm.browser_recovery_key_commitment(context,actor)),keys={identity_pubkey:actor,first_pubkey:terms.first[role==='Initiator'?'refund_pubkey':'redeem_pubkey'],second_pubkey:terms.second[role==='Initiator'?'redeem_pubkey':'refund_pubkey']};
   assert.deepEqual(commitment,{format:'purity-browser-recovery-keys-v1',trade_id:terms.trade_id,agreement_id:f.context.accept.payload.agreement_id,role,keys,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false});
   const proof=recoveryProof(keys),before=wasm.browser_recovery_key_commitment(context,actor),checked=JSON.parse(wasm.verify_browser_recovery_key_proof(context,actor,recoveryChallenge,JSON.stringify(proof)));
   assert.deepEqual(checked,{...commitment,context:recoveryChallenge,keys_verified:true});assert.equal(wasm.browser_recovery_key_commitment(context,actor),before);
   for(const bad of invalidRecoveryProofs(keys,proof))assert.throws(()=>wasm.verify_browser_recovery_key_proof(context,actor,recoveryChallenge,JSON.stringify(bad)));
   for(const bad of ['00',recoveryChallenge.toUpperCase(),'ac'.repeat(32)])assert.throws(()=>wasm.verify_browser_recovery_key_proof(context,actor,bad,JSON.stringify(proof)));
   assert.throws(()=>wasm.browser_recovery_key_commitment(context,'00'.repeat(32)));
   const duplicate=JSON.stringify(proof).replace('{','{"identity_signature":"00",');assert.throws(()=>wasm.verify_browser_recovery_key_proof(context,actor,recoveryChallenge,duplicate));
  });
 }
}
