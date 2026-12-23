import {settledSourceEnvironment,settlementWasm as w} from './browser-settlement-source.mjs';
import {signRiskEvent} from './reveal-risk.mjs';
import {recoveryDigest} from './browser-recovery-approval.mjs';
import {preparePeerReceiptProposal} from '../../web/dist/peer-receipt-proposal.js';
const hex=n=>n.toString(16).padStart(64,'0');
export async function publicReceiptEnvironment(side='SELL',party='maker',leg='first',nowUtc){
 const e=await settledSourceEnvironment(side,party,leg,'redeem',nowUtc),before=await e.writer.read(),actor=before.snapshot.private_material.local_author_pubkey,number=actor===e.f.context.order.author_pubkey?1:2,peerNumber=3-number;let proof;
 await e.watcher().withSettlementReview(e.parameters,r=>{proof=JSON.parse(r.prepare_receipt_body(e.f.now));});
 const make=(change=()=>{},nonce=501)=>signRiskEvent(e.f.context[peerNumber===1?'order':'take'],v=>{v.protocol='purity-swap';v.message_type='RECEIPT_PROPOSE';v.created_at=e.f.now;v.expires_at=String(BigInt(e.f.now)+300n);v.nonce=hex(nonce);v.payload={trade_id:proof.receipt_body.trade_id,agreement_id:proof.receipt_body.agreement_id,receipt_id:proof.receipt_id,receipt_body:structuredClone(proof.receipt_body)};change(v);v.payload.receipt_id=recoveryDigest('Purity/Receipt/v1',v.payload.receipt_body);},peerNumber);
 const peer=make(),own=e.f.context[number===1?'order':'take'];const seal=(v,nonce=601)=>w.seal_event(JSON.stringify(v),JSON.stringify(own),hex(peerNumber),JSON.stringify({nonce:hex(nonce),entropy:hex(nonce+1),aux:hex(nonce+2)}),e.f.now);
 const prepared=preparePeerReceiptProposal(before.snapshot,w,before.revision,e.writer.epoch,{outer_json:seal(peer),private_key:before.snapshot.private_material.negotiation_keys.encryption_key_hex,source:{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'public-consent',cursor:'72:1'},now_utc:e.f.now});await e.writer.commit(before.revision,prepared.next);
 return {...e,base:before,outer:seal(peer),number,peerNumber,proof,peer,make,seal,original:await e.writer.read(),hex};
}
export {w};
