import test from 'node:test';
import assert from 'node:assert/strict';
import {openTradingParty,prepareAndBroadcastUI} from '../helpers/wallet-two-leg-ui.mjs';
import {expect as playwrightExpect} from '@playwright/test';
import {readFile} from 'node:fs/promises';

const helperSource=await readFile(new URL('../helpers/wallet-two-leg-ui.mjs',import.meta.url),'utf8');

function fundingReadProbe(){
 const start=helperSource.indexOf('const fundingSignals='),end=helperSource.indexOf('const {BrowserLocalWallet}',start);
 assert.ok(start>=0&&end>start,'funding reader observation must use the original public methods');
 const actionStart=helperSource.indexOf('const prepareFunding=observed.prepareFunding;'),actionEnd=helperSource.indexOf('observed.sendReady=',actionStart);
 assert.ok(actionStart>=0&&actionEnd>actionStart);
 let resolve,reject,resolveRead,rejectRead,now=100,calls=0,received,readReceived,readReceiver,syncError;
 const result=new Promise((yes,no)=>{resolve=yes;reject=no;}),readResult=new Promise((yes,no)=>{resolveRead=yes;rejectRead=no;}),window={};
 const observed={prepareFunding(...args){calls++;received=args;return result;}};
 class Backend{}
 for(const name of ['getVerifiedSnapshot','getConfirmedTransaction','scanConfirmedOutpoint','getIsolatedInputEvidence','getFeePolicyHint','withReviewedFunding'])Backend.prototype[name]=function(...args){readReceiver=this;readReceived=args;if(syncError)throw syncError;return readResult;};
 const prepare=new Function('window','BrowserChainBackend','observed','performance','AbortSignal',`${helperSource.slice(start,end)}${helperSource.slice(actionStart,actionEnd)}return observed.prepareFunding;`)(window,Backend,observed,{now:()=>now},AbortSignal);
 return {window,prepare,result,readResult,resolve,reject,resolveRead,rejectRead,backend:new Backend(),advance:()=>now=125,setSyncError:e=>{syncError=e;},get calls(){return calls;},get received(){return received;},get readReceived(){return readReceived;},get readReceiver(){return readReceiver;}};
}

test('funding read diagnostic preserves action arguments and original pending promise',async()=>{
 const p=fundingReadProbe(),options={approve:()=>true,private:'private-sentinel'};assert.equal(p.prepare(options),p.result);assert.equal(p.calls,1);assert.equal(p.received[0],options);
 assert.deepEqual(p.window.coreFundingReadDiagnostic,{status:'pending',elapsed_ms:0,calls:[],dropped:0});p.advance();p.resolve({secret:'private-sentinel'});await p.result;
 assert.deepEqual(p.window.coreFundingReadDiagnostic,{status:'completed',elapsed_ms:25,calls:[],dropped:0});
});

test('funding read diagnostic preserves receiver arguments promise and safe completion metadata',async()=>{
 const p=fundingReadProbe(),controller=new AbortController(),payload={secret:'private-sentinel'};p.prepare();assert.equal(p.backend.getVerifiedSnapshot(payload,controller.signal),p.readResult);assert.equal(p.readReceiver,p.backend);assert.equal(p.readReceived[0],payload);assert.equal(p.readReceived[1],controller.signal);p.advance();p.resolveRead(payload);await p.readResult;
 assert.deepEqual(p.window.coreFundingReadDiagnostic.calls,[{method:'getVerifiedSnapshot',call:1,started_ms:0,status:'completed',signal_id:1,signal_aborted:false,elapsed_ms:25}]);assert.ok(!JSON.stringify(p.window).includes('private-sentinel'));p.resolve(null);await p.result;
});

test('funding read diagnostic distinguishes parent cancellation without copying rejection text',async()=>{
 const p=fundingReadProbe(),controller=new AbortController(),error=Error('private-sentinel');p.prepare();assert.equal(p.backend.getFeePolicyHint('private-sentinel','6',controller.signal),p.readResult);controller.abort();p.advance();p.rejectRead(error);await assert.rejects(p.readResult,e=>e===error);
 assert.deepEqual(p.window.coreFundingReadDiagnostic.calls,[{method:'getFeePolicyHint',call:1,started_ms:0,status:'failed',signal_id:1,signal_aborted:true,elapsed_ms:25}]);assert.ok(!JSON.stringify(p.window).includes('private-sentinel'));p.reject(error);await assert.rejects(p.result,e=>e===error);assert.equal(p.window.coreFundingReadDiagnostic.status,'failed');
});

