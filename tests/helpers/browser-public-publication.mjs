import {publicReceiptEnvironment,w} from './browser-public-receipt.mjs';
import {preparePublicReceiptSignatureSession} from '../../web/dist/public-receipt-signature.js';
export async function publicPublicationEnvironment(side='SELL',party='maker',leg='first',nowUtc){
 const e=await publicReceiptEnvironment(side,party,leg,nowUtc),before=await e.writer.read(),s=await preparePublicReceiptSignatureSession(e.writer,w,{first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,lifetime_seconds:'300',clock:()=>e.f.now,approve:()=>true,signer:r=>w.sign_event(JSON.stringify(r.unsigned_event),e.hex(e.number),e.hex(171),r.unsigned_event.created_at)});
 try{await e.writer.commit(s.original.revision,s.next);}finally{s.close();}const signed=e.saved().private_material.local_public_receipts.at(-1);return {...e,before_signature:before,signed,event:JSON.parse(signed.event_json),original:await e.writer.read()};
}
export {w};
