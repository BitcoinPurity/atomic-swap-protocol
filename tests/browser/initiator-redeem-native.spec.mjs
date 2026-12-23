import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {initiatorFixture} from '../helpers/participant-redeem.mjs';
import {fundingOutpointArguments} from '../helpers/funding-observation.mjs';
const nodeWasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const kind of ['mempool','confirmed'])test(`Native Chrome ${side} ${role} ${kind} public-secret second-leg plan preserves signer boundary`,async({page})=>{
 const x=initiatorFixture(side,role,kind),scan=x.scan();let expected;
 try{const p=new nodeWasm.BrowserInitiatorRedeemPlan(x.context,x.raw,JSON.stringify({local_author_pubkey:x.actor,frozen_at_utc:x.at}),JSON.stringify(x.knowledge),JSON.stringify(x.notice),JSON.stringify(x.parameters),scan,x.f.now);try{expected=JSON.parse(p.finish(x.f.now));}finally{p.free();}}finally{scan.free();}
 const signature=x.sign(expected),data={context:x.context,raw:x.raw,owner:JSON.stringify({local_author_pubkey:x.actor,frozen_at_utc:x.at}),actor:x.actor,at:x.at,knowledge:JSON.stringify(x.knowledge),notice:JSON.stringify(x.notice),parameters:JSON.stringify(x.parameters),scanArgs:fundingOutpointArguments(nodeWasm,x.f,'second'),now:x.f.now,signature};
 await page.goto('/');const result=await page.evaluate(async d=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const scan=wasm.BrowserOutpointScan.from_electrum_unspent(...d.scanArgs);
  try{
   const p=new wasm.BrowserInitiatorRedeemPlan(d.context,d.raw,d.owner,d.knowledge,d.notice,d.parameters,scan,d.now);
   try{const plan=JSON.parse(p.finish(d.now)),verified=JSON.parse(p.verify_signature(d.signature,d.now)),record=JSON.parse(p.assemble(d.signature,d.now));
    const checked=JSON.parse(wasm.validate_browser_initiator_redeem(d.context,d.raw,d.actor,d.at,d.knowledge,d.notice,JSON.stringify(record)));
    let stale=false;try{p.finish(String(BigInt(d.now)+31n));}catch{stale=true;}return {plan,verified,record,checked,stale};
   }finally{p.free();}
  }finally{scan.free();}
 },data);
 expect(result.plan).toEqual(expected);expect(JSON.stringify(result.plan)).not.toContain('07'.repeat(32));expect(JSON.stringify(result.verified)).not.toContain('07'.repeat(32));expect(result.checked).toEqual(result.record);expect(result.record.funds_authorized).toBe(false);expect(result.record.broadcast_authorized).toBe(false);expect(result.record.secret_exposure_authorized).toBe(false);expect(result.stale).toBe(true);
});
