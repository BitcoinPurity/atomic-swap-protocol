import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const files=new Map([
 ['wallet-public-receipt-intake.spec.mjs',11],
 ['wallet-public-receipt.spec.mjs',13],
 ['wallet-receipt-signing.spec.mjs',11],
 ['wallet-receipt-transport.spec.mjs',11],
]);
const sources=new Map([...files.keys()].map(file=>[file,readFileSync(new URL('../browser/'+file,import.meta.url),'utf8').replace(/^import .*;\r?$/gm,'')]));

function registerCases(file,register,service,provision){
 new Function('test','walletWatchServers','provisionFundingPair','provisionParticipantRedeemOwner','participantParameters',sources.get(file))(register,async()=>service,()=>{throw Error('unexpected uninstrumented fixture');},provision,{});
}

async function receiptNativeProbe(file,title,{importError,signError}={}){
 const bodies=[],before=[],after=[],scripts=[],pending=[],budgets=[],window={},stopped=Symbol('original receipt instrumentation checked');
 let release,closed=0,imports=0,nativeCalls=0;
 const barrier=new Promise(resolve=>release=resolve),request={public_request:true},extra={original_argument:true},result={original_signature:true};
 class Review{
  sign_wallet_receipt_event(...args){assert.equal(this,review);assert.equal(args[0],request);assert.equal(args[1],extra);nativeCalls++;if(signError)throw signError;return result;}
 }
 const review=new Review(),page={addInitScript:async fn=>scripts.push(fn),evaluate:async fn=>{
  const code=String(fn);assert.equal(code.split("import('/wasm/purity_wasm.js')").length,2);
  return new Function('window','loadWasm',`return (${code.replace("import('/wasm/purity_wasm.js')",'loadWasm()')})();`)(window,async()=>{imports++;await barrier;if(importError)throw importError;return {BrowserSettlementReview:Review};});
 }};
 const service={close(){closed++;}},register=(name,body)=>bodies.push({name,body});
 register.beforeAll=fn=>before.push(fn);register.afterAll=fn=>after.push(fn);register.setTimeout=value=>budgets.push(value);
 const provision=async(actualPage,actualService,side,party,hold,realWriter,onLoaded)=>{
  assert.equal(actualPage,page);assert.equal(actualService,service);assert.ok(['BUY','SELL'].includes(side));assert.ok(['maker','taker'].includes(party));assert.equal(hold,true);assert.equal(realWriter??false,false);
  try{
   for(const script of scripts)pending.push(page.evaluate(script).catch(()=>{}));
   if(onLoaded){let done=false;const installing=onLoaded(page).finally(()=>done=true);await Promise.resolve();await Promise.resolve();assert.equal(done,false,'the fixture must await the actual WASM import');release();await installing;}
   assert.throws(()=>review.sign_wallet_receipt_event(request,extra),/Native before strict wallet intent/);assert.equal(nativeCalls,0);assert.equal(window.receiptNativeCalls??0,0,'strict intent rejection must occur before the counter and Native call');
   window.receiptCommits=1;
   for(let index=0;index<4;index++){
    if(signError)assert.throws(()=>review.sign_wallet_receipt_event(request,extra),error=>error===signError);
    else assert.equal(review.sign_wallet_receipt_event(request,extra),result);
   }
   assert.equal(window.receiptNativeCalls,4,'the original prototype must be instrumented before fixture actions');assert.equal(nativeCalls,4);throw stopped;
  }finally{release();await Promise.all(pending);}
 };
 registerCases(file,register,service,provision);assert.equal(bodies.length,files.get(file));for(const hook of before)await hook();let error;
 try{await bodies.find(row=>row.name===title).body({page});}catch(value){error=value;}finally{for(const hook of after)await hook();}
 assert.equal(closed,1);assert.deepEqual(budgets,[240000]);return {error,stopped,imports,nativeCalls};
}

for(const [file,count]of files){
 const titles=[],register=title=>titles.push(title);register.beforeAll=()=>{};register.afterAll=()=>{};
 registerCases(file,register,{},()=>{});assert.equal(titles.length,count);
 for(const title of titles.slice(1))test(`${file}: ${title} awaits original Native hook`,async()=>{
  const value=await receiptNativeProbe(file,title);assert.equal(value.error,value.stopped);assert.equal(value.imports,1);assert.equal(value.nativeCalls,4);
 });
 test(`${file}: import rejection reaches fixture before any Native call`,async()=>{
  const error=Error('controlled receipt WASM import rejection'),value=await receiptNativeProbe(file,titles[1],{importError:error});assert.equal(value.error,error);assert.equal(value.nativeCalls,0);
 });
 test(`${file}: original Native error identity and receiver remain intact`,async()=>{
  const error=Error('controlled receipt Native rejection'),value=await receiptNativeProbe(file,titles[1],{signError:error});assert.equal(value.error,value.stopped);assert.equal(value.nativeCalls,4);
 });
}
