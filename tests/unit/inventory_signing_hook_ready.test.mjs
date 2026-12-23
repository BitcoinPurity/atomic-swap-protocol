import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=name=>readFileSync(new URL(name,import.meta.url),'utf8').replace(/^import .*;\r?$/gm,'').replace(/^export /gm,'');
const source=read('../browser/wallet-inventory-signing.spec.mjs');

for(const failed of [false,true])test(`inventory keyboard request awaits enabled state${failed?' and preserves readiness failure':''}`,async()=>{
 let release,started;
 const gate=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>started=resolve);
 const calls=[],failure=Error('controlled inventory readiness failure'),button={async press(key){assert.equal(key,'Enter');calls.push('keyboard');}};
 const page={async evaluate(){calls.push('prepare');},async bringToFront(){calls.push('foreground');},locator(id){assert.equal(id,'#inventory-resolve');return button;}};
 const expect=target=>({async toBeEnabled(options){assert.equal(target,button);assert.deepEqual(options,{timeout:30000});calls.push('waiting');started();await gate;if(failed)throw failure;calls.push('enabled');}});
 const request=new Function('expect',read('../helpers/wallet-inventory-ui.mjs')+';return requestInventoryUI;')(expect);
 const outcome=request(page,'resolveInventory',true).then(()=>({ok:true}),error=>({error}));
 try{
  assert.deepEqual(await Promise.race([waiting.then(()=>({waiting:true})),outcome]),{waiting:true});
  assert.deepEqual(calls,['prepare','foreground','waiting']);release();
  if(failed){assert.equal((await outcome).error,failure);assert.deepEqual(calls,['prepare','foreground','waiting']);}
  else{assert.deepEqual(await outcome,{ok:true});assert.deepEqual(calls,['prepare','foreground','waiting','enabled','keyboard']);}
 }finally{release();await outcome;}
});

test('inventory mouse request retains the original auto-waiting click path',async()=>{
 const calls=[],page={async evaluate(){calls.push('prepare');},locator(id){assert.equal(id,'#inventory-resolve');return {async click(){calls.push('click');}};}};
 const request=new Function('expect',read('../helpers/wallet-inventory-ui.mjs')+';return requestInventoryUI;')(()=>{throw Error('unexpected keyboard path');});
 await request(page);assert.deepEqual(calls,['prepare','click']);
});

async function inventoryHookProbe(title,{importError,signError,strict=false}={}){
 const bodies=[],before=[],after=[],scripts=[],budgets=[],stopped=Symbol('original wallet instrumentation checked'),window={},pending=[];
 let release,closed=0,imports=0,creates=0,opens=0,nativeCalls=0;
 const barrier=new Promise(resolve=>release=resolve),settings={},unlock={},args={request:true},extra={sentinel:true},result={signature:true};
 const verifier={other:extra,sign_wallet_inventory_ownership(...q){assert.deepEqual(q,[args,extra]);nativeCalls++;if(signError)throw signError;return result;}};
 class Wallet{
  static create(...q){assert.equal(this,Wallet);creates++;assert.deepEqual(q.slice(0,2),[settings,unlock]);assert.equal(q[3],extra);assert.equal(q[2].other,extra);return {verifier:q[2]};}
  static open(...q){assert.equal(this,Wallet);opens++;assert.deepEqual(q.slice(0,3),['original-wallet',settings,unlock]);assert.equal(q[4],extra);assert.equal(q[3].other,extra);return {verifier:q[3]};}
 }
 const page={addInitScript:async fn=>scripts.push(fn),evaluate:async fn=>{
  const code=String(fn);assert.equal(code.split("import('/dist/local-wallet.js')").length,2);
  return new Function('window','loadWallet',`return (${code.replace("import('/dist/local-wallet.js')",'loadWallet()')})();`)(window,async()=>{imports++;await barrier;if(importError)throw importError;return {BrowserLocalWallet:Wallet};});
 }};
 const service={close(){closed++;}},register=(name,body)=>bodies.push({name,body});register.beforeAll=fn=>before.push(fn);register.afterAll=fn=>after.push(fn);register.setTimeout=value=>budgets.push(value);
 const provision=async(actualPage,actualService,side,party,hold,realWriter,onLoaded)=>{
  assert.equal(actualPage,page);assert.equal(actualService,service);assert.ok(['BUY','SELL'].includes(side));assert.ok(['maker','taker'].includes(party));assert.equal(hold,true);assert.equal(realWriter??false,false);
  try{
   for(const script of scripts)pending.push(page.evaluate(script).catch(()=>{}));
   if(onLoaded){let done=false;const installing=onLoaded(page).finally(()=>done=true);await Promise.resolve();await Promise.resolve();assert.equal(done,false,'wallet import must finish before the fixture proceeds');release();await installing;}
   const wallets=[Wallet.create(settings,unlock,verifier,extra),Wallet.open('original-wallet',settings,unlock,verifier,extra)];
   if(strict){assert.throws(()=>wallets[0].verifier.sign_wallet_inventory_ownership(args,extra),/Native before strict intent/);assert.equal(nativeCalls,0);assert.equal(window.inventoryNativeCalls,1);throw stopped;}
   window.inventoryIntentCommits=1;
   for(const wallet of wallets){if(signError)assert.throws(()=>wallet.verifier.sign_wallet_inventory_ownership(args,extra),error=>error===signError);else assert.equal(wallet.verifier.sign_wallet_inventory_ownership(args,extra),result);}
   assert.equal(window.inventoryNativeCalls,2,'both original create/open verifier calls must be instrumented before wallets are used');assert.equal(nativeCalls,2);throw stopped;
  }finally{release();await Promise.all(pending);}
 };
 new Function('test','walletWatchServers','provisionFundingPair','provisionParticipantRedeemOwner','participantParameters',source)(register,async()=>service,()=>{throw Error('unexpected simple fixture');},provision,{});
 assert.equal(bodies.length,12);for(const fn of before)await fn();let error;
 try{await bodies.find(row=>row.name===title).body({page});}catch(e){error=e;}finally{for(const fn of after)await fn();}
 assert.equal(closed,1);assert.deepEqual(budgets,[240000]);return {error,stopped,imports,creates,opens,nativeCalls};
}

