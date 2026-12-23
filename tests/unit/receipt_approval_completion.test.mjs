import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {receiptReviewSource} from '../helpers/wallet-receipt-review-source.mjs';

function approvalProbe(operation,{waitError}={}){
 let release,observed;const barrier=new Promise(resolve=>release=resolve),waiting=new Promise(resolve=>observed=resolve),state={ready:false,checks:0,clicked:0,escaped:0,revoked:false,value:'300',status:''};
 const input={get value(){return state.value;},set value(value){state.value=value;},dispatchEvent(event){assert.equal(event.type,'input');assert.equal(event.bubbles,true);assert.equal(state.value,'301');state.revoked=true;state.ready=false;state.status='were revoked';}};
 const maker={locator:id=>({id,click:async()=>{assert.equal(id,'#receipt-sign-'+operation);state.clicked++;state.status='queued';},fill:async value=>{assert.equal(id,'#receipt-lifetime_seconds');assert.equal(value,'300');assert.equal(state.revoked,true);state.value=value;}}),getByRole:(role,options)=>{
  if(role==='dialog'){assert.equal(options,undefined);return {dialog:true};}
  assert.equal(role,'button');assert.deepEqual(options,{name:operation==='private'?'Approve Sign private receipt proposal':'Approve Sign public receipt',exact:true});
  return {waitFor:async options=>{assert.deepEqual(options,{state:'visible',timeout:30000});observed();await barrier;if(waitError)throw waitError;state.ready=true;}};
 },keyboard:{press:async key=>{assert.equal(key,'Escape');assert.equal(state.ready,true);state.escaped++;state.ready=false;state.status='Declined this receipt approval';}},evaluate:async fn=>new Function('document','Event',`return (${fn.toString()})();`)({getElementById:id=>{assert.equal(id,'receipt-lifetime_seconds');return input;}},Event)};
 const expect=locator=>({toContainText:async(value,options)=>{assert.equal(options,undefined,'keep the original default assertion timeout');state.checks++;if(locator.dialog){assert.equal(state.ready,true,'the original dialog assertion ran before actual approval readiness');assert.equal(value,operation==='private'?'will not be delivered':'link the identity of the parties');}else{assert.equal(locator.id,'#receipt-status');assert.equal(value,operation==='private'?'Declined this receipt approval':'were revoked');assert.equal(state.status,value);}},toHaveCount:async(count,options)=>{assert.equal(options,undefined);assert.equal(locator.dialog,true);assert.equal(count,0);assert.equal(state.ready,false);assert.equal(state.revoked,true);}});
 const functions=receiptReviewSource(expect);
 return {maker,state,release,waiting,run:()=>functions[operation==='private'?'rejectPrivate':'revokePublic'](maker)};
}

for(const operation of ['private','public'])test(`receipt ${operation} review waits for the actual delayed approval before original assertions`,async()=>{
 const probe=approvalProbe(operation),outcome=probe.run().then(()=>({ok:true}),error=>({error}));
 try{
  assert.deepEqual(await Promise.race([probe.waiting.then(()=>({waiting:true})),outcome]),{waiting:true});
  assert.equal(probe.state.ready,false);assert.equal(probe.state.checks,0);probe.release();assert.deepEqual(await outcome,{ok:true});
  assert.equal(probe.state.clicked,1);assert.equal(probe.state.checks,2);
  if(operation==='private')assert.equal(probe.state.escaped,1);else{assert.equal(probe.state.revoked,true);assert.equal(probe.state.value,'300');}
 }finally{probe.release();await outcome;}
});

test('receipt review propagates actual approval acquisition failure without asserting a stale dialog',async()=>{
 for(const operation of ['private','public']){
  const error=Error('controlled approval acquisition failure'),probe=approvalProbe(operation,{waitError:error}),outcome=probe.run().then(()=>({ok:true}),error=>({error}));
  try{
   assert.deepEqual(await Promise.race([probe.waiting.then(()=>({waiting:true})),outcome]),{waiting:true});probe.release();assert.equal((await outcome).error,error);assert.equal(probe.state.checks,0);assert.equal(probe.state.escaped,0);assert.equal(probe.state.revoked,false);
  }finally{probe.release();await outcome;}
 }
});

