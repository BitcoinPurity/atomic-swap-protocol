import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

const implementation=()=>import('../helpers/private-relay-protocol-trace.mjs');
function model(install){
 const calls=[],brand=new WeakSet(),constructorError=Error('constructor sentinel'),sendError=Error('send sentinel');let tick=500,result;
 class NativeSocket{
  static OPEN=1;
  constructor(...args){if(args[0]==='reject-constructor')throw constructorError;brand.add(this);this.listeners=new Map();calls.push({kind:'construct',args,newTarget:new.target,owner:this});}
  addEventListener(type,callback){const list=this.listeners.get(type)??[];list.push(callback);this.listeners.set(type,list);}
  send(data){if(!brand.has(this))throw sendError;calls.push({kind:'send',owner:this,args:[...arguments]});if(data==='reject-send')throw sendError;return result;}
  emit(type,event={}){for(const fn of this.listeners.get(type)??[])fn.call(this,event);this['on'+type]?.call(this,event);}
 }
 const sandbox={WebSocket:NativeSocket,performance:{now:()=>tick}},context=vm.createContext(sandbox);
 const invoke=()=>vm.runInContext('('+install.toString()+')()',context);invoke();
 const snapshot=()=>JSON.parse(JSON.stringify(sandbox.__purityPrivateRelayTraceSnapshot()));
 return {calls,NativeSocket,sandbox,context,invoke,snapshot,constructorError,sendError,setTick:value=>{tick=value;},setResult:value=>{result=value;}};
}

test('private relay trace retains typed protocol fields without endpoint or envelope material',async()=>{
 const {installPrivateRelayTrace}=await implementation(),m=model(installPrivateRelayTrace),socket=new m.sandbox.WebSocket('ws://private-endpoint.invalid/mailbox');
 socket.send(JSON.stringify(['EVENT',{id:'private-request-marker',content:JSON.stringify({secret_hex:'private-secret-marker',maker_pubkey:'private-identity-marker'})}]));
 socket.emit('message',{data:JSON.stringify(['OK','private-event-marker',false,'rate-limited: private-reason-marker'])});
 const trace=m.snapshot(),encoded=JSON.stringify(trace);assert.equal(trace.available,true);assert.equal(trace.format,'purity-test-private-relay-trace-v1');assert.equal(trace.sockets,1);assert.equal(trace.dropped,0);assert(trace.events.some(r=>r.direction==='sent'&&r.type==='EVENT'));assert(trace.events.some(r=>r.direction==='received'&&r.type==='OK'&&r.code==='rate-limited'&&r.accepted===false));
 for(const value of ['private-endpoint','private-request-marker','private-secret-marker','private-identity-marker','private-event-marker','private-reason-marker','secret_hex','maker_pubkey'])assert(!encoded.includes(value));
});

test('private relay trace forwards the original send receiver and all arguments and returns the same value',async()=>{
 const {installPrivateRelayTrace}=await implementation(),m=model(installPrivateRelayTrace),socket=new m.sandbox.WebSocket('ws://example.invalid'),value=Promise.resolve('original'),payload={opaque:'original'};m.setResult(value);
 assert.equal(socket.send(payload,'extra-original-argument'),value);const call=m.calls.find(r=>r.kind==='send');assert.equal(call.owner,socket);assert.equal(call.args[0],payload);assert.deepEqual(call.args,[payload,'extra-original-argument']);assert.equal(socket.send.length,1);
});

test('private relay trace preserves constructor and send exceptions and borrowed method rejection',async()=>{
 const {installPrivateRelayTrace}=await implementation(),m=model(installPrivateRelayTrace);assert.throws(()=>new m.sandbox.WebSocket('reject-constructor'),e=>e===m.constructorError);const socket=new m.sandbox.WebSocket('ws://example.invalid');assert.throws(()=>socket.send('reject-send'),e=>e===m.sendError);assert.throws(()=>socket.send.call({},'original'),e=>e===m.sendError);assert.equal(m.snapshot().sockets,1);
});

test('private relay trace preserves original direct new-target, subclass prototype and static values',async()=>{
 const {installPrivateRelayTrace}=await implementation(),m=model(installPrivateRelayTrace),socket=new m.sandbox.WebSocket('ws://example.invalid',['original-protocol']);assert.equal(Object.getPrototypeOf(socket),m.NativeSocket.prototype);assert(socket instanceof m.NativeSocket);assert(socket instanceof m.sandbox.WebSocket);assert.equal(m.calls[0].newTarget,m.NativeSocket);assert.deepEqual(m.calls[0].args,['ws://example.invalid',['original-protocol']]);assert.equal(m.sandbox.WebSocket.OPEN,1);
 class Child extends m.sandbox.WebSocket{}const child=new Child('ws://example.invalid');assert(child instanceof Child);assert(child instanceof m.NativeSocket);assert.equal(m.calls.at(-1).newTarget,Child);
});