for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])test(`inventory ${side}/${party} awaits import before original create/open verifier capture`,async()=>{
 const r=await inventoryHookProbe(`owned inventory ${side}/${party} strictly persists original maker proof without releasing inventory`);assert.equal(r.error,r.stopped);assert.equal(r.imports,1);assert.equal(r.creates,1);assert.equal(r.opens,1);
});
for(const mode of ['nonboolean','expired','origin-before-intent','intent-storage','origin-after-intent','completion-storage','origin-after-completion'])test(`inventory ${mode} awaits original negative-path Native instrumentation`,async()=>{
 const r=await inventoryHookProbe(`owned inventory ${mode} preserves last durable record and never releases stock`);assert.equal(r.error,r.stopped);assert.equal(r.imports,1);
});
const positive='owned inventory BUY/maker strictly persists original maker proof without releasing inventory';
test('inventory import rejection reaches the fixture before either wallet captures a verifier',async()=>{
 const error=Error('controlled inventory import rejection'),r=await inventoryHookProbe(positive,{importError:error});assert.equal(r.error,error);assert.equal(r.creates+r.opens+r.nativeCalls,0);
});
test('inventory hook preserves exact Native return and thrown error identity',async()=>{
 const error=Error('controlled inventory signing rejection'),r=await inventoryHookProbe(positive,{signError:error});assert.equal(r.error,r.stopped);assert.equal(r.nativeCalls,2);
});
test('inventory positive instrumentation still rejects Native signing before strict intent',async()=>{
 const r=await inventoryHookProbe(positive,{strict:true});assert.equal(r.error,r.stopped);assert.equal(r.nativeCalls,0);
});

const links=[
 ['wallet-participant-redeem-owner.mjs','provisionParticipantRedeemOwner','provisionTwoLeg',7,5],
 ['wallet-two-leg.mjs','provisionTwoLeg','provisionFundingPair',5,8],
 ['wallet-funding-pair.mjs','provisionFundingPair','provisionMakerAccept',8,6],
 ['wallet-accept-browser.mjs','provisionMakerAccept','provisionMakerTake',6,6],
 ['wallet-maker-inbox.mjs','provisionMakerTake','provisionWalletBinding',6,6],
];
for(const [file,name,dependency,arity,nextArity]of links)test(`${name} forwards the awaited loaded hook without changing original fixture arguments`,async()=>{
 const page={},service={},hook=async()=>{},stopped=Symbol('before fixture work'),received=[];
 const fn=new Function(dependency,read('../helpers/'+file)+`;return ${name};`)((...args)=>{received.push(args);throw stopped;});
 const args={provisionParticipantRedeemOwner:[page,service,'BUY','taker',true,false],provisionTwoLeg:[page,service,'BUY','taker'],provisionFundingPair:[page,service,'BUY','taker',true,false,false],provisionMakerAccept:[page,'BUY','taker',undefined,undefined],provisionMakerTake:[page,'BUY','taker',undefined,undefined]}[name];assert.equal(args.length,arity-1);
 await assert.rejects(fn(...args,hook),error=>error===stopped);assert.equal(received.length,1);assert.equal(received[0].length,nextArity);assert.equal(received[0].at(-1),hook);
 const prefixes={provisionParticipantRedeemOwner:[page,service,'BUY','taker'],provisionTwoLeg:[page,service,'BUY','taker',true,false,false],provisionFundingPair:[page,'BUY','taker',undefined,undefined],provisionMakerAccept:[page,'BUY','taker',undefined,undefined],provisionMakerTake:[page,'BUY','taker','maker',undefined]};assert.deepEqual(received[0].slice(0,-1),prefixes[name]);
});

test('binding awaits the loaded hook after navigation and before wallet creation, including rejection',async()=>{
 const fn=new Function('loadTradingPage','fundingReviewFixture',read('../helpers/wallet-binding-browser.mjs')+';return provisionWalletBinding;')(async page=>{page.loaded=true;},()=>({legs:{bitcoin:{profile:{chain:'bitcoin'}}},context:{},candidates:{}}));
 for(const reject of [false,true]){
  const error=Error('controlled loaded-hook failure'),value={bound:true};let release,done=false,evaluations=0;const barrier=new Promise(resolve=>release=resolve),page={evaluate:async()=>{evaluations++;assert.equal(done,true,'wallet creation must wait for the loaded hook');return value;}};
  const pending=fn(page,'BUY','taker','maker',undefined,async actual=>{assert.equal(actual,page);assert.equal(page.loaded,true);await barrier;if(reject)throw error;done=true;});
  await Promise.resolve();await Promise.resolve();assert.equal(evaluations,0);release();if(reject){await assert.rejects(pending,e=>e===error);assert.equal(evaluations,0);}else assert.equal(await pending,value);
 }
});
