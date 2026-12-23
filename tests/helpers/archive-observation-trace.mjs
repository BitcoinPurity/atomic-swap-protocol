const traces=new Map(),installed=new WeakSet(),readTraces=new Map(),readSinkPages=new WeakSet();
const networkTraces=new Map(),networkPages=new WeakMap();
const aggregateTraces=new Map();
const aggregateMethods=['observe','writer','watcher','snapshot','discovery','transaction','outpoint','database','storage','large_json_parse','readonly_get','readonly_after_get','readonly_result'];
const kinds=new Set(['ready','input','change','click','state','truncated','coalesced']);
const targets=new Set(['none','bitcoin_profile','purity_profile','scope','observe','redeem_parameter']);
const recoveryStates=new Set(['missing','configuration_changed','busy','failed','complete','other']);
const redeemStates=new Set(['missing','unobserved','verified','not_found','other']);
const readMethods=new Set(['observe','watcher','writer','snapshot','transaction','outpoint','discovery','locks','database','storage']);
const readPhases=new Set(['begin','completed','failed','truncated']);

export function safeArchiveObservationReadEvent(row){
 if(!row||typeof row!=='object'||Object.keys(row).sort().join()!=='at_ms,call,held_locks,method,pending_locks,phase,signal_aborted')return null;
 if(!readMethods.has(row.method)||!readPhases.has(row.phase)||!Number.isSafeInteger(row.call)||row.call<0||!Number.isInteger(row.at_ms)||row.at_ms<0||row.at_ms>86400000||row.signal_aborted!==null&&typeof row.signal_aborted!=='boolean')return null;
 for(const value of [row.held_locks,row.pending_locks])if(value!==null&&(!Number.isSafeInteger(value)||value<0))return null;
 return {method:row.method,phase:row.phase,call:row.call,at_ms:row.at_ms,signal_aborted:row.signal_aborted,held_locks:row.held_locks,pending_locks:row.pending_locks};
}

export async function installArchiveObservationReadsInPage({sink},load=specifier=>import(specifier)){
 if(globalThis.__purityArchiveObservationReadsInstalled)return;
 Object.defineProperty(globalThis,'__purityArchiveObservationReadsInstalled',{value:true});
 const [{BrowserWalletRecoveryArchive:Archive},{BrowserSwapWatcher:Watcher},{BrowserSwapJournal:Journal},{BrowserChainBackend:Backend}]=await Promise.all(['/dist/local-wallet.js','/dist/watcher.js','/dist/journal.js','/dist/chain-backend.js'].map(load));
 const started=performance.now();let active=0,sequence=0,count=0;
 const emit=(method,phase,call,signal=null,held_locks=null,pending_locks=null)=>{
  if(count>128)return;const elapsed=performance.now()-started,at_ms=Number.isFinite(elapsed)?Math.max(0,Math.min(86400000,Math.floor(elapsed))):0;
  const row={method,phase:count===128?'truncated':phase,call,at_ms,signal_aborted:signal?.aborted??null,held_locks,pending_locks};count++;
  try{globalThis[sink](row)?.catch(()=>{});}catch{}
 };
 const locks=()=>{
  try{void navigator.locks.query().then(value=>emit('locks','completed',0,null,value.held.length,value.pending.length),()=>emit('locks','failed',0));}catch{emit('locks','failed',0);}
 };
 const wrap=(owner,name,method,root=false)=>{
  const original=owner.prototype[name];
  owner.prototype[name]=function(...args){
   if(!root&&active===0)return original.apply(this,args);
   if(root)active++;const call=++sequence,last=args.at(-1),candidate=last instanceof AbortSignal?last:typeof last==='object'&&last!==null?Object.getOwnPropertyDescriptor(last,'signal')?.value:undefined,signal=candidate instanceof AbortSignal?candidate:null;
   emit(method,'begin',call,signal);if(root)locks();
   const finish=phase=>{emit(method,phase,call,signal);if(root)active--;};let result;
   try{result=original.apply(this,args);}catch(error){finish('failed');throw error;}
   void result.then(()=>finish('completed'),()=>finish('failed'));return result;
  };
 };
 wrap(Archive,'observeRecoveryFunding','observe',true);wrap(Watcher,'run','watcher');wrap(Journal,'withWriter','writer');
 wrap(Backend,'getVerifiedSnapshot','snapshot');wrap(Backend,'getConfirmedTransaction','transaction');wrap(Backend,'scanConfirmedOutpoint','outpoint');
 wrap(Backend,'discoverConfirmedScript','discovery');
 const wrapEvents=(owner,name,method,success,failure)=>{
  const original=owner.prototype[name];
  owner.prototype[name]=function(...args){
   if(active===0)return original.apply(this,args);
   const call=++sequence;emit(method,'begin',call);let result,finished=false;
   const finish=phase=>{if(finished)return;finished=true;emit(method,phase,call);};
   try{result=original.apply(this,args);}catch(error){finish('failed');throw error;}
   result.addEventListener(success,()=>finish('completed'),{once:true,passive:true});
   result.addEventListener(failure,()=>finish('failed'),{once:true,passive:true});
   return result;
  };
 };
 wrapEvents(IDBFactory,'open','database','success','error');
 wrapEvents(IDBDatabase,'transaction','storage','complete','abort');
}

