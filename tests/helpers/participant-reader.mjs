import {environment as redeemEnvironment,fees} from './initiator-reader.mjs';

export {fees};
export function environment(side='SELL',role='maker',kind='mempool'){
 return redeemEnvironment(side,role,kind,false);
}

export function participantSnapshot(wasm,x){
 const control=new wasm.BrowserSwapState(x.context,x.actor),checkpoint=JSON.parse(control.snapshot());control.free();checkpoint.state={...checkpoint.state,ready_sent:true,peer_ready:true,watch_installed:true,funding_released:true};
 const frozen=JSON.parse(wasm.validate_frozen_browser_funding(x.context,x.raw,x.actor,x.at)),ready=JSON.parse(x.raw).funding;
 return {trade_id:checkpoint.trade_id,agreement_id:checkpoint.agreement_id,state:{...checkpoint.state,recovery_only:true},private_material:{signed_context_json:x.context,local_author_pubkey:x.actor,frozen_funding:{...frozen,request_json:x.raw,frozen_at_utc:x.at},observed_mempool_preimage:x.knowledge,recovery_origin:{format:'purity-browser-recovery-origin-v1',source_revision:'1',source_epoch:'1',state_digest:'11'.repeat(32)}},runtime:{control:checkpoint,local_ready_json:JSON.stringify([ready.initiator_ready,ready.participant_ready].find(v=>v.author_pubkey===x.actor)),peer_ready_json:JSON.stringify([ready.initiator_ready,ready.participant_ready].find(v=>v.author_pubkey!==x.actor)),public_mempool_preimage_observed:true},outbox:[]};
}
