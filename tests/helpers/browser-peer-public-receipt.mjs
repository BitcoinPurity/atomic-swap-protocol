import {publicPublicationEnvironment,w} from './browser-public-publication.mjs';
import {signRiskEvent} from './reveal-risk.mjs';
import {recoveryDigest} from './browser-recovery-approval.mjs';
export async function peerPublicEnvironment(side='SELL',party='maker',leg='first',nowUtc){
 const e=await publicPublicationEnvironment(side,party,leg,nowUtc),s=(await e.writer.read()).snapshot;
 const make=(change=()=>{},nonce=1901)=>signRiskEvent(e.f.context[e.peerNumber===1?'order':'take'],v=>{v.protocol='purity-order';v.message_type='TRADE_RECEIPT';v.created_at=e.f.now;v.expires_at=String(BigInt(e.f.now)+300n);v.nonce=e.hex(nonce);v.payload={receipt_id:e.proof.receipt_id,receipt_body:structuredClone(e.proof.receipt_body)};change(v);v.payload.receipt_id=recoveryDigest('Purity/Receipt/v1',v.payload.receipt_body);},e.peerNumber);
 const peer=make();return {...e,makePublic:make,peerPublic:peer,context:s.private_material.signed_context_json,actor:s.private_material.local_author_pubkey,ready:s.runtime.local_ready_json};
}
export {w};