test('private relay trace leaves the original application message event and callback receiver intact',async()=>{
 const {installPrivateRelayTrace}=await implementation(),m=model(installPrivateRelayTrace),socket=new m.sandbox.WebSocket('ws://example.invalid'),event={data:'{"type":"WELCOME"}'},seen=[];socket.onmessage=function(...args){seen.push({owner:this,args,observed:m.snapshot().events.length});};socket.emit('message',event);assert.equal(seen.length,1);assert.equal(seen[0].owner,socket);assert.equal(seen[0].args[0],event);assert.equal(seen[0].observed,2);assert.equal(event.data,'{"type":"WELCOME"}');
});

test('private relay trace bounds its storage and exposes truncation while snapshots cannot mutate retained events',async()=>{
 const {installPrivateRelayTrace}=await implementation(),m=model(installPrivateRelayTrace),socket=new m.sandbox.WebSocket('ws://example.invalid');for(let i=0;i<150;i++)socket.emit('message',{data:'["EVENT","s",{}]'});const trace=m.snapshot();assert.equal(trace.events.length,128);assert.equal(trace.dropped,23);trace.events[0].type='mutated';trace.events.length=0;assert.equal(m.snapshot().events.length,128);assert.equal(m.snapshot().events[0].type,'construct');
});

test('private relay trace classifies unknown, non-text and oversized frames without retaining arbitrary code fields',async()=>{
 const {installPrivateRelayTrace}=await implementation(),m=model(installPrivateRelayTrace),socket=new m.sandbox.WebSocket('ws://example.invalid');for(const data of ['not-json-private-marker','null','["private-marker"]',JSON.stringify(['private-type-marker','private-code-marker']),JSON.stringify(['CLOSED','s','private-code-marker: private-value-marker']),new Uint8Array([1]),'p'.repeat(65537)])socket.emit('message',{data});const trace=m.snapshot(),text=JSON.stringify(trace);for(const marker of ['private-marker','private-type-marker','private-code-marker','private-value-marker'])assert(!text.includes(marker));assert(trace.events.some(r=>r.type==='other'));assert(trace.events.some(r=>r.type==='non-text'));assert(trace.events.some(r=>r.type==='over-limit'));assert(trace.events.some(r=>r.type==='CLOSED'&&r.code==='other'));
});

test('private relay trace records bounded open and close metadata on the relative clock and omits close reason',async()=>{
 const {installPrivateRelayTrace}=await implementation(),m=model(installPrivateRelayTrace),socket=new m.sandbox.WebSocket('ws://example.invalid');m.setTick(525.4);socket.emit('open');m.setTick(530);socket.emit('error',{message:'private-error-marker'});socket.emit('close',{code:1006,reason:'private-close-marker',wasClean:false});const trace=m.snapshot();assert.deepEqual(trace.events.map(r=>r.at_ms),[0,25,30,30]);assert.equal(trace.events.at(-1).close_code,1006);for(const marker of ['private-error-marker','private-close-marker'])assert(!JSON.stringify(trace).includes(marker));
});

test('private relay trace installation is idempotent and its snapshot accessor cannot be replaced',async()=>{
 const {installPrivateRelayTrace}=await implementation(),m=model(installPrivateRelayTrace),constructor=m.sandbox.WebSocket,send=m.NativeSocket.prototype.send;m.invoke();assert.equal(m.sandbox.WebSocket,constructor);assert.equal(m.NativeSocket.prototype.send,send);new m.sandbox.WebSocket('ws://example.invalid');assert.equal(m.snapshot().sockets,1);assert.throws(()=>Object.defineProperty(m.sandbox,'__purityPrivateRelayTraceSnapshot',{value:()=>({secret:'private-marker'})}));
});

test('private relay trace collection returns only a read-failure classification when the page rejects',async()=>{
 const {collectPrivateRelayTrace}=await implementation(),error=Error('private-error-marker'),calls=[];const trace=await collectPrivateRelayTrace({evaluate(fn){calls.push(fn);return Promise.reject(error);}});assert.deepEqual(trace,{available:false,reason:'read-failed'});assert.equal(calls.length,1);assert(!JSON.stringify(trace).includes('private-'));
});

test('private relay trace collection is bounded even when page evaluation never completes',{timeout:5000},async()=>{
 const {collectPrivateRelayTrace}=await implementation();assert.deepEqual(await collectPrivateRelayTrace({evaluate:()=>new Promise(()=>{})}),{available:false,reason:'read-timeout'});
});

test('private relay trace hooks install the actual serialized function and attach only its safe snapshot',async()=>{
 const {registerPrivateRelayTrace,installPrivateRelayTrace}=await implementation(),m=model(installPrivateRelayTrace),hooks={},attachments=[];registerPrivateRelayTrace({beforeEach(fn){hooks.before=fn;},afterEach(fn){hooks.after=fn;}});let installed;await hooks.before({context:{async addInitScript(fn){installed=fn;}}});assert.equal(installed,installPrivateRelayTrace);await hooks.after({page:{evaluate:async fn=>vm.runInContext('('+fn.toString()+')()',m.context)}},{attach:async(name,data)=>{attachments.push({name,...data});}});assert.equal(attachments.length,1);assert.equal(attachments[0].name,'private-relay-protocol-trace');assert.equal(attachments[0].contentType,'application/json');assert.equal(JSON.parse(attachments[0].body).available,true);
});