export function installArchiveObservationNetworkTrace(page,info,clock=()=>performance.now()){
 if(networkPages.has(page))return;
 let entry=networkTraces.get(info.testId);
 if(!entry){entry={data:{format:'purity-test-archive-observation-network-v1',clock:'relative_to_network_install',events:[],truncated:false,ignored_requests:0},started:clock(),now:clock,sequence:0,cleanups:[]};networkTraces.set(info.testId,entry);}
 const {data}=entry,requests=new WeakMap(),ops=new Set(['tip','header','block','transaction']);
 const bounded=value=>Number.isFinite(value)?Math.max(0,Math.min(86400000,Math.round(value))):0;
 const duration=(end,start)=>Number.isFinite(end)&&Number.isFinite(start)&&start>=0&&end>=start?Math.min(86400000,Math.round(end-start)):null;
 const emit=row=>{if(data.events.length===512){data.truncated=true;return;}data.events.push(row);};
 const begin=request=>{
  if(data.events.length===512){data.truncated=true;return;}
  if(request.method()!=='POST')return;
  let op;try{const body=request.postDataJSON();op=body===null?'unavailable':body?.op;}catch{data.ignored_requests++;return;}
  if(op!=='unavailable'&&!ops.has(op)){data.ignored_requests++;return;}
  const started=entry.now(),call=++entry.sequence;requests.set(request,{op,call,started});
  emit({op,call,phase:'begin',at_ms:bounded(started-entry.started),elapsed_ms:null,request_ms:null,headers_ms:null,body_ms:null});
 };
 const finish=(request,phase)=>{
  const call=requests.get(request);if(!call)return;requests.delete(request);let timing={};try{timing=request.timing();}catch{}
  const at=entry.now();emit({op:call.op,call:call.call,phase,at_ms:bounded(at-entry.started),elapsed_ms:duration(at,call.started),request_ms:duration(timing.responseEnd,timing.requestStart),headers_ms:duration(timing.responseStart,timing.requestStart),body_ms:duration(timing.responseEnd,timing.responseStart)});
 };
 const completed=request=>finish(request,'completed'),failed=request=>finish(request,'failed');
 page.on('request',begin);page.on('requestfinished',completed);page.on('requestfailed',failed);
 const cleanup=()=>{page.off('request',begin);page.off('requestfinished',completed);page.off('requestfailed',failed);networkPages.delete(page);};
 networkPages.set(page,cleanup);entry.cleanups.push(cleanup);
}

export async function installArchiveObservationReadTrace(page,info){
 let trace=readTraces.get(info.testId);
 if(!trace){trace={format:'purity-test-archive-observation-reads-v1',clock:'relative_to_install',events:[],truncated:false,rejected_events:0};readTraces.set(info.testId,trace);}
 if(!readSinkPages.has(page)){
  await page.exposeFunction('__purityArchiveObservationReadSink',row=>{
   const safe=safeArchiveObservationReadEvent(row);if(!safe){trace.rejected_events++;return;}
   if(safe.phase==='truncated'||trace.events.length===128){trace.truncated=true;return;}
   trace.events.push(safe);
  });readSinkPages.add(page);
 }
 await page.evaluate(installArchiveObservationReadsInPage,{sink:'__purityArchiveObservationReadSink'});
}

