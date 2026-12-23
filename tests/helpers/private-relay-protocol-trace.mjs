export function installPrivateRelayTrace(){
 if(Object.hasOwn(globalThis,'__purityPrivateRelayTraceSnapshot'))return;
 const NativeSocket=globalThis.WebSocket,sendDescriptor=Object.getOwnPropertyDescriptor(NativeSocket.prototype,'send'),nativeSend=sendDescriptor.value,listen=NativeSocket.prototype.addEventListener;
 const started=performance.now(),events=[],ids=new WeakMap();let sockets=0,dropped=0,WrappedSocket;
 const types=['EVENT','OK','REQ','EOSE','CLOSE','CLOSED','NOTICE'];
 const prefixes=['duplicate','pow','blocked','rate-limited','invalid','restricted','mute','error','auth-required'];
 const record=(socket,direction,details)=>{
  if(events.length===128){dropped++;return;}
  events.push({at_ms:Math.round(performance.now()-started),socket,direction,...details});
 };
 const frame=(socket,direction,data)=>{
  if(typeof data!=='string'){record(socket,direction,{type:'non-text'});return;}
  if(data.length>65536){record(socket,direction,{type:'over-limit',chars:data.length});return;}
  let parsed;try{parsed=JSON.parse(data);}catch{}
  const type=Array.isArray(parsed)&&types.includes(parsed[0])?parsed[0]:'other',details={type,chars:data.length};
  const reason=type==='OK'?parsed[3]:type==='CLOSED'?parsed[2]:undefined;
  // Keep only the machine-readable prefix of a relay reason.
  if(typeof reason==='string'&&reason)details.code=prefixes.includes(reason.split(':')[0])?reason.split(':')[0]:'other';
  if(type==='OK'&&typeof parsed[2]==='boolean')details.accepted=parsed[2];
  record(socket,direction,details);
 };
 Object.defineProperty(NativeSocket.prototype,'send',{...sendDescriptor,value:function send(data){
  const result=Reflect.apply(nativeSend,this,arguments),id=ids.get(this);
  if(id!==undefined)frame(id,'sent',data);
  return result;
 }});
 WrappedSocket=new Proxy(NativeSocket,{construct(target,args,newTarget){
  const socket=Reflect.construct(target,args,newTarget===WrappedSocket?target:newTarget),id=++sockets;ids.set(socket,id);record(id,'lifecycle',{type:'construct'});
  listen.call(socket,'open',()=>record(id,'lifecycle',{type:'open'}));
  listen.call(socket,'message',event=>frame(id,'received',event.data));
  listen.call(socket,'error',()=>record(id,'lifecycle',{type:'error'}));
  listen.call(socket,'close',event=>{
   const details={type:'close'};
   if(Number.isInteger(event.code)&&event.code>=1000&&event.code<=4999)details.close_code=event.code;
   record(id,'lifecycle',details);
  });
  return socket;
 }});
 globalThis.WebSocket=WrappedSocket;
 Object.defineProperty(globalThis,'__purityPrivateRelayTraceSnapshot',{value:()=>({available:true,format:'purity-test-private-relay-trace-v1',sockets,dropped,events:events.map(row=>({...row}))})});
}

export async function collectPrivateRelayTrace(page){
 let timer;
 try{
  return await Promise.race([
   page.evaluate(()=>typeof globalThis.__purityPrivateRelayTraceSnapshot==='function'?globalThis.__purityPrivateRelayTraceSnapshot():{available:false,reason:'not-installed'}),
   new Promise(resolve=>{timer=setTimeout(()=>resolve({available:false,reason:'read-timeout'}),1000);}),
  ]);
 }catch{return {available:false,reason:'read-failed'};}
 finally{clearTimeout(timer);}
}

export function registerPrivateRelayTrace(test){
 test.beforeEach(async({context})=>{await context.addInitScript(installPrivateRelayTrace);});
 test.afterEach(async({page},info)=>{
  const trace=await collectPrivateRelayTrace(page);
  await info.attach('private-relay-protocol-trace',{body:JSON.stringify(trace),contentType:'application/json'});
 });
}
