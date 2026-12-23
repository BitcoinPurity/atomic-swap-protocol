import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../browser/wallet-receipt-ui.spec.mjs',import.meta.url),'utf8').replace(/^import .*;\r?$/gm,'');

async function receiptHookProbe({importError,actionError,historyError}={}){
 const stopped=Symbol('watch hooks observed'),scripts=[],worlds=[],bodies=[],before=[],after=[],budgets=[],initErrors=[],failures=[];
 let watches=0,actions=0,notices=0,historyReads=0,closed=0;
 const context={addInitScript:async fn=>scripts.push(fn)},service={close(){closed++;}},seedPage={};
 const register=(title,body)=>{if(!/ \[(?:lineage (?:legacy|v3)|pending receipt (?:carriers|v3 from v2))\]$/.test(title))bodies.push({title,body});};register.setTimeout=value=>budgets.push(value);register.beforeAll=fn=>before.push(fn);register.afterAll=fn=>after.push(fn);
 register.describe={serial:(_title,body)=>body()};register.afterEach=()=>{};register.info=()=>({testId:'receipt-hook-unit'});
 const provision=async(page,actualContext,actualService,side,initiator,onLoaded)=>{
  assert.equal(page,seedPage);assert.equal(actualContext,context);assert.equal(actualService,service);assert.equal(side,'SELL');assert.equal(initiator,'maker');
  try{
   for(const party of ['maker','taker']){
    let release;const barrier=new Promise(resolve=>release=resolve),window={},pending=[],id=party+'-session',cfg={party},signal=new AbortController().signal,history={party,original:true},historyArgument={party};
    class Wallet{
     async getReceiptSigningHistory(argument){assert.equal(this,wallet);assert.equal(argument,historyArgument);historyReads++;if(historyError)throw historyError;return history;}
     async runSwapWatch(actualId,actualCfg,options){
      watches++;assert.equal(this,wallet);assert.equal(actualId,id);assert.equal(actualCfg,cfg);assert.equal(options.signal,signal);
      return options.observe(status,Object.fromEntries(['stageReceiptProposal','getPublicReceiptHistory'].map(name=>[name,async(request,guard)=>{
       assert.equal(request,requestArgument);assert.equal(guard,guardArgument);actions++;await actionBarrier;if(actionError)throw actionError;return actionResult;
      }])));
     }
    }
    const wallet=new Wallet(),status={party,round:1},requestArgument={party},guardArgument={party},actionResult={party,returned:true};let actionRelease,actionBarrier;
    const loadWallet=async()=>{await barrier;if(importError)throw importError;return {BrowserLocalWallet:Wallet};};
    const loadedPage={evaluate:async fn=>{const code=String(fn);assert.equal(code.split("import('/dist/local-wallet.js')").length,2);return new Function('window','loadWallet',`return (${code.replace("import('/dist/local-wallet.js')",'loadWallet()')})();`)(window,loadWallet);}};
    worlds.push({release,pending});for(const script of scripts)pending.push(loadedPage.evaluate(script).catch(error=>initErrors.push(error)));
    if(onLoaded){let finished=false;const installation=onLoaded(loadedPage).finally(()=>{finished=true;});await Promise.resolve();await Promise.resolve();assert.equal(finished,false,'the loaded hook must await its wallet import');release();await installation;}
    try{assert.equal(await wallet.getReceiptSigningHistory(historyArgument),history);}catch(error){
     assert.equal(window.receiptFailures?.length,1,'history failures must be captured by the installed page hook');assert.equal(window.receiptFailures[0].name,'getReceiptSigningHistory');assert.equal(window.receiptFailures[0].message,historyError.message);assert.equal(window.receiptFailures[0].stack,historyError.stack);failures.push(...window.receiptFailures);throw error;
    }
    await wallet.runSwapWatch(id,cfg,{signal,observe:async(actualStatus,wrapped)=>{
     assert.equal(actualStatus,status);
     for(const name of ['stageReceiptProposal','getPublicReceiptHistory']){
      actionBarrier=new Promise(resolve=>actionRelease=resolve);let notified=0;window.receiptAwait={name,resolve(){notified++;notices++;}};
      const operation=wrapped[name](requestArgument,guardArgument);
      try{
       await Promise.resolve();await Promise.resolve();assert.equal(notified,0,'completion must not be announced before the actual action returns');actionRelease();
       let value,error;try{value=await operation;}catch(e){error=e;}
       assert.equal(notified,1,'the actual completed action must notify the original receipt waiter');
       if(error){assert.equal(window.receiptFailures?.length,1);assert.equal(window.receiptFailures[0].name,name);assert.equal(window.receiptFailures[0].message,error.message);assert.equal(window.receiptFailures[0].stack,error.stack);failures.push(...window.receiptFailures);throw error;}
       assert.equal(value,actionResult);
      }finally{actionRelease();await operation.catch(()=>{});}
     }
    }});
   }
   throw stopped;
  }finally{for(const world of worlds)world.release();await Promise.all(worlds.flatMap(world=>world.pending));}
 };
 new Function('test','walletWatchServers','provisionParticipantRedeemUI',source)(register,async()=>service,provision);assert.equal(bodies.length,5);
 for(const hook of before)await hook();let error;
 try{await bodies.find(v=>v.title==='actual receipt UI SELL/maker independent dialogs both public signatures and current pair').body({page:seedPage,context});}catch(e){error=e;}finally{for(const hook of after)await hook();}
 assert.deepEqual(budgets,[480000]);assert.equal(closed,1);
 return {error,stopped,watches,actions,notices,historyReads,failures,initErrors};
}