test('funding read diagnostic retains un-aborted failures and original synchronous error identity',async()=>{
 const p=fundingReadProbe(),controller=new AbortController(),error=Error('private-sentinel');p.prepare();p.setSyncError(error);assert.throws(()=>p.backend.getConfirmedTransaction({},'private-sentinel','1',controller.signal),e=>e===error);assert.equal(p.window.coreFundingReadDiagnostic.calls[0].signal_aborted,false);assert.equal(p.window.coreFundingReadDiagnostic.calls[0].status,'failed');assert.ok(!JSON.stringify(p.window).includes('private-sentinel'));p.resolve(null);await p.result;assert.equal(p.window.coreFundingReadDiagnostic.status,'declined');
});

test('funding read diagnostic bounds retained calls and groups only ephemeral parent signal numbers',async()=>{
 const p=fundingReadProbe(),a=new AbortController(),b=new AbortController();p.prepare();for(let i=0;i<67;i++)assert.equal(p.backend.scanConfirmedOutpoint('private-sentinel',i<66?a.signal:b.signal),p.readResult);p.resolveRead({secret:'private-sentinel'});await p.readResult;
 const d=p.window.coreFundingReadDiagnostic;assert.equal(d.calls.length,64);assert.equal(d.dropped,3);assert.deepEqual(d.calls.map(x=>x.call),Array.from({length:64},(_,i)=>i+4));assert.deepEqual(d.calls.map(x=>x.signal_id),[...Array(63).fill(1),2]);assert.ok(d.calls.every(x=>x.status==='completed'));assert.ok(!JSON.stringify(d).includes('private-sentinel'));p.resolve(null);await p.result;
});

test('funding read diagnostic ignores reads outside preparation and keeps later actions isolated',async()=>{
 const p=fundingReadProbe();assert.equal(p.backend.getVerifiedSnapshot(),p.readResult);assert.equal(p.window.coreFundingReadDiagnostic,undefined);p.prepare();p.backend.getIsolatedInputEvidence();const first=p.window.coreFundingReadDiagnostic;p.prepare();assert.notEqual(p.window.coreFundingReadDiagnostic,first);assert.deepEqual(p.window.coreFundingReadDiagnostic.calls,[]);p.resolveRead(null);await p.readResult;assert.equal(first.calls[0].status,'completed');assert.deepEqual(p.window.coreFundingReadDiagnostic.calls,[]);p.resolve(null);await p.result;p.backend.withReviewedFunding();assert.deepEqual(p.window.coreFundingReadDiagnostic.calls,[]);
});

function fundingAssertionProbe({failure,readError,hang=false}={}){
 const attachments=[],calls=[],diagnostic={status:'failed',elapsed_ms:30001,calls:[],dropped:0};let timer,cleared=false;
 const page={locator:()=>({async click(){}}),getByRole:()=>({async click(){}}),async evaluate(fn){const source=fn.toString();if(source==='()=>window.coreFundingPreparation')return {completed:false,error:'private-sentinel'};if(source.startsWith('()=>window.coreFundingReadDiagnostic')){calls.push('diagnostic');if(readError)throw readError;if(hang)return new Promise(()=>{});return diagnostic;}}};
 const expect=()=>({toBeUndefined(){throw failure;}}),test={info:()=>({async attach(name,value){attachments.push({name,...value});}})};
 const run=new Function('expect','test','setTimeout','clearTimeout',`return (${prepareAndBroadcastUI.toString()});`)(expect,test,(callback,ms)=>{assert.equal(ms,1000);timer=callback;return 42;},id=>{assert.equal(id,42);cleared=true;});
 return {run:()=>run(page,{}, {},{}),calls,attachments,diagnostic,expire:()=>timer(),get cleared(){return cleared;}};
}

