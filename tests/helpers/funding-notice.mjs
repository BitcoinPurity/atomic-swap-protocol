import {createRequire} from 'node:module';
import {signRiskEvent} from './reveal-risk.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
export function fundingNotice(f,leg){
 const c=f.context,author=f.actor(leg),base=f.candidates[leg].funding[leg==='first'?'initiator_ready':'participant_ready'],terms=c.accept.payload.settlement,
 agreement=JSON.parse(wasm.validate_swap_agreement(JSON.stringify(c.order),JSON.stringify(c.take),JSON.stringify(c.accept),JSON.stringify(c.asset_limits),f.now));
 return signRiskEvent(base,e=>{e.message_type='FUNDING_NOTICE';e.created_at=f.now;e.payload={trade_id:c.accept.payload.trade_id,agreement_id:c.accept.payload.agreement_id,leg,txid:f.candidates[leg].final.txid,vout:'0',amount:terms[leg].amount,script_hash:agreement[leg].script_pubkey.slice(4),ready_events:[f.candidates[leg].funding.initiator_ready,f.candidates[leg].funding.participant_ready]};},author===c.order.author_pubkey?1:2);
}
