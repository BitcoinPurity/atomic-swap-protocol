import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {secp256k1} from '@noble/curves/secp256k1.js';
import {fundingReviewFixture} from '../helpers/funding-review.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

test('Chrome rebuilds owner-only cancel and change CPFP with external public signatures in all configurations',async({page})=>{
 await page.goto('/');
 for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker']){
  const f=fundingReviewFixture(side,initiator,2);
  for(const leg of ['first','second'])for(const kind of ['CANCEL','CPFP']){
   const {built,final,...request}=f.candidates[leg],context=JSON.stringify(f.context),raw=JSON.stringify(request),actor=f.actor(leg),at=f.now;
   const parameters=JSON.stringify(kind==='CANCEL'?{kind,fee_sat:'3000',fee_cap:'5000',min_fee_increment_sat:'1000',return_script:request.funding.inputs[0].script_pubkey}:{kind,fee_sat:'2000',fee_cap:'5000',min_net_amount:'546'});
   const expected=JSON.parse(wasm.build_browser_funding_fee(context,raw,actor,at,parameters));
   const key=Buffer.alloc(32);key[31]=f.legs[leg].profile.chain==='bitcoin'?10:13;
   const signatures=JSON.stringify(expected.sign_requests.map(r=>({pubkey:r.pubkey,signature_hex:Buffer.from(secp256k1.sign(Buffer.from(r.sighash_hex,'hex'),key,{prehash:false,format:'der'})).toString('hex')+'01'})));
   const actual=await page.evaluate(async args=>{
    const w=await import('/wasm/purity_wasm.js');await w.default();
    const plan=JSON.parse(w.build_browser_funding_fee(args.context,args.raw,args.actor,args.at,args.parameters));
    const candidate=JSON.parse(w.finalize_browser_funding_fee(args.context,args.raw,args.actor,args.at,args.parameters,plan.unsigned_tx_hex,args.signatures));
    return {plan,candidate};
   },{context,raw,actor,at,parameters,signatures});
   expect(actual.plan).toEqual(expected);expect(actual.candidate.txid).toBe(expected.txid);expect(actual.candidate.wtxid).not.toBe(expected.txid);
   for(const flag of ['funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated'])expect(actual.candidate[flag]).toBe(false);
  }
 }
});
test('Chrome rejects changed fee templates and non-ALL external signatures',async({page})=>{
 const f=fundingReviewFixture(),leg='first',{built,final,...request}=f.candidates[leg],context=JSON.stringify(f.context),raw=JSON.stringify(request),actor=f.actor(leg),at=f.now;
 const parameters=JSON.stringify({kind:'CPFP',fee_sat:'2000',fee_cap:'5000',min_net_amount:'546'}),plan=JSON.parse(wasm.build_browser_funding_fee(context,raw,actor,at,parameters)),key=Buffer.alloc(32);key[31]=f.legs[leg].profile.chain==='bitcoin'?10:13;
 const signatures=plan.sign_requests.map(r=>({pubkey:r.pubkey,signature_hex:Buffer.from(secp256k1.sign(Buffer.from(r.sighash_hex,'hex'),key,{prehash:false,format:'der'})).toString('hex')+'01'}));
 await page.goto('/');const result=await page.evaluate(async args=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();let changed=false,nonAll=false,unknown=false;
  const check=(tx,s)=>w.finalize_browser_funding_fee(args.context,args.raw,args.actor,args.at,args.parameters,tx,JSON.stringify(s));
  try{check(args.plan.unsigned_tx_hex.slice(0,-8)+'01000000',args.signatures);}catch{changed=true;}
  try{check(args.plan.unsigned_tx_hex,args.signatures.map(r=>({...r,signature_hex:r.signature_hex.slice(0,-2)+'02'})));}catch{nonAll=true;}
  try{w.build_browser_funding_fee(args.context,args.raw,args.actor,args.at,JSON.stringify({...JSON.parse(args.parameters),secret_hex:'forbidden'}));}catch{unknown=true;}
  return {changed,nonAll,unknown};
 },{context,raw,actor,at,parameters,plan,signatures});expect(result).toEqual({changed:true,nonAll:true,unknown:true});
});