test('funding failed preparation attaches bounded safe metadata and preserves original assertion error',async()=>{
 const error=Error('original funding assertion'),p=fundingAssertionProbe({failure:error});await assert.rejects(p.run(),e=>e===error);assert.deepEqual(p.calls,['diagnostic']);assert.equal(p.attachments.length,1);assert.equal(p.attachments[0].name,'funding-read-diagnostic');assert.deepEqual(JSON.parse(p.attachments[0].body),p.diagnostic);assert.ok(!p.attachments[0].body.includes('private-sentinel'));assert.equal(p.cleared,true);
});

test('funding diagnostic read failure cannot replace original preparation assertion',async()=>{
 const error=Error('original funding assertion'),p=fundingAssertionProbe({failure:error,readError:Error('private-sentinel')});await assert.rejects(p.run(),e=>e===error);assert.deepEqual(p.calls,['diagnostic']);assert.deepEqual(p.attachments,[]);assert.equal(p.cleared,true);
});

test('funding diagnostic read timeout remains bounded and retains original preparation assertion',async()=>{
 const error=Error('original funding assertion'),p=fundingAssertionProbe({failure:error,hang:true}),outcome=p.run().then(()=>null,e=>e);for(let i=0;i<30&&p.calls.length===0;i++)await Promise.resolve();assert.deepEqual(p.calls,['diagnostic']);p.expire();assert.equal(await outcome,error);assert.deepEqual(JSON.parse(p.attachments[0].body),{status:'unavailable'});assert.equal(p.cleared,true);
});

function readySendProbe(){
 const start=helperSource.indexOf('observed.sendReady=');
 assert.notEqual(start,-1,'READY send observation must use the original action');
 const end=helperSource.indexOf(';let uiCompleted',start);assert.notEqual(end,-1);
 let resolve,reject,now=100,calls=0,received;
 const result=new Promise((yes,no)=>{resolve=yes;reject=no;}),window={},actions={sendReady(...args){calls++;received=args;return result;}};
 const send=new Function('window','actions','performance',`return (${helperSource.slice(start+'observed.sendReady='.length,end)});`)(window,actions,{now:()=>now});
 return {window,result,resolve,reject,send,advance:()=>now=125,get calls(){return calls;},get received(){return received;}};
}

test('READY observation preserves original arguments and pending promise identity',async()=>{
 const p=readySendProbe(),relays=['fixture-a','fixture-b'],options={approve:()=>true};
 assert.equal(p.send(relays,options),p.result);assert.equal(p.calls,1);assert.equal(p.received[0],relays);assert.equal(p.received[1],options);
 assert.deepEqual(p.window.coreReadySendDiagnostic,{status:'pending',elapsed_ms:0,outcomes:[]});p.resolve(null);await p.result;
});

test('READY observation records bounded delivery statuses without wallet or relay payloads',async()=>{
 const p=readySendProbe();p.send();p.advance();p.resolve({accepted:1,secret:'private-sentinel',outcomes:[{status:'accepted',relay_url:'private-sentinel',event_id:'private-sentinel'},{status:'unknown',payload:'private-sentinel'}]});await p.result;
 assert.deepEqual(p.window.coreReadySendDiagnostic,{status:'completed',elapsed_ms:25,outcomes:['accepted','unknown']});assert.ok(!JSON.stringify(p.window).includes('private-sentinel'));
});

test('READY observation retains declined delivery without inventing accepted endpoints',async()=>{
 const p=readySendProbe();p.send();p.advance();p.resolve(null);await p.result;
 assert.deepEqual(p.window.coreReadySendDiagnostic,{status:'declined',elapsed_ms:25,outcomes:[]});
});

test('READY observation limits endpoint summaries and masks unexpected private status text',async()=>{
 const p=readySendProbe();p.send();p.resolve({outcomes:Array.from({length:12},(_,i)=>({status:i===0?'private-sentinel':'unknown'}))});await p.result;
 assert.deepEqual(p.window.coreReadySendDiagnostic.outcomes,['invalid',...Array(7).fill('unknown')]);assert.ok(!JSON.stringify(p.window).includes('private-sentinel'));
});

test('READY observation preserves original rejection without copying its private error',async()=>{
 const p=readySendProbe(),error=Error('private-sentinel');assert.equal(p.send(),p.result);p.advance();p.reject(error);await assert.rejects(p.result,e=>e===error);
 assert.deepEqual(p.window.coreReadySendDiagnostic,{status:'failed',elapsed_ms:25,outcomes:[]});assert.ok(!JSON.stringify(p.window).includes('private-sentinel'));
});