test('receipt watch hooks await imports on both pages and notify only completed original actions',async()=>{
 const r=await receiptHookProbe();assert.equal(r.error,r.stopped);assert.equal(r.watches,2);assert.equal(r.actions,4);assert.equal(r.notices,4);assert.equal(r.historyReads,2);assert.deepEqual(r.failures,[]);assert.deepEqual(r.initErrors,[]);
});

test('receipt watch import failure reaches the fixture before any watch or action starts',async()=>{
 const error=Error('controlled receipt hook import failure'),r=await receiptHookProbe({importError:error});assert.equal(r.error,error);assert.equal(r.watches,0);assert.equal(r.actions,0);assert.equal(r.historyReads,0);assert.equal(r.notices,0);
});

test('receipt action failure retains the original rejection and records completion and diagnostic',async()=>{
 const error=Error('controlled receipt action failure'),r=await receiptHookProbe({actionError:error});assert.equal(r.error,error);assert.equal(r.watches,1);assert.equal(r.actions,1);assert.equal(r.notices,1);assert.equal(r.failures.length,1);assert.equal(r.failures[0].name,'stageReceiptProposal');
});

test('receipt history hook retains the original error and diagnostic before watching',async()=>{
 const error=Error('controlled receipt history failure'),r=await receiptHookProbe({historyError:error});assert.equal(r.error,error);assert.equal(r.historyReads,1);assert.equal(r.watches,0);assert.equal(r.actions,0);assert.equal(r.failures.length,1);assert.equal(r.failures[0].name,'getReceiptSigningHistory');
});

test('receipt cold reload awaits fresh page hooks before the original history watcher starts',async()=>{
 const begin=source.indexOf('await maker.reload();'),end=source.indexOf("await maker.locator('#wallet-id').selectOption",begin);assert.ok(begin>=0&&end>begin);
 const register=()=>{};register.beforeAll=()=>{};register.afterAll=()=>{};register.afterEach=()=>{};register.describe={serial:(_title,body)=>body()};
 const reloadSetup=new Function('test','walletWatchServers','provisionParticipantRedeemUI',source+'\nreturn async maker=>{'+source.slice(begin,end)+'};')(register,()=>{throw Error('unexpected service start');},()=>{throw Error('unexpected fixture start');});
 let release,loading=false,finished=false,reloads=0,notices=0,actions=0,window,Wallet;const barrier=new Promise(resolve=>release=resolve),result={cold:true};
 const maker={reload:async()=>{reloads++;window={};Wallet=class{async getReceiptSigningHistory(){return [];}async runSwapWatch(id,cfg,options){assert.equal(id,'cold-session');return options.observe({cold:true},{getPublicReceiptHistory:async()=>{actions++;return result;}});}};},evaluate:async fn=>{
  const code=String(fn);assert.equal(code.split("import('/dist/local-wallet.js')").length,2);
  return new Function('window','loadWallet',`return (${code.replace("import('/dist/local-wallet.js')",'loadWallet()')})();`)(window,async()=>{loading=true;await barrier;return {BrowserLocalWallet:Wallet};});
 }};
 const setup=reloadSetup(maker).finally(()=>{finished=true;});
 try{
  await Promise.resolve();await Promise.resolve();await Promise.resolve();
  if(loading)assert.equal(finished,false,'the cold setup must await its new document import');release();await setup;
  window.receiptAwait={name:'getPublicReceiptHistory',resolve(){notices++;}};
  const actual=await new Wallet().runSwapWatch('cold-session',{}, {observe:async(_status,callbacks)=>callbacks.getPublicReceiptHistory()});
  assert.equal(actual,result);assert.equal(actions,1);assert.equal(notices,1,'the original cold reload continuation must install its completion hook');assert.equal(reloads,1);assert.equal(loading,true);
 }finally{release();await setup;}
});

test('cold receipt observation waits for a real isolated callback before checking the UI',async()=>{
 const begin=source.indexOf('async function waitForColdReceiptWatch(');
 const end=source.indexOf('\nasync function ',begin+1);
 assert.ok(begin>=0&&end>begin,'cold observation helper is missing');
 const testWait=new Function('expect',source.slice(begin,end)+'\nreturn waitForColdReceiptWatch;');
 const events=[],state={};
 const page={
  evaluate:async fn=>new Function('globalThis','return ('+String(fn)+')();')(state),
  locator:id=>({click:async()=>{events.push(id);}}),
 };
 const expect=Object.assign(()=>({toContainText:async value=>events.push(value)}),{
  poll:(read,options)=>({toBe:async expected=>{
   assert.equal(options.timeout,15000);
   assert.notEqual(await read(),expected);
   events.push('isolated callback');
   state.receiptColdWatch=true;
   assert.equal(await read(),expected);
  }}),
 });
 await testWait(expect)(page);
 assert.deepEqual(events,['#wallet-watch-start','isolated callback','isolated monitoring']);
});
