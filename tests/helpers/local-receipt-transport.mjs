import {settledSourceEnvironment,settlementWasm as w} from './browser-settlement-source.mjs';
import {prepareLocalReceiptProposalSession} from '../../web/dist/local-receipt-proposal.js';
const hex=n=>n.toString(16).padStart(64,'0');
export async function localReceiptTransport(side='SELL',party='maker',leg='first',nowUtc){
 const e=await settledSourceEnvironment(side,party,leg,'redeem',nowUtc),actor=e.saved().private_material.local_author_pubkey,number=actor===e.f.context.order.author_pubkey?1:2;
 const original=await e.writer.read();const s=await prepareLocalReceiptProposalSession(e.writer,w,{first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,lifetime_seconds:'300',clock:()=>e.f.now,approve:()=>true,signer:r=>w.sign_event(JSON.stringify(r.unsigned_event),hex(number),hex(66),r.unsigned_event.created_at)});
 try{await e.writer.commit(s.original.revision,s.next);}finally{s.close();}
 const saved=await e.writer.read(),record=saved.snapshot.private_material.local_receipt_proposals.at(-1),event=JSON.parse(record.event_json),recipient=e.f.context[number===1?'take':'order'],outer_json=w.seal_event(record.event_json,JSON.stringify(recipient),hex(number),JSON.stringify({nonce:hex(91),entropy:hex(92),aux:hex(93)}),e.f.now),outer=JSON.parse(outer_json);
 return {e,original,number,saved,record,event,outer,attempt:{action_id:event.event_id+':RECEIPT_PROPOSE',relay_urls:['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'],outer_json,started_at_utc:e.f.now},ack:(url,status=true)=>({action_id:event.event_id+':RECEIPT_PROPOSE',request_id:outer.nonce,relay_url:url,status:status?'accepted':'rejected',code:status?'Stored':'Policy',ack_json:JSON.stringify({type:'ACK',request_id:outer.nonce,event_id:outer.event_id,accepted:status,code:status?'Stored':'Policy'})})};
}
export {w};