function readyAssertionProbe({failure,readError,hang=false}={}){
 const calls=[],attachments=[],diagnostic={status:'pending',elapsed_ms:0,outcomes:[]},assertions=[];let timer,cleared=false;
 const page={locator:id=>({id,async selectOption(){},async fill(){}}),getByLabel:()=>({async selectOption(){},async fill(){}}),getByRole:()=>({async click(){}}),async evaluate(fn){
  const source=fn.toString();
  if(source==='()=>window.coreJournalCreation')return {completed:true};
  if(source==='()=>window.coreReadyQueue')return {completed:true};
  if(source.startsWith('()=>window.coreReadySendDiagnostic')){calls.push('diagnostic');if(readError)throw readError;if(hang)return new Promise(()=>{});return diagnostic;}
 },};
 const expect=value=>value?.id?{async toHaveText(){},async toContainText(text,options){if(value.id==='#wallet-ready-transport-status'){assertions.push({text,options});if(failure)throw failure;}}}:playwrightExpect(value);
 const test={info:()=>({project:{use:{baseURL:'fixture-base'}},async attach(name,value){attachments.push({name,...value});}})};
 const run=new Function('expect','test','loadTradingPage','setTimeout','clearTimeout',`return (${openTradingParty.toString()});`)(expect,test,async()=>{},(callback,ms)=>{assert.equal(ms,1000);timer=callback;return 42;},id=>{assert.equal(id,42);cleared=true;});
 const party={id:'fixture',unlock:'fixture',session:{session_id:'fixture',bitcoin:{address:'fixture'},purity:{address:'fixture'}}},configs={bitcoin:{profile_json:'fixture'},purity:{profile_json:'fixture'}};
 return {run:()=>run(page,party,configs),calls,attachments,assertions,diagnostic,expire:()=>timer(),get cleared(){return cleared;}};
}

test('READY failed text assertion attaches the actual safe observation and retains original error',async()=>{
 const error=Error('original READY text assertion'),p=readyAssertionProbe({failure:error});await assert.rejects(p.run(),e=>e===error);
 assert.deepEqual(p.assertions,[{text:'2/2',options:{timeout:15000}}]);assert.deepEqual(p.calls,['diagnostic']);assert.equal(p.attachments.length,1);assert.equal(p.attachments[0].name,'ready-send-diagnostic');assert.equal(p.attachments[0].contentType,'application/json');assert.deepEqual(JSON.parse(p.attachments[0].body),p.diagnostic);assert.equal(p.cleared,true);
});

test('READY successful text assertion keeps its original budget and does not collect failure diagnostics',async()=>{
 const p=readyAssertionProbe();await p.run();assert.deepEqual(p.assertions,[{text:'2/2',options:{timeout:15000}}]);assert.deepEqual(p.calls,[]);assert.deepEqual(p.attachments,[]);
});

test('READY diagnostic acquisition failure cannot replace the original assertion error',async()=>{
 const error=Error('original READY text assertion'),p=readyAssertionProbe({failure:error,readError:Error('private-sentinel')});await assert.rejects(p.run(),e=>e===error);assert.deepEqual(p.calls,['diagnostic']);assert.deepEqual(p.attachments,[]);assert.equal(p.cleared,true);
});

test('READY diagnostic acquisition has a bounded wait while preserving the original failed assertion',async()=>{
 const error=Error('original READY text assertion'),p=readyAssertionProbe({failure:error,hang:true}),outcome=p.run().then(()=>null,e=>e);
 for(let i=0;i<30&&p.calls.length===0;i++)await Promise.resolve();assert.deepEqual(p.calls,['diagnostic']);p.expire();assert.equal(await outcome,error);assert.deepEqual(JSON.parse(p.attachments[0].body),{status:'unavailable'});assert.equal(p.cleared,true);
});

