import {test,expect} from '@playwright/test';
import {environment,fees} from '../helpers/initiator-reader.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])for(const kind of ['mempool','confirmed'])test(`Chrome ${side} ${party} ${kind} Initiator target scope and guarded dispatch`,async({page})=>{
 const e=environment(side,party,kind),x=e.x;let expected;
 await e.prepare(async(h,a,check)=>{await check();expected=a;});
 x.f.legs.first.headers=[];x.f.legs.first.blocks=[];
 await page.exposeFunction('initiatorReaderQuery',async q=>JSON.stringify(await (await e.fetcher('',{body:JSON.stringify(q)})).json()));
 await page.exposeFunction('initiatorReaderSign',r=>{expect(JSON.stringify(r)).not.toContain('07'.repeat(32));return x.sign({template:{signing_pubkey:r.signing_pubkey,unsigned_tx_hex:r.unsigned_tx_hex},spend_request_json:r.spend_request_json});});
 await page.exposeFunction('initiatorReaderRecord',r=>e.setRecord(r));
 await page.goto('/');const facts=await page.evaluate(async d=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');let saved=false,attempted=false,raw=0;
  const backend=new BrowserChainBackend(d.config,wasm,async(_u,o)=>{const q=JSON.parse(o.body);if('raw' in q){if(!saved||!attempted)throw Error('raw before save barrier');raw++;}return new Response(await window.initiatorReaderQuery(q),{headers:{'content-type':'application/json'}});},()=>d.now);
  const snapshot=await backend.getVerifiedSnapshot();let escaped,record,assessment;
  await backend.withCheckedInitiatorRedeem(snapshot,d.context,d.request,d.actor,d.at,d.knowledge,d.notice,d.parameters,'102',d.fees,async(h,a,check)=>{
   escaped=h;assessment=a;if(!Object.isFrozen(a)||!Object.isFrozen(a.plan.template)||JSON.stringify(a).includes('07'.repeat(32)))throw Error('unsafe signer assessment');await check();
   const t=a.plan.template,signature=await window.initiatorReaderSign({signing_pubkey:t.signing_pubkey,unsigned_tx_hex:t.unsigned_tx_hex,sighash:t.sighash,secret_hash:t.secret_hash,spend_request_json:a.plan.spend_request_json});await check();record=JSON.parse(h.assemble(signature,d.now));
  });
  let scopeClosed=false;try{escaped.finish(d.now);}catch{scopeClosed=true;}
  const historical=JSON.parse(wasm.validate_browser_initiator_redeem(d.context,d.request,d.actor,d.at,d.knowledge,d.notice,JSON.stringify(record)));await window.initiatorReaderRecord(record);
  const fresh=await backend.getVerifiedSnapshot();let refused=false;try{await backend.dispatchInitiatorRedeem(fresh,record,d.fees,null,false,async()=>{throw Error('storage refused');},async()=>{},()=>{});}catch(e){refused=e.message==='storage refused';}
  const beforeRaw=raw,result=await backend.dispatchInitiatorRedeem(fresh,record,d.fees,null,false,async()=>{saved=true;},async()=>{attempted=true;},()=>{});
  return {assessment,scopeClosed,historicalSame:JSON.stringify(historical)===JSON.stringify(record),refused,beforeRaw,raw,result:result.state,flags:[record.funds_authorized,record.broadcast_authorized,record.secret_exposure_authorized]};
 },{config:readerConfig(x.f.legs.second),context:x.context,request:x.raw,actor:x.actor,at:x.at,knowledge:JSON.stringify(x.knowledge),notice:JSON.stringify(x.notice),parameters:JSON.stringify(x.parameters),now:x.f.now,fees});
 expect(facts.assessment).toEqual(expected);expect(facts.scopeClosed).toBe(true);expect(facts.historicalSame).toBe(true);expect(facts.refused).toBe(true);expect(facts.beforeRaw).toBe(0);expect(facts.raw).toBe(1);expect(facts.result).toBe('accepted');expect(facts.flags).toEqual([false,false,false]);
});
