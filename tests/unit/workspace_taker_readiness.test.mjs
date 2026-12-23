import test from 'node:test';
import assert from 'node:assert/strict';
import {workspaceTakerSource} from '../helpers/workspace-taker.mjs';

const acceptId='expected-accept';
const empty=()=>({replies:[],conflicted:false,binding_decision:null,funds_authorized:false});
const ready=()=>({...empty(),replies:[{event_id:acceptId,message_type:'ACCEPT',inner_json:'private-sentinel'}]});

function probe({steps=[{history:ready()}],readError,abortOnRead=false,uncreated=false}={}){
 let now=0,attempt=0,reads=0,bindings=0,history=empty(),nextTimer=0;
 const calls=[],signals=[],timers=[],cleared=[],pauses=[],provisions=[],buffers=[];
 const settings={private:'private-sentinel'},verifier={},packet={encrypted:'private-sentinel'},archive={encrypted:'archive-sentinel'};
 const t={settings,w:verifier,context:{now_utc:'100'},child:{session_id:'maker-child'},taker_pub:{session_id:'taker-session',role:'Participant'},record:{accept_json:JSON.stringify({event_id:acceptId})}};
 const urls=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'];let actualUrls;
 t.maker={
  async publishAccept(id,relays,options){assert.equal(this,t.maker);assert.equal(id,t.child.session_id);assert.deepEqual(relays,urls);assert.equal(options.clock(),'100');assert.equal(options.approve(),true);actualUrls=relays;calls.push('publish');return {outcomes:[{status:'unknown',relay_url:'private-sentinel'}]};},
  close(){calls.push('maker-close');},
 };
 t.taker={
  async receiveTakeReplies(id,relays,options){assert.equal(this,t.taker);assert.equal(id,t.taker_pub.session_id);assert.equal(relays,actualUrls);assert.equal(options.clock(),'100');calls.push('receive');signals.push(options.signal);const step=steps[Math.min(attempt++,steps.length-1)];now+=step.advance??0;if(step.expire){timers[0]?.callback();if(options.signal?.aborted)throw step.error;}if(step.error)throw step.error;history=structuredClone(step.history??empty());return step.result??{received:history.replies.length,changed:history.replies.length,outcomes:[{status:'unknown',relay_url:'private-sentinel'}],funds_authorized:false};},
  async getTakeReplies(id){assert.equal(this,t.taker);assert.equal(id,t.taker_pub.session_id);calls.push('read');reads++;if(readError)throw readError;if(abortOnRead)timers[0]?.callback();return history;},
  async bindTakeReply(id,event,options){assert.equal(this,t.taker);calls.push('bind');bindings++;assert.equal(id,t.taker_pub.session_id);assert.equal(event,acceptId);assert.deepEqual(Object.keys(options).sort(),['approve','clock']);assert.equal(options.clock(),'100');assert.equal(options.approve(),true);if(history.conflicted||history.binding_decision!==null||history.replies.length!==1||history.replies[0].event_id!==acceptId||history.replies[0].message_type!=='ACCEPT')throw Error('model binding without expected passive ACCEPT');return {funds_authorized:false};},
  async createSwapJournal(id,options){calls.push('journal');assert.equal(id,t.taker_pub.session_id);assert.equal(options.approve(),true);assert.equal(options.clock(),'100');return {close(){calls.push('journal-close');}};},
  async createSession(role){calls.push('session-'+role);return {};},
  async exportRecoveryArchive(backup){calls.push('archive');buffers.push(backup);return archive;},
  close(){calls.push('taker-close');},
 };
 const handle={async exportWorkspace(){calls.push('workspace');return packet;},close(){calls.push('handle-close');}};
 const importModule=async path=>{assert.equal(path,'/dist/local-wallet.js');return {BrowserWalletRecoveryArchive:{async import(actualSettings,backup,unlock,actualArchive,w){calls.push('import');assert.equal(actualSettings,settings);assert.equal(actualArchive,archive);assert.equal(w,verifier);assert.equal(backup,buffers[0]);buffers.push(unlock);return handle;}}};};
 const setTimer=(callback,ms)=>{const id=++nextTimer;if(ms===30000){timers.push({id,callback,ms});return id;}assert.equal(ms,100);pauses.push(ms);now+=ms;queueMicrotask(callback);return id;};
 const page={async evaluate(fn,arg){assert.deepEqual(Object.keys(arg).sort(),['registered','uncreated']);const source=fn.toString().replaceAll('await import(','await importModule(');return new Function('makerAccept','importModule','performance','AbortController','setTimeout','clearTimeout','arg',`return (${source})(arg);`)(t,importModule,{now:()=>now},AbortController,setTimer,id=>cleared.push(id),arg);}};
 const source=new Function('provisionMakerAccept',`return (${workspaceTakerSource.toString()});`)(async(...args)=>provisions.push(args));
 return {run:()=>source(page,'taker',{side:'BUY',uncreated}),calls,signals,timers,cleared,pauses,provisions,buffers,packet,archive,settings,get attempts(){return attempt;},get reads(){return reads;},get bindings(){return bindings;}};
}

test('workspace taker binds the verified local ACCEPT once and keeps the original source result',async()=>{
 const p=probe(),result=await p.run();assert.equal(p.attempts,1);assert.equal(p.reads,1);assert.equal(p.bindings,1);assert.equal(result.packet,p.packet);assert.equal(result.archive,p.archive);assert.equal(result.settings,p.settings);assert.equal(result.id,'taker-session');assert.equal(result.now,'100');assert.equal(result.role,'Participant');assert.deepEqual(p.calls.slice(0,5),['publish','receive','read','bind','journal']);
});