for(const [name,reason] of [
 ['policy refusal','fixture native policy refused preparation'],
 ['source refusal','fixture current proof no longer matches the intent'],
])test(`funding preparation preserves ${name} in its assertion`,async()=>{
 const calls=[],result={completed:false,error:reason};
 const page={
  locator(selector){assert.equal(selector,'#funding-prepare');return {click:async()=>calls.push('prepare')};},
  getByRole(role,options){assert.equal(role,'button');assert.deepEqual(options,{name:'Approve signature',exact:true});return {click:async()=>calls.push('approve')};},
  async evaluate(){calls.push('result');return result;},
 };
 await assert.rejects(prepareAndBroadcastUI(page,{}, {},{fundingCalls:[]}),error=>{
  assert.ok(error.message.includes(reason),'the assertion must retain the actual preparation refusal');
  return true;
 });
 assert.deepEqual(calls,['prepare','approve','result']);
 assert.deepEqual(result,{completed:false,error:reason});
});

function queueProbe(queueResult){
 const calls=[],locators=new WeakSet(),party={},wireContext={},summary={txid:'fixture-txid',wtxid:'fixture-wtxid',vsize:'200',fee_sat:'1000'};
 const window={coreFundingPreparation:{completed:true},coreFundingQueue:queueResult,coreFundingDispatch:{completed:true,state:'accepted'}};
 const page={
  locator(selector){
   assert.ok(['#funding-prepare','#funding-status','#funding-txid','#funding-queue','#funding-transport-status','#funding-broadcast'].includes(selector));
   const locator={selector,async click(){calls.push(selector);},async textContent(){assert.equal(selector,'#funding-txid');return summary.txid;}};
   locators.add(locator);return locator;
  },
  getByRole(role,options){
   assert.equal(role,'button');assert.equal(options.exact,true);
   assert.ok(['Approve signature','Approve Disclose your signed funding transaction','Approve Queue your funding transaction','Approve Broadcast your funding transaction'].includes(options.name));
   return {async click(){calls.push(options.name);}};
  },
  async evaluate(fn,argument){
   if(argument!==undefined){assert.deepEqual(argument,{party,wireContext});calls.push('summary');return summary;}
   const result=new Function('window',`return (${fn.toString()})();`)(window);
   assert.ok(Object.values(window).includes(result));
   calls.push(result===window.coreFundingPreparation?'preparation-result':result===queueResult?'queue-result':'dispatch-result');
   return result;
  },
 };
 const expect=value=>locators.has(value)?{async toContainText(text){
  const expected=value.selector==='#funding-status'?'kept and frozen':calls.includes('#funding-broadcast')?'report receipt of original money transactions':'lined up locally';
  assert.equal(text,expected);calls.push(text);
 }}:playwrightExpect(value);
 const run=new Function('expect',`return (${prepareAndBroadcastUI.toString()});`)(expect);
 return {calls,run:()=>run(page,party,wireContext,{setFundingSummary(value){assert.deepEqual(value,summary);calls.push('funding-summary');}})};
}

test('funding queue preserves the actual refusal and stops before broadcast',async()=>{
 const reason='fixture original funding queue authorization refused',result={completed:false,error:reason},probe=queueProbe(result);
 await assert.rejects(probe.run(),error=>{
  assert.ok(error.message.includes(reason),'the assertion must retain the actual queue refusal');
  return true;
 });
 assert.deepEqual(probe.calls,['#funding-prepare','Approve signature','preparation-result','kept and frozen','summary','funding-summary','#funding-queue','Approve Queue your funding transaction','queue-result']);
 assert.deepEqual(result,{completed:false,error:reason});
});

test('successful funding queue retains the original consent and broadcast sequence',async()=>{
 const probe=queueProbe({completed:true});assert.equal(await probe.run(),'fixture-txid');
 assert.deepEqual(probe.calls,['#funding-prepare','Approve signature','preparation-result','kept and frozen','summary','funding-summary','#funding-queue','Approve Queue your funding transaction','queue-result','lined up locally','#funding-broadcast','Approve Disclose your signed funding transaction','Approve Broadcast your funding transaction','dispatch-result','report receipt of original money transactions']);
});


