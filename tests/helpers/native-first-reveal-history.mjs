import assert from 'node:assert/strict';
import {setup} from './browser-first-redeem-runtime.mjs';
import {projectLegacyRevealEvidence} from './historical-exposure-source.mjs';
export async function firstRevealHistory(side='SELL',party='maker',attempts=1,{markerOnly=false,pending=false,outcome='accepted',legacy=false}={}){
 const x=setup(side,party),stop=new AbortController();let round=0;
 await x.w.run(async()=>{
  if(++round===1){await x.stage();return;}
  if(markerOnly){x.e.fail(s=>Boolean(s.private_material.queued_first_redeem));await assert.rejects(()=>x.queue());stop.abort();return;}
  await x.queue();x.mode(outcome);
  if(pending){x.e.fail(s=>Boolean(s.runtime.first_redeem_deliveries?.length));await assert.rejects(()=>x.dispatch());}
  else if(attempts>0)await x.dispatch();
  stop.abort();
 },stop.signal);
 const h=await x.e.writer.read();
 if(legacy||attempts===2)projectLegacyRevealEvidence(h.snapshot);
 if(attempts===2){
  const {private_material:material,runtime}=h.snapshot;
  material.first_redeem_attempt_2={...structuredClone(material.first_redeem_attempt_1),index:'2',base_revision:h.revision};
  runtime.first_redeem_deliveries.push({...structuredClone(runtime.first_redeem_deliveries[0]),index:'2'});
  h.revision=String(BigInt(h.revision)+2n);
 }
 return {...h,epoch:x.e.writer.epoch};
}
