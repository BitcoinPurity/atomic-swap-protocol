import {test,expect} from '@playwright/test';
import {riskFixture} from '../helpers/reveal-risk.mjs';
import {recoveryChallenge,recoveryProof,invalidRecoveryProofs} from '../helpers/recovery-keys.mjs';
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker']){
 const f=riskFixture(side,initiator),context=JSON.stringify(f.context),terms=f.context.accept.payload.settlement,actor=f.context[party==='maker'?'order':'take'].author_pubkey,role=party===initiator?'Initiator':'Participant',keys={identity_pubkey:actor,first_pubkey:terms.first[role==='Initiator'?'refund_pubkey':'redeem_pubkey'],second_pubkey:terms.second[role==='Initiator'?'redeem_pubkey':'refund_pubkey']},proof=recoveryProof(keys);
 test(`Chrome ${side}/${initiator}/${party} verifies only signed local recovery keys and preserves isolation`,async({page})=>{
  await page.goto('/');const result=await page.evaluate(async d=>{
   const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const control=new wasm.BrowserSwapState(d.context,d.actor),before=control.snapshot(),commitment=JSON.parse(wasm.browser_recovery_key_commitment(d.context,d.actor));
   try{const checked=JSON.parse(wasm.verify_browser_recovery_key_proof(d.context,d.actor,d.challenge,JSON.stringify(d.proof))),deny=[];for(const p of d.bad){try{wasm.verify_browser_recovery_key_proof(d.context,d.actor,d.challenge,JSON.stringify(p));deny.push(false);}catch{deny.push(true);}}return {commitment,checked,denied:deny,controlUnchanged:control.snapshot()===before};}finally{control.free();}
  },{context,actor,challenge:recoveryChallenge,proof,bad:invalidRecoveryProofs(keys,proof)});
  const expected={format:'purity-browser-recovery-keys-v1',trade_id:terms.trade_id,agreement_id:f.context.accept.payload.agreement_id,role,keys,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false,recovery_reactivated:false};expect(result).toEqual({commitment:expected,checked:{...expected,context:recoveryChallenge,keys_verified:true},denied:Array(9).fill(true),controlUnchanged:true});
 });
}