function watchStartProbe({observe=()=>{},visibility='hidden',focused=false,locks={held:[{name:'private-sentinel'}],pending:[{clientId:'private-sentinel'}]}}={}){
 const start=helperSource.indexOf('const watchSignals='),end=helperSource.indexOf('const fundingSignals=',start);assert.ok(start>=0&&end>start,'watch startup observation must precede and preserve the original funding diagnostic');
 const rootStart=helperSource.indexOf('function(id,configs,options)'),rootEnd=helperSource.indexOf(';});await page.locator',rootStart);assert.ok(rootStart>=0&&rootEnd>rootStart);
 let now=100,resolve,reject,resolveRead,rejectRead,rootError,readError,received,receiver,readReceived,readReceiver,watchReceived,watchReceiver;const result=new Promise((yes,no)=>{resolve=yes;reject=no;}),readResult=new Promise((yes,no)=>{resolveRead=yes;rejectRead=no;}),window={};
 class Backend{}
 for(const name of ['getVerifiedSnapshot','getConfirmedTransaction','scanConfirmedOutpoint','getIsolatedInputEvidence','getFeePolicyHint','withReviewedFunding'])Backend.prototype[name]=function(...args){readReceived=args;readReceiver=this;if(readError)throw readError;return readResult;};
 Backend.prototype.unrelatedRead=function(){return readResult;};
 class Watcher{run(...args){watchReceived=args;watchReceiver=this;return readResult;}}
 const original=function(...args){received=args;receiver=this;if(rootError)throw rootError;return result;};
 const run=new Function('window','BrowserChainBackend','BrowserSwapWatcher','performance','AbortSignal','document','navigator','original',`${helperSource.slice(start,end)}return (${helperSource.slice(rootStart,rootEnd)});`)(window,Backend,Watcher,{now:()=>now},AbortSignal,{visibilityState:visibility,hasFocus:()=>focused},{locks:{async query(){return locks;}}},original);
 const signal=new AbortController(),id='private-sentinel',configs={secret:'private-sentinel'},owner={},options={signal:signal.signal,observe};
 return {window,result,readResult,resolve,reject,resolveRead,rejectRead,signal,id,configs,owner,options,backend:new Backend(),watcher:new Watcher(),start:()=>run.call(owner,id,configs,options),advance:()=>now=125,syncRootError:e=>rootError=e,syncReadError:e=>readError=e,get received(){return received;},get receiver(){return receiver;},get readReceived(){return readReceived;},get readReceiver(){return readReceiver;},get watchReceived(){return watchReceived;},get watchReceiver(){return watchReceiver;}};
}

test('watch startup observation preserves receiver arguments signal and original pending promise',async()=>{
 const p=watchStartProbe();assert.equal(p.start(),p.result);assert.equal(p.receiver,p.owner);assert.equal(p.received[0],p.id);assert.equal(p.received[1],p.configs);assert.equal(p.received[2].signal,p.signal.signal);
 assert.deepEqual(p.window.coreWatchStartDiagnostic,{status:'pending',elapsed_ms:0,watcher_entered:false,callback_entered:false,signal_aborted:false,calls:[],dropped:0});p.advance();p.resolve({secret:'private-sentinel'});await p.result;assert.equal(p.window.coreWatchStartDiagnostic.status,'completed');assert.equal(p.window.coreWatchStartDiagnostic.elapsed_ms,25);assert.ok(!JSON.stringify(p.window.coreWatchStartDiagnostic).includes('private-sentinel'));
});

test('watch startup observation preserves watcher receiver callback signal and promise',async()=>{
 const p=watchStartProbe(),callback=()=>({secret:'private-sentinel'});p.start();assert.equal(p.watcher.run(callback,p.signal.signal),p.readResult);assert.equal(p.watchReceiver,p.watcher);assert.equal(p.watchReceived[0],callback);assert.equal(p.watchReceived[1],p.signal.signal);assert.equal(p.window.coreWatchStartDiagnostic.watcher_entered,true);p.resolveRead(null);await p.readResult;p.resolve(null);await p.result;
});

test('watch startup reader observation preserves method receiver arguments promise and payload privacy',async()=>{
 const p=watchStartProbe(),request={secret:'private-sentinel'};p.start();assert.equal(p.backend.getVerifiedSnapshot(request,p.signal.signal),p.readResult);assert.equal(p.readReceiver,p.backend);assert.equal(p.readReceived[0],request);assert.equal(p.readReceived[1],p.signal.signal);p.advance();p.resolveRead(request);await p.readResult;assert.deepEqual(p.window.coreWatchStartDiagnostic.calls,[{method:'getVerifiedSnapshot',call:1,started_ms:0,status:'completed',signal_id:1,signal_aborted:false,elapsed_ms:25}]);assert.ok(!JSON.stringify(p.window.coreWatchStartDiagnostic).includes('private-sentinel'));p.resolve(null);await p.result;
});