function receiptKeyboardProbe({foregroundError,holdForeground=false}={}){
 let releaseForeground,startedForeground;
 const foregroundGate=new Promise(resolve=>releaseForeground=resolve);
 const foregroundStarted=new Promise(resolve=>startedForeground=resolve);
 const calls=[],state={foreground:false,dialog:false,status:'',focused:false};
 const window={};
 const trigger={
  async press(key){
   assert.equal(key,'Enter');
   assert.equal(state.foreground,true,'receipt keyboard request must target the foreground page');
   calls.push('keyboard');state.dialog=true;
  },
  async click(){calls.push('request');state.dialog=true;},
 };
 const reject={
  async press(key){
   assert.equal(key,'Enter');assert.equal(state.dialog,true);
   calls.push('reject');state.dialog=false;state.status='Declined this receipt approval';state.focused=true;
  },
 };
 const dialog={
  getByRole(role,options){
   assert.equal(role,'button');assert.deepEqual(options,{name:'Decline',exact:true});return reject;
  },
 };
 const page={
  async bringToFront(){
   calls.push('foreground');startedForeground();
   if(holdForeground)await foregroundGate;
   if(foregroundError)throw foregroundError;
   state.foreground=true;
  },
  locator(id){return id==='#receipt-sign-private'?trigger:{id};},
  getByRole(role,options){
   if(role==='dialog'){
    assert.deepEqual(options,{name:'Sign private receipt proposal',exact:true});return dialog;
   }
   assert.equal(role,'button');assert.deepEqual(options,{name:'Approve Sign private receipt proposal',exact:true});
   return {async click(){assert.equal(state.dialog,true);calls.push('approve');state.dialog=false;state.status='Signed and saved';window.receiptAwait.resolve();}};
  },
  async evaluate(fn,arg){return runInNewContext('('+fn.toString()+')(__argument)',{window,__argument:arg});},
 };
 const expect=target=>({
  async toBeEnabled(){assert.equal(target,trigger);},
  async toBeVisible(options){assert.equal(target,dialog);assert.deepEqual(options,{timeout:30000});assert.equal(state.dialog,true);calls.push('ready');},
  async toContainText(text){assert.equal(target.id,'#receipt-status');assert.equal(state.status,text);},
  async toBeFocused(){assert.equal(target,trigger);assert.equal(state.focused,true);assert.equal(state.foreground,true);},
 });
 const step=receiptReviewSource(expect).receiptStep;
 return {calls,state,foregroundStarted,releaseForeground,
  run:()=>step(page,'sign-private','Sign private receipt proposal','Signed and saved')};
}

test('receipt keyboard refusal switches to the actual foreground page before input',async()=>{
 const probe=receiptKeyboardProbe();
 await probe.run();
 assert.deepEqual(probe.calls,['foreground','keyboard','ready','reject','request','approve']);
});

test('receipt keyboard input waits for foreground activation to complete',async()=>{
 const probe=receiptKeyboardProbe({holdForeground:true});
 const outcome=probe.run().then(()=>({ok:true}),error=>({error}));
 try{
  assert.deepEqual(await Promise.race([probe.foregroundStarted.then(()=>({waiting:true})),outcome]),{waiting:true});
  assert.deepEqual(probe.calls,['foreground']);
  assert.equal(probe.state.dialog,false);
  probe.releaseForeground();
  assert.deepEqual(await outcome,{ok:true});
 }finally{probe.releaseForeground();await outcome;}
});

test('receipt foreground failure preserves the failure and sends no keyboard or approval input',async()=>{
 const error=Error('receipt foreground failure');
 const probe=receiptKeyboardProbe({foregroundError:error});
 await assert.rejects(probe.run(),actual=>actual===error);
 assert.deepEqual(probe.calls,['foreground']);
 assert.equal(probe.state.dialog,false);
});
