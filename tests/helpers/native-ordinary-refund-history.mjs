import {environment,feePolicy} from './browser-refund-runtime.mjs';
import {matureRefund,refundRequest} from './refund-review.mjs';
export async function ordinaryRefundHistory(side='SELL',party='maker',leg='first',attempts=1){
 const e=environment(side,party,leg),w=e.watcher(),stop=new AbortController();let round=0;
 await w.run(async()=>{
  if(++round===1){await e.stage(w);matureRefund(e.f,leg);return;}
  await w.queueRefund(JSON.stringify(refundRequest(e.f,leg).request),()=>true);
  if(attempts>0)await w.dispatchRefund(feePolicy,()=>true);
  stop.abort();
 },stop.signal);
 const h=await e.writer.read();
 if(attempts===2){
  const {private_material:material,runtime}=h.snapshot;
  material.refund_attempt_2={...structuredClone(material.refund_attempt_1),index:'2'};
  runtime.refund_deliveries.push({...structuredClone(runtime.refund_deliveries[0]),index:'2'});
 }
 return {...h,epoch:e.writer.epoch};
}