test('watch startup metadata retains only64 calls and ephemeral signal numbers',async()=>{
 const p=watchStartProbe(),second=new AbortController();p.start();for(let i=0;i<67;i++)assert.equal(p.backend.getConfirmedTransaction({secret:'private-sentinel'},i<66?p.signal.signal:second.signal),p.readResult);p.resolveRead({secret:'private-sentinel'});await p.readResult;const d=p.window.coreWatchStartDiagnostic;assert.equal(d.calls.length,64);assert.equal(d.dropped,3);assert.deepEqual(d.calls.map(x=>x.call),Array.from({length:64},(_,i)=>i+4));assert.deepEqual(d.calls.map(x=>x.signal_id),[...Array(63).fill(1),2]);assert.ok(!JSON.stringify(d).includes('private-sentinel'));p.resolve(null);await p.result;
});

test('watch startup reader rejection preserves error identity and captures cancellation without error text',async()=>{
 const p=watchStartProbe(),error=Error('private-sentinel');p.start();assert.equal(p.backend.getFeePolicyHint('private-sentinel',p.signal.signal),p.readResult);p.signal.abort();p.advance();p.rejectRead(error);await assert.rejects(p.readResult,e=>e===error);const d=p.window.coreWatchStartDiagnostic;assert.equal(d.calls[0].status,'failed');assert.equal(d.calls[0].signal_aborted,true);assert.equal(d.calls[0].elapsed_ms,25);assert.ok(!JSON.stringify(d).includes('private-sentinel'));p.reject(error);await assert.rejects(p.result,e=>e===error);assert.equal(d.status,'failed');assert.equal(d.signal_aborted,true);
});

test('watch startup synchronous reader or wallet failure keeps original exception identity',async()=>{
 const p=watchStartProbe(),error=Error('private-sentinel');p.start();p.syncReadError(error);assert.throws(()=>p.backend.scanConfirmedOutpoint({},p.signal.signal),e=>e===error);assert.equal(p.window.coreWatchStartDiagnostic.calls[0].status,'failed');p.reject(error);await assert.rejects(p.result,e=>e===error);const other=watchStartProbe();other.syncRootError(error);assert.throws(()=>other.start(),e=>e===error);assert.equal(other.window.coreWatchStartDiagnostic.status,'failed');assert.ok(!JSON.stringify(other.window.coreWatchStartDiagnostic).includes('private-sentinel'));
});

test('watch first callback records only entry and forwards original status and action promises',async()=>{
 let seen,readyCalls=0;const readyResult=Promise.resolve({secret:'private-sentinel'}),status={private:'private-sentinel'},p=watchStartProbe({observe:(s,actions)=>{seen=s;assert.equal(actions.queueReady('private-sentinel'),readyResult);}});p.start();p.advance();await p.received[2].observe(status,{queueReady(value){assert.equal(value,'private-sentinel');readyCalls++;return readyResult;}});assert.equal(seen,status);assert.equal(readyCalls,1);const d=p.window.coreWatchStartDiagnostic;assert.equal(d.status,'observed');assert.equal(d.callback_entered,true);assert.equal(d.elapsed_ms,25);assert.equal(p.backend.getVerifiedSnapshot(),p.readResult);assert.deepEqual(d.calls,[]);p.resolveRead(null);await p.readResult;p.resolve(null);await p.result;assert.equal(d.status,'observed');assert.ok(!JSON.stringify(d).includes('private-sentinel'));
});

test('watch snapshot reports only focus state abort flag and lock counts without lock names or private values',async()=>{
 const p=watchStartProbe({visibility:'private-sentinel'});assert.equal(p.backend.unrelatedRead(),p.readResult);assert.equal(p.window.coreWatchStartDiagnostic,undefined);p.start();p.signal.abort();p.advance();const d=await p.window.coreWatchStartSnapshot();assert.equal(d.signal_aborted,true);assert.equal(d.elapsed_ms,25);assert.equal(d.visibility_state,'other');assert.equal(d.has_focus,false);assert.deepEqual(d.locks,{held:1,pending:1});assert.ok(!JSON.stringify(d).includes('private-sentinel'));p.resolveRead(null);await p.readResult;p.resolve(null);await p.result;
});