export function safeArchiveObservationAggregate(row){
 if(!row||typeof row!=='object'||Object.keys(row).sort().join()!=='at_ms,document_index,limit_hit,methods'||!Number.isInteger(row.document_index)||row.document_index<0||row.document_index>3||!Number.isInteger(row.at_ms)||row.at_ms<0||row.at_ms>86400000||typeof row.limit_hit!=='boolean')return null;
 if(!row.methods||typeof row.methods!=='object'||Object.keys(row.methods).sort().join()!==[...aggregateMethods].sort().join())return null;
 const methods={};
 for(const method of aggregateMethods){
  const value=row.methods[method];if(!value||typeof value!=='object'||Object.keys(value).sort().join()!=='completed,failed,max_us,pending,pending_us,started,total_us')return null;
  for(const key of ['started','completed','failed','pending'])if(!Number.isInteger(value[key])||value[key]<0||value[key]>65535)return null;
  for(const key of ['total_us','max_us','pending_us'])if(!Number.isInteger(value[key])||value[key]<0||value[key]>86400000000)return null;
  if(value.started!==value.completed+value.failed+value.pending||value.max_us>value.total_us)return null;
  methods[method]={started:value.started,completed:value.completed,failed:value.failed,pending:value.pending,total_us:value.total_us,max_us:value.max_us,pending_us:value.pending_us};
 }
 return {document_index:row.document_index,at_ms:row.at_ms,limit_hit:row.limit_hit,methods};
}

export async function installArchiveObservationAggregateInPage({document_index=0},load=specifier=>import(specifier)){
 if(globalThis.__purityArchiveObservationAggregate)return globalThis.__purityArchiveObservationAggregate.document_index;
 const [{BrowserWalletRecoveryArchive:Archive},{BrowserSwapWatcher:Watcher},{BrowserSwapJournal:Journal},{BrowserChainBackend:Backend}]=await Promise.all(['/dist/local-wallet.js','/dist/watcher.js','/dist/journal.js','/dist/chain-backend.js'].map(load));
 const started=performance.now(),methods=Object.fromEntries(['observe','writer','watcher','snapshot','discovery','transaction','outpoint','database','storage','large_json_parse','readonly_get','readonly_after_get','readonly_result'].map(method=>[method,{started:0,completed:0,failed:0,pending:0,total_us:0,max_us:0}]));let active=0,limit_hit=false;
 const bound=(value,cap)=>{if(!Number.isFinite(value)||value<0){limit_hit=true;return 0;}if(value>cap){limit_hit=true;return cap;}return Math.floor(value);};
 const pendingStarts=Object.fromEntries(Object.keys(methods).map(method=>[method,0])),now=()=>bound((performance.now()-started)*1000,86400000000);
 const begin=(method,at=now())=>{const row=methods[method];if(row.started===65535){limit_hit=true;return null;}row.started++;row.pending++;pendingStarts[method]+=at;return {row,method,started:at};};
 const finish=(call,phase)=>{if(!call)return;const elapsed=bound(now()-call.started,86400000000),row=call.row;row.pending--;pendingStarts[call.method]-=call.started;row[phase]++;row.total_us=bound(row.total_us+elapsed,86400000000);row.max_us=Math.max(row.max_us,elapsed);};
 const snapshot=()=>{const at=now(),rows=Object.fromEntries(Object.entries(methods).map(([method,row])=>[method,{...row,pending_us:bound(at*row.pending-pendingStarts[method],86400000000)}]));return {document_index,at_ms:Math.floor(at/1000),limit_hit,methods:rows};};
 Object.defineProperty(globalThis,'__purityArchiveObservationAggregate',{value:{document_index,snapshot}});
 const wrap=(owner,name,method,root=false)=>{
  const original=owner.prototype[name];owner.prototype[name]=function(...args){
   if(!root&&active===0)return original.apply(this,args);if(root)active++;
   const call=begin(method),done=phase=>{finish(call,phase);if(root)active--;};let result;
   try{result=original.apply(this,args);}catch(error){done('failed');throw error;}
   void result.then(()=>done('completed'),()=>done('failed'));return result;
  };
 };
 wrap(Archive,'observeRecoveryFunding','observe',true);wrap(Journal,'withWriter','writer');wrap(Watcher,'run','watcher');wrap(Backend,'getVerifiedSnapshot','snapshot');wrap(Backend,'discoverConfirmedScript','discovery');wrap(Backend,'getConfirmedTransaction','transaction');wrap(Backend,'scanConfirmedOutpoint','outpoint');
 const readonlyTransactions=new WeakMap(),readonlyRequests=new WeakSet();
 const wrapEvents=(owner,name,method,success,failure)=>{
  const original=owner.prototype[name];owner.prototype[name]=function(...args){
   if(active===0)return original.apply(this,args);const call=begin(method);let result,finished=false;
   const done=phase=>{if(finished)return;finished=true;finish(call,phase);if(method==='storage'&&result){const state=readonlyTransactions.get(result);finish(state?.after,phase);readonlyTransactions.delete(result);}};
   try{result=original.apply(this,args);}catch(error){done('failed');throw error;}
   if(method==='storage'&&result.mode==='readonly')readonlyTransactions.set(result,{});
   result.addEventListener(success,()=>done('completed'),{once:true,passive:true});result.addEventListener(failure,()=>done('failed'),{once:true,passive:true});return result;
  };
 };
 wrapEvents(IDBFactory,'open','database','success','error');wrapEvents(IDBDatabase,'transaction','storage','complete','abort');
 const get=IDBObjectStore.prototype.get;IDBObjectStore.prototype.get=function(...args){
  if(active===0)return get.apply(this,args);const at=now(),request=get.apply(this,args),tx=this.transaction;if(tx.mode!=='readonly')return request;
  const call=begin('readonly_get',at),state=readonlyTransactions.get(tx);readonlyRequests.add(request);let finished=false;
  const done=phase=>{
   if(finished)return;finished=true;finish(call,phase);
   if(phase==='completed'&&state){
    if(!state.after)state.after=begin('readonly_after_get');
    else{pendingStarts[state.after.method]-=state.after.started;state.after.started=now();pendingStarts[state.after.method]+=state.after.started;}
   }
  };
  request.addEventListener('success',()=>done('completed'),{once:true,passive:true});request.addEventListener('error',()=>done('failed'),{once:true,passive:true});return request;
 };
 const resultDescriptor=Object.getOwnPropertyDescriptor(IDBRequest.prototype,'result');Object.defineProperty(IDBRequest.prototype,'result',{...resultDescriptor,get:function(){
  if(active===0||!readonlyRequests.has(this))return resultDescriptor.get.call(this);const call=begin('readonly_result');
  try{const value=resultDescriptor.get.call(this);finish(call,'completed');return value;}catch(error){finish(call,'failed');throw error;}
 }});
 const parse=JSON.parse;JSON.parse=function(...args){
  if(active===0||typeof args[0]!=='string'||args[0].length<65536)return parse.apply(this,args);
  const call=begin('large_json_parse');try{const result=parse.apply(this,args);finish(call,'completed');return result;}catch(error){finish(call,'failed');throw error;}
 };
 return document_index;
}

