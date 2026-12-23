import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const source=readFileSync(new URL('../browser/installed-wallet-refund.spec.mjs',import.meta.url),'utf8').replace(/^import .*;\r?$/gm,'');

async function provisionProbe({importError,callbackError,live=false,side='SELL',initiator='maker'}={}){
 const actualSource=live?readFileSync(new URL('../browser/installed-wallet-refund-live-ui.spec.mjs',import.meta.url),'utf8').replace(/^import .*;\r?$/gm,''):source;
 const stopped=Symbol('provision observed'),scripts=[],worlds=[],bodies=[],budgets=[];
 const context={addInitScript:async fn=>scripts.push(fn),close:async()=>{}},service={close(){}};
 const register=(_title,body)=>bodies.push(body);register.setTimeout=value=>budgets.push(value);
 let captures=0,operations=0;
 const provision=async(_page,actualContext,actualService,actualSide,actualInitiator,onLoaded)=>{
  assert.equal(actualContext,context);assert.equal(actualService,service);assert.equal(actualSide,side);assert.equal(actualInitiator,initiator);
  try{
   for(const party of ['maker','taker']){
    let release;const barrier=new Promise(resolve=>release=resolve),window={},pending=[],guard={party};
    class Journal{async withWriter(fn,actualGuard){operations++;assert.equal(actualGuard,guard);return fn(this.writer);}}
    const journal=new Journal();
    const loadJournal=async()=>{await barrier;if(importError)throw importError;return {BrowserSwapJournal:Journal};};
    const page={evaluate:async fn=>{
     const code=String(fn);assert.equal(code.split("import('/dist/journal.js')").length,2);
     return new Function('window','loadJournal',`return (${code.replace("import('/dist/journal.js')",'loadJournal()')})();`)(window,loadJournal);
    }};
    worlds.push({release,pending});
    for(const script of scripts)pending.push(page.evaluate(script).catch(()=>{}));
    if(onLoaded){
     let finished=false;const installing=onLoaded(page).finally(()=>{finished=true;});
     await Promise.resolve();await Promise.resolve();assert.equal(finished,false,'journal import must complete before the loaded hook returns');
     release();await installing;
    }
    for(let revision=0;revision<2;revision++){
     const writer={party,revision,read:async()=>({party,revision})};journal.writer=writer;
     const action=journal.withWriter(async active=>{
      assert.equal(window.uiOriginalWriter,active,'the current page must capture its writer before the callback uses it');
      assert.deepEqual(await window.uiOriginalWriter.read(),{party,revision});captures++;
      if(callbackError)throw callbackError;
      return active;
     },guard);
     assert.equal(await action,writer);
    }
   }
   throw stopped;
  }finally{
   for(const w of worlds)w.release();
   await Promise.all(worlds.flatMap(w=>w.pending));
  }
 };
 new Function('test','walletWatchServers','provisionRefundUI',actualSource)(register,async()=>service,provision);
 assert.equal(bodies.length,live?4:8);
 const index=live?(side==='BUY'?2:0)+(initiator==='taker'?1:0):0;
 let error;try{await bodies[index]({page:{},context,browser:{}},{});}catch(e){error=e;}
 assert.deepEqual(budgets,[live?600000:420000]);
 return {error,stopped,captures,operations};
}

test('installed refund awaits delayed writer capture on both maker and taker pages',async()=>{
 const result=await provisionProbe();assert.equal(result.error,result.stopped);assert.equal(result.captures,4);assert.equal(result.operations,4);
});

test('installed refund propagates capture import failure before journal use',async()=>{
 const importError=Error('controlled journal import failure'),result=await provisionProbe({importError});assert.equal(result.error,importError);assert.equal(result.operations,0);
});

test('installed refund capture preserves the original callback error and guard',async()=>{
 const callbackError=Error('controlled writer callback failure'),result=await provisionProbe({callbackError});assert.equal(result.error,callbackError);assert.equal(result.captures,1);assert.equal(result.operations,1);
});

for(const side of ['SELL','BUY'])for(const initiator of ['maker','taker'])test(`live refund UI ${side}/${initiator} awaits capture before both original writers run`,async()=>{
 const result=await provisionProbe({live:true,side,initiator});assert.equal(result.error,result.stopped);assert.equal(result.captures,4);assert.equal(result.operations,4);
});

test('live refund UI import failure reaches the fixture before either writer runs',async()=>{
 const importError=Error('controlled live journal import failure'),result=await provisionProbe({live:true,importError});assert.equal(result.error,importError);assert.equal(result.operations,0);
});

test('live refund UI capture retains the original callback error and guard',async()=>{
 const callbackError=Error('controlled live writer callback failure'),result=await provisionProbe({live:true,callbackError});assert.equal(result.error,callbackError);assert.equal(result.captures,1);assert.equal(result.operations,1);
});
