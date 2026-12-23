import {createRequire} from 'node:module';
import {dirname,isAbsolute,join} from 'node:path';
import {closeSync,lstatSync,openSync,writeSync} from 'node:fs';

const installed=new WeakSet();

export function installFirefoxBidiCaptureBoundaries({Session,currentTestId,observe=()=>{}}){
 const prototype=Session.prototype,original=prototype.send;
 if(installed.has(prototype))throw Error('Firefox capture adapter already installed');
 const states=new WeakMap(),counts={sessions:0,resets:0,contexts_created:0,contexts_removed:0};
 const snapshot=()=>Object.freeze({...counts}),emit=stage=>observe(Object.freeze({stage,...counts}));
 const queue=(state,run)=>{const pending=state.pending.then(run);state.pending=pending.then(()=>{},()=>{});return pending;};
 async function send(method,params){
  if(method==='network.addDataCollector'){
   if(!params||Object.keys(params).sort().join(',')!=='dataTypes,maxEncodedDataSize'||!Array.isArray(params.dataTypes)||params.dataTypes.length!==1||params.dataTypes[0]!=='response'||params.maxEncodedDataSize!==20000000||states.has(this.connection))throw Error('Unsupported Firefox capture configuration');
   const state={params:structuredClone(params),collector:undefined,contexts:new Set(),testId:undefined,pending:Promise.resolve(),failed:false};states.set(this.connection,state);
   try{const result=await original.call(this,method,params);if(typeof result.collector!=='string'||!result.collector)throw Error('Unsupported Firefox collector response');state.collector=result.collector;counts.sessions++;emit('collector_registered');return result;}catch(error){state.failed=true;throw error;}
  }
  if(method!=='browser.createUserContext'&&method!=='browser.removeUserContext')return original.call(this,method,params);
  const state=states.get(this.connection);
  if(!state?.collector)throw Error('Firefox capture boundary unavailable');
  const id=method==='browser.createUserContext'?currentTestId():undefined;
  if(method==='browser.createUserContext'&&(typeof id!=='string'||!id))throw Error('Active test identity required for Firefox capture boundary');
  return queue(state,async()=>{
   if(method==='browser.removeUserContext'){
    const result=await original.call(this,method,params);state.contexts.delete(params.userContext);counts.contexts_removed++;return result;
   }
   if(state.failed)throw Error('Firefox capture boundary unavailable');
   // A cold reopen in the same test may still read an earlier context's response.
   if(state.testId!==undefined&&state.testId!==id&&state.contexts.size===0){
    try{
     await original.call(this,'network.removeDataCollector',{collector:state.collector});
     const next=await original.call(this,'network.addDataCollector',structuredClone(state.params));
     if(typeof next.collector!=='string'||!next.collector)throw Error('Unsupported Firefox collector response');
     state.collector=next.collector;counts.resets++;emit('test_boundary_reset');
    }catch(error){state.failed=true;throw error;}
   }
   state.testId=id;
   const result=await original.call(this,method,params);
   if(typeof result.userContext!=='string'||!result.userContext||state.contexts.has(result.userContext)){state.failed=true;throw Error('Unsupported Firefox user context response');}
   state.contexts.add(result.userContext);counts.contexts_created++;return result;
  });
 }
 prototype.send=send;installed.add(prototype);
 return {snapshot,dispose(){if(prototype.send!==send)throw Error('Firefox capture adapter ownership changed');prototype.send=original;installed.delete(prototype);}};
}

export function configureFirefoxBidiCapture({mode,firefoxExecutable,currentTestId,metadataDirectory}){
 if(mode===undefined)return;
 if(mode!=='per-test')throw Error('Unsupported Firefox capture mode');
 if(typeof firefoxExecutable!=='string'||!isAbsolute(firefoxExecutable))throw Error('Firefox capture mode requires an explicit Firefox executable');
 if(metadataDirectory!==undefined){
  if(!isAbsolute(metadataDirectory))throw Error('Expected absolute Firefox capture metadata directory');
  const stat=lstatSync(metadataDirectory);
  if(!stat.isDirectory()||stat.isSymbolicLink()||(stat.mode&0o777)!==0o700||(typeof process.getuid==='function'&&stat.uid!==process.getuid()))throw Error('Expected private Firefox capture metadata directory');
 }
 const require=createRequire(import.meta.url),packagePath=require.resolve('playwright-core/package.json');
 if(require(packagePath).version!=='1.58.2')throw Error('Firefox capture mode requires Playwright 1.58.2');
 const {BidiSession}=require(join(dirname(packagePath),'lib/server/bidi/bidiConnection.js'));
 let descriptor;
 const observe=metadataDirectory===undefined?undefined:event=>{
  descriptor??=openSync(join(metadataDirectory,'bidi-capture-'+process.pid+'.jsonl'),'wx',0o600);
  writeSync(descriptor,JSON.stringify(event)+'\n');
 };
 const control=installFirefoxBidiCaptureBoundaries({Session:BidiSession,currentTestId,observe});
 return {snapshot:control.snapshot,dispose(){control.dispose();if(descriptor!==undefined)closeSync(descriptor);}};
}