export async function installArchiveObservationAggregateTrace(page,info){
 let trace=aggregateTraces.get(info.testId);
 if(!trace){trace={format:'purity-test-archive-observation-aggregate-v2',clock:'per_document_install_relative',documents:[],next_document:0,dropped_documents:0,unavailable:0,rejected_snapshots:0};aggregateTraces.set(info.testId,trace);}
 if(trace.next_document===4){trace.dropped_documents++;return;}
 const index=await page.evaluate(installArchiveObservationAggregateInPage,{document_index:trace.next_document});
 if(index===trace.next_document)trace.next_document++;
}

export async function collectArchiveObservationAggregateTrace(page,info){
 const trace=aggregateTraces.get(info.testId);if(!trace)return;let timer;
 try{
  const row=await Promise.race([page.evaluate(()=>globalThis.__purityArchiveObservationAggregate?.snapshot()),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('aggregate capture deadline')),1000);})]);
  const safe=safeArchiveObservationAggregate(row);if(!safe||safe.document_index>=trace.next_document){trace.rejected_snapshots++;return;}
  const index=trace.documents.findIndex(value=>value.document_index===safe.document_index);if(index<0)trace.documents.push(safe);else trace.documents[index]=safe;
 }catch{trace.unavailable++;}finally{clearTimeout(timer);}
}

export function safeArchiveObservationEvent(row){
 if(!row||typeof row!=='object'||Object.keys(row).sort().join()!=='at_ms,kind,observe_disabled,recovery,redeem,target,trusted')return null;
 if(!kinds.has(row.kind)||!targets.has(row.target)||!recoveryStates.has(row.recovery)||!redeemStates.has(row.redeem)||!Number.isInteger(row.at_ms)||row.at_ms<0||row.at_ms>86400000||typeof row.trusted!=='boolean'||row.observe_disabled!==null&&typeof row.observe_disabled!=='boolean')return null;
 return {kind:row.kind,target:row.target,recovery:row.recovery,redeem:row.redeem,observe_disabled:row.observe_disabled,at_ms:row.at_ms,trusted:row.trusted};
}