test('workspace taker retries a normal unknown result before binding a later verified ACCEPT',async()=>{
 const p=probe({steps:[{}, {history:ready()}]});await p.run();assert.equal(p.attempts,2);assert.equal(p.reads,2);assert.equal(p.bindings,1);assert.deepEqual(p.calls.slice(0,7),['publish','receive','read','receive','read','bind','journal']);assert.deepEqual(p.pauses,[100]);
});

test('workspace taker retries a completed empty snapshot rather than treating transport completion as readiness',async()=>{
 const p=probe({steps:[{result:{received:0,changed:0,outcomes:[{status:'snapshot'}],funds_authorized:false}}, {history:ready()}]});await p.run();assert.equal(p.attempts,2);assert.equal(p.bindings,1);
});

test('workspace taker accepts an already persisted candidate even when delivery counters remain unknown',async()=>{
 const p=probe({steps:[{history:ready(),result:{received:0,changed:0,outcomes:[{status:'unknown'}],funds_authorized:false}}]});await p.run();assert.equal(p.attempts,1);assert.equal(p.reads,1);assert.equal(p.bindings,1);
});

test('workspace taker does not require a changed counter for an authenticated duplicate candidate',async()=>{
 const p=probe({steps:[{history:ready(),result:{received:1,changed:0,outcomes:[{status:'snapshot'}],funds_authorized:false}}]});await p.run();assert.equal(p.attempts,1);assert.equal(p.reads,1);assert.equal(p.bindings,1);
});

test('workspace taker rejects conflicting verified history before binding or journal creation',async()=>{
 const p=probe({steps:[{history:{...ready(),conflicted:true}}]});await assert.rejects(p.run());assert.equal(p.bindings,0);assert.equal(p.attempts,1);assert.ok(!p.calls.includes('journal'));
});

test('workspace taker rejects a REJECT or another ACCEPT identity without retrying or approving',async()=>{
 for(const reply of [{event_id:acceptId,message_type:'REJECT'},{event_id:'other-accept',message_type:'ACCEPT'}]){const p=probe({steps:[{history:{...empty(),replies:[reply]}}]});await assert.rejects(p.run());assert.equal(p.bindings,0);assert.equal(p.attempts,1);assert.deepEqual(p.pauses,[]);}
});

test('workspace taker refuses an already recorded binding decision before calling bind again',async()=>{
 const p=probe({steps:[{history:{...ready(),binding_decision:{binding_id:'private-sentinel'}}}]});await assert.rejects(p.run());assert.equal(p.bindings,0);assert.equal(p.attempts,1);
});

test('workspace taker empty-history retries share one original thirty-second scope and signal',async()=>{
 const p=probe({steps:[{advance:6000}]});await assert.rejects(p.run(),e=>{assert.match(e.message,/workspace taker source/);assert.ok(!e.message.includes('private-sentinel'));return true;});assert.equal(p.attempts,5);assert.equal(p.bindings,0);assert.deepEqual(p.timers.map(t=>t.ms),[30000]);assert.equal(p.cleared[0],p.timers[0].id);assert.ok(p.signals[0] instanceof AbortSignal);assert.ok(p.signals.every(s=>s===p.signals[0]));
});

test('workspace taker cannot bind a candidate first observed after the readiness deadline',async()=>{
 const p=probe({steps:[{advance:30000,history:ready()}]});await assert.rejects(p.run());assert.equal(p.bindings,0);assert.equal(p.attempts,1);
});

test('workspace taker retains a real receive error identity without retry or replacement',async()=>{
 const error=Error('private-sentinel'),p=probe({steps:[{error}]});await assert.rejects(p.run(),e=>e===error);assert.equal(p.attempts,1);assert.equal(p.bindings,0);assert.equal(p.timers.length,1);assert.deepEqual(p.cleared,[p.timers[0].id]);
});

test('workspace taker retains a journal-read error instead of swallowing it as a transport retry',async()=>{
 const error=Error('private-sentinel'),p=probe({readError:error});await assert.rejects(p.run(),e=>e===error);assert.equal(p.attempts,1);assert.equal(p.bindings,0);assert.deepEqual(p.pauses,[]);
});

test('workspace taker does not bind after its shared scope is aborted during the local read',async()=>{
 const p=probe({steps:[{history:ready()}],abortOnRead:true});await assert.rejects(p.run());assert.equal(p.bindings,0);assert.equal(p.attempts,1);assert.deepEqual(p.cleared,[p.timers[0].id]);
});

test('workspace taker preserves the original post-binding sessions, archive cleanup and byte clearing',async()=>{
 const p=probe({uncreated:true});await p.run();assert.deepEqual(p.calls.slice(-10),['journal','journal-close','session-Initiator','session-Participant','archive','import','workspace','handle-close','maker-close','taker-close']);assert.equal(p.provisions.length,1);assert.deepEqual(p.provisions[0].slice(1),['BUY','taker']);assert.equal(p.buffers.length,2);assert.ok(p.buffers.every(b=>b.length===32&&b.every(x=>x===0)));assert.equal(p.timers.length,1);assert.deepEqual(p.cleared,[p.timers[0].id]);
});
