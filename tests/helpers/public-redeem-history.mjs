import {environment,fees,wasm} from './initiator-reader.mjs';
export async function publicRedeemHistory(role='Initiator',side='SELL',party='maker',kind='mempool'){
 const e=environment(side,party,kind,role==='Initiator'),x=e.x,c=new wasm.BrowserSwapState(x.context,x.actor),control=JSON.parse(c.snapshot());c.free();
 control.state={...control.state,ready_sent:true,peer_ready:true,watch_installed:true,funding_released:true,secret_exposure_possible:role==='Initiator',settled:true};
 const frozen=JSON.parse(wasm.validate_frozen_browser_funding(x.context,x.raw,x.actor,x.at)),ready=JSON.parse(x.raw).funding;
 const s={trade_id:control.trade_id,agreement_id:control.agreement_id,state:{...control.state,recovery_only:true},private_material:{signed_context_json:x.context,local_author_pubkey:x.actor,frozen_funding:{...frozen,request_json:x.raw,frozen_at_utc:x.at}},runtime:{control,local_ready_json:JSON.stringify([ready.initiator_ready,ready.participant_ready].find(v=>v.author_pubkey===x.actor)),peer_ready_json:JSON.stringify([ready.initiator_ready,ready.participant_ready].find(v=>v.author_pubkey!==x.actor))},outbox:[]};
 if(role==='Initiator')s.private_material.private_peer_funding_notice={inner_event_json:JSON.stringify(x.notice)};
 if(kind==='mempool'){s.private_material.observed_mempool_preimage=x.knowledge;s.runtime.public_mempool_preimage_observed=true;}
 else {s.private_material.funding_spend_1=x.knowledge;const o=x.knowledge.funding_observation,p=o.funding.spend;s.private_material.observed_secret={format:'purity-browser-observed-secret-v1',trade_id:o.trade_id,agreement_id:o.agreement_id,secret_hash:x.knowledge.secret_hash,secret_hex:x.knowledge.secret_hex,source_txid:x.knowledge.spending_txid,source_wtxid:x.knowledge.spending_wtxid,source_block_hash:p.block_hash,source_height:p.height,observed_at_utc:o.checked_at_utc};s.runtime.public_secret_observed=true;}
 const api=await import(`../../web/dist/${role.toLowerCase()}-redeem.js`),prefix=role.toLowerCase();
 const p=await api[`prepare${role}Redeem`](s,'3','1',wasm,{backend:e.backend,parameters_json:JSON.stringify(x.parameters),creation_height:'102',fee_policy:fees,clock:()=>x.f.now,approve:()=>true,signer:r=>x.sign({template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json})},async()=>{});
 s.private_material[prefix+'_redeems']=[p.candidate];e.setRecord(p.candidate.record);let revision=4;
 await api[`dispatch${role}Redeem`](s,'4','1',wasm,{backend:e.backend,fee_policy:fees,max_fee_sat:'1000',clock:()=>x.f.now,approve:()=>true},async()=>{},async(field,value,gate,check)=>{await check();gate();s.private_material[field]=[...(s.private_material[field]??[]),value];++revision;});
 return {s,revision:String(revision),prefix};
}