export function installArchiveObservationTraceInPage({sink}){
 if(globalThis.__purityArchiveObservationTraceInstalled)return;
 Object.defineProperty(globalThis,'__purityArchiveObservationTraceInstalled',{value:true});
 const started=performance.now();let count=0,lastSnapshot,lastEvent,coalesced=false;
 const state=()=>{
  const status=document.getElementById('recovery-status'),redeem=document.getElementById('recovery-redeem-status'),observe=document.getElementById('recovery-redeem-observe');
  const recovery=!status?'missing':status.textContent.startsWith('Changed scope or chain')?'configuration_changed':status.textContent.startsWith('Authenticating and verifying this step')?'busy':status.textContent.startsWith('Step incomplete')?'failed':status.textContent.startsWith('Step complete')?'complete':'other';
  const redemption=!redeem?'missing':redeem.textContent.startsWith('Original public secret not observed')?'unobserved':redeem.textContent.startsWith('Verified public secret')?'verified':redeem.textContent.startsWith('No verified public secrets found')?'not_found':'other';
  return {recovery,redeem:redemption,observe_disabled:observe?Boolean(observe.disabled):null};
 };
 const send=(kind,target='none',trusted=false)=>{
  if(count>256)return;
  const current=state(),signature=JSON.stringify({kind,target,...current,trusted:trusted===true});
  if(kind==='input'&&signature===lastEvent){if(coalesced)return;coalesced=true;kind='coalesced';}
  else{lastEvent=signature;coalesced=false;}
  const elapsed=performance.now()-started,at_ms=Number.isFinite(elapsed)?Math.max(0,Math.min(86400000,Math.floor(elapsed))):0;
  const row={kind:count===256?'truncated':kind,target:count===256?'none':target,...current,at_ms,trusted:trusted===true};count++;
  try{globalThis[sink](row)?.catch(()=>{});}catch{}
 };
 const input=event=>{
  const id=event.target?.id;
  const target=id==='balance-bitcoin-profile'?'bitcoin_profile':id==='balance-purity-profile'?'purity_profile':id==='recovery-chain-scope'?'scope':id==='recovery-redeem-observe'?'observe':typeof id==='string'&&id.startsWith('recovery-redeem-')?'redeem_parameter':null;
  if(target)send(event.type,target,event.isTrusted);
 };
 for(const type of ['input','change','click'])document.addEventListener(type,input,{capture:true,passive:true});
 const ready=()=>{
  send('ready');lastSnapshot=JSON.stringify(state());
  new MutationObserver(()=>{const current=JSON.stringify(state());if(current!==lastSnapshot){lastSnapshot=current;send('state');}}).observe(document,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['disabled']});
 };
 if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ready,{once:true});else ready();
}

export async function installArchiveObservationTrace(page,info){
 if(installed.has(page))return;
 let trace=traces.get(info.testId);
 if(!trace){trace={format:'purity-test-archive-observation-trace-v1',events:[],truncated:false,rejected_events:0};traces.set(info.testId,trace);}
 await page.exposeFunction('__purityArchiveObservationTraceSink',row=>{
  const safe=safeArchiveObservationEvent(row);
  if(!safe){trace.rejected_events++;return;}
  if(safe.kind==='truncated'||trace.events.length===256){trace.truncated=true;return;}
  trace.events.push(safe);
 });
 await page.addInitScript(installArchiveObservationTraceInPage,{sink:'__purityArchiveObservationTraceSink'});
 installed.add(page);
}

export function registerArchiveObservationTrace(test){
 test.afterEach(async({},info)=>{
  const aggregate=aggregateTraces.get(info.testId);
  if(aggregate){aggregateTraces.delete(info.testId);const {next_document,...data}=aggregate;await info.attach('archive-observation-aggregate',{body:Buffer.from(JSON.stringify(data)),contentType:'application/json'});}
  const network=networkTraces.get(info.testId);
  if(network){networkTraces.delete(info.testId);for(const cleanup of network.cleanups)cleanup();}
  const trace=traces.get(info.testId);
  if(trace){traces.delete(info.testId);await info.attach('archive-observation-trace',{body:Buffer.from(JSON.stringify(trace)),contentType:'application/json'});}
  const reads=readTraces.get(info.testId);
  if(reads){readTraces.delete(info.testId);await info.attach('archive-observation-reads',{body:Buffer.from(JSON.stringify(reads)),contentType:'application/json'});}
  if(network)await info.attach('archive-observation-network',{body:Buffer.from(JSON.stringify(network.data)),contentType:'application/json'});
 });
}
