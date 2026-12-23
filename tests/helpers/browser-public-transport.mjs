import {publicPublicationEnvironment,w} from './browser-public-publication.mjs';
import {preparePublicReceiptPublicationSession} from '../../web/dist/public-receipt-publication.js';
export async function publicTransportEnvironment(side='SELL',party='maker',leg='first',nowUtc){
 const e=await publicPublicationEnvironment(side,party,leg,nowUtc),session=await preparePublicReceiptPublicationSession(e.writer,w,{first_backend:e.readers.first,second_backend:e.readers.second,parameters:e.parameters,clock:()=>e.f.now,approve:()=>true});try{await e.writer.commit(session.original.revision,session.next);}finally{session.close();}return {...e,queued:await e.writer.read(),urls:['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws']};
}
export {w};