function watchStartAssertionProbe({failure,readError,hang=false,attachError}={}){
 const calls=[],attachments=[],assertions=[],diagnostic={status:'pending',watcher_entered:false,callback_entered:false,elapsed_ms:15001,calls:[],dropped:0,signal_aborted:false,visibility_state:'hidden',has_focus:false,locks:{held:1,pending:0}};let timer,cleared=false;
 const page={locator:id=>({id,async selectOption(){},async fill(){}}),getByLabel:()=>({async fill(){},async selectOption(){}}),getByRole:()=>({async click(){}}),async evaluate(fn){const text=fn.toString();if(text==='()=>window.coreJournalCreation'||text==='()=>window.coreReadyQueue')return {completed:true};if(text.startsWith('()=>window.coreWatchStartSnapshot')){calls.push('diagnostic');if(readError)throw readError;if(hang)return new Promise(()=>{});return diagnostic;}}};
 const expect=value=>value?.id?{async toHaveText(){},async toContainText(text,options){if(value.id==='#wallet-watch-status'){assertions.push({text,options});if(failure)throw failure;}}}:playwrightExpect(value),test={info:()=>({project:{use:{baseURL:'fixture-base'}},async attach(name,value){if(attachError)throw attachError;attachments.push({name,...value});}})};
 const run=new Function('expect','test','loadTradingPage','setTimeout','clearTimeout',`return (${openTradingParty.toString()});`)(expect,test,async()=>{},(fn,ms)=>{assert.equal(ms,1000);timer=fn;return 42;},id=>{assert.equal(id,42);cleared=true;});
 const party={id:'fixture',unlock:'fixture',session:{session_id:'fixture',bitcoin:{address:'fixture'},purity:{address:'fixture'}}},configs={bitcoin:{profile_json:'fixture'},purity:{profile_json:'fixture'}};
 return {run:()=>run(page,party,configs),calls,attachments,assertions,diagnostic,expire:()=>timer(),get cleared(){return cleared;}};
}

test('watch first-status failure attaches bounded metadata and keeps original15s assertion error',async()=>{
 const error=Error('original watch assertion'),p=watchStartAssertionProbe({failure:error});await assert.rejects(p.run(),e=>e===error);assert.deepEqual(p.assertions,[{text:'both original contracts',options:{timeout:15000}}]);assert.deepEqual(p.calls,['diagnostic']);assert.equal(p.attachments[0].name,'watch-start-diagnostic');assert.equal(p.attachments[0].contentType,'application/json');assert.deepEqual(JSON.parse(p.attachments[0].body),p.diagnostic);assert.equal(p.cleared,true);
});

test('watch successful first-status assertion keeps original15s budget and does not read failure metadata',async()=>{
 const p=watchStartAssertionProbe();await p.run();assert.deepEqual(p.assertions,[{text:'both original contracts',options:{timeout:15000}}]);assert.deepEqual(p.calls,[]);assert.deepEqual(p.attachments,[]);
});

test('watch diagnostic read or attachment failure cannot replace original assertion error',async()=>{
 const error=Error('original watch assertion');for(const extra of [{readError:Error('private-sentinel')},{attachError:Error('private-sentinel')}]){const p=watchStartAssertionProbe({failure:error,...extra});await assert.rejects(p.run(),e=>e===error);assert.deepEqual(p.calls,['diagnostic']);assert.deepEqual(p.attachments,[]);assert.equal(p.cleared,true);}
});

test('watch failed-status diagnostic acquisition is limited to1s and retains original assertion',async()=>{
 const error=Error('original watch assertion'),p=watchStartAssertionProbe({failure:error,hang:true}),outcome=p.run().then(()=>null,e=>e);for(let i=0;i<30&&p.calls.length===0;i++)await Promise.resolve();assert.deepEqual(p.calls,['diagnostic']);p.expire();assert.equal(await outcome,error);assert.deepEqual(JSON.parse(p.attachments[0].body),{status:'unavailable'});assert.equal(p.cleared,true);
});
