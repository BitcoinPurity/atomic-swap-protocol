import {checkedPrivateRelayEndpoint} from './private-relay.js';
import {NostrRelaySocket,type NostrVerifier} from './nostr-relay.js';
import type {BrowserWriter} from './journal.js';
import type {PublicReceiptDispatchOptions,PublicReceiptRelayResult} from './public-receipt-transport.js';
type Obj=Record<string,unknown>;
type Verifier=NostrVerifier&{validate_event(raw:string,now:string):string;validate_relay_control(raw:string):string};
const fail=()=>Error('browser public receipt relay dispatch rejected');
const object=(v:unknown):Obj=>{if(!v||typeof v!=='object'||Array.isArray(v))throw fail();return v as Obj;};
const utc=(v:unknown):bigint=>{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw fail();return BigInt(v);};
const random=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
const encoder=new TextEncoder();
export class BrowserPublicReceiptPublisher{
 #writer:BrowserWriter;#wasm:Verifier;#options:Omit<PublicReceiptDispatchOptions,'action_id'>;#clock:()=>string;#budget:number;#busy=false;#last?:bigint;
 constructor(writer:BrowserWriter,wasm:Verifier,options:Omit<PublicReceiptDispatchOptions,'action_id'|'check'|'signal'|'expected'> & {timeout_ms?:number}){
  const budget=options.timeout_ms??3000;if(!Number.isSafeInteger(budget)||budget<1||budget>3000)throw fail();this.#writer=writer;this.#wasm=wasm;this.#clock=options.clock??(()=>String(Math.floor(Date.now()/1000)));this.#budget=budget;this.#options={first_backend:options.first_backend,second_backend:options.second_backend,parameters:structuredClone(options.parameters),clock:this.#clock};
 }
 #now():string{const s=this.#clock(),n=utc(s);if(this.#last!==undefined&&n<this.#last)throw fail();this.#last=n;return s;}
 async publish(id:string,relayUrls:readonly string[],options:{send_public_receipts?:()=>boolean;signal?:AbortSignal;sourceGuard?:()=>Promise<void>}={}):Promise<(PublicReceiptRelayResult|{relay_url:string;status:'already_acknowledged';code:null;ack_json:null})[]>{
  const urls=[...relayUrls],grant=options.send_public_receipts,signal=options.signal,sourceGuard=options.sourceGuard;if(this.#busy||typeof grant!=='function'||urls.length<1||urls.length>4||urls.some(u=>checkedPrivateRelayEndpoint(u)!==u)||new Set(urls).size!==urls.length)throw fail();this.#busy=true;
  const scope=new AbortController(),abort=()=>scope.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();let timer:ReturnType<typeof setTimeout>|undefined;
  try{
   const base={...this.#options,sourceGuard},started=this.#now(),begin=performance.now();const deadline=begin+30000;let expiry:bigint|undefined;const active=()=>{this.#writer.check();if(grant()!==true||scope.signal.aborted||performance.now()>=deadline)throw fail();const now=utc(this.#now());if(expiry!==undefined&&now>=expiry)throw fail();};active();await sourceGuard?.();active();const before=await this.#writer.read();active();const action=before.snapshot.outbox.find(a=>a.action_id===id);if(!action||action.kind!=='TRADE_RECEIPT'||before.snapshot.state.recovery_only||object(before.snapshot.runtime.watch).paused!==false)throw fail();
   if(action.acknowledged){const outcomes=(before.snapshot.private_material.public_receipt_send_outcomes??[]) as Obj[];return urls.map(relay_url=>outcomes.some(o=>o.action_id===id&&Array.isArray(o.results)&&(o.results as Obj[]).some(r=>r.relay_url===relay_url&&r.status==='accepted'))?{relay_url,status:'already_acknowledged' as const,code:null,ack_json:null}:{relay_url,status:'unknown' as const,code:'TransportUnknown',ack_json:null});}
   const event=object(JSON.parse(this.#wasm.validate_event(JSON.stringify(action.payload.event),this.#now())));if(event.event_id!==id||action.payload.type!=='TRADE_RECEIPT')throw fail();const expires=utc(event.expires_at);expiry=expires;if(expires<=utc(started))throw fail();timer=setTimeout(abort,Math.max(1,deadline-performance.now()));
   let revision=before.revision;const unchanged=async()=>{active();await sourceGuard?.();active();const now=await this.#writer.read();active();if(now.revision!==revision)throw fail();};
   const requestId=random(),initial=await this.#writer.stagePublicReceiptSendAttempt({...base,action_id:id,request_id:requestId,relay_urls:urls,started_at_utc:started,signal:scope.signal,check:active});revision=String(BigInt(revision)+1n);await unchanged();if(initial.event_json!==JSON.stringify(JSON.parse(initial.event_json as string)))throw fail();const original=JSON.parse(initial.event_json as string);if(original.event_id!==id||this.#wasm.validate_event(initial.event_json as string,this.#now())!==this.#wasm.validate_event(JSON.stringify(event),this.#now()))throw fail();
   const packet=JSON.stringify({type:'PUBLISH',request_id:requestId,event:original}),results:PublicReceiptRelayResult[]=[];let completed=true;
   const permission=async(endpointSignal:AbortSignal,endpointCheck:()=>void)=>{await unchanged();const current=await this.#writer.reviewPublicReceiptDispatch({...base,action_id:id,expected:initial,signal:endpointSignal,check:endpointCheck});await unchanged();if(utc(object(current.proof).expires_at_utc)<utc(this.#now()))throw fail();};
   for(const url of urls){try{await unchanged();}catch{completed=false;break;}const endpointDeadline=performance.now()+Math.min(this.#budget,Number((expires-utc(this.#now()))*1000n));const r=await this.#exchange(url,packet,requestId,id,endpointDeadline,scope.signal,active,permission);results.push(r.result);if(r.gate_failed){completed=false;break;}}
   if(completed){try{await this.#writer.stagePublicReceiptSendOutcome({...base,action_id:id,request_id:requestId,results,completed:true,expected:initial,signal:scope.signal,check:active});return results;}catch(error){const current=await this.#writer.read();if(current.snapshot.private_material.public_receipt_send_outcomes!==undefined&&(current.snapshot.private_material.public_receipt_send_outcomes as unknown as Obj[]).some(r=>r.request_id===requestId))throw error;}}
   await this.#writer.stagePublicReceiptSendOutcome({...base,action_id:id,request_id:requestId,results,completed:false,check:()=>this.#writer.check()});return results;
  }finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);scope.abort();this.#busy=false;}
 }
 async #exchange(url:string,packet:string,requestId:string,id:string,deadline:number,signal:AbortSignal,active:()=>void,permission:(signal:AbortSignal,check:()=>void)=>Promise<void>):Promise<{result:PublicReceiptRelayResult;gate_failed:boolean}>{
  let processing=Promise.resolve();const task=new Promise<{result:PublicReceiptRelayResult;gate_failed:boolean}>(resolve=>{
   let socket:NostrRelaySocket;try{socket=new NostrRelaySocket(url,this.#wasm);}catch{resolve({result:{relay_url:url,status:'unknown',code:'TransportUnknown',ack_json:null},gate_failed:false});return;}let done=false,welcomed=false,sent=false,gating=false;const local=new AbortController(),endpointActive=()=>{active();if(local.signal.aborted||performance.now()>=deadline)throw fail();};
   const finish=(status:'accepted'|'rejected'|'unknown'='unknown',code='TransportUnknown',ack_json:string|null=null,gate_failed=false)=>{if(done)return;done=true;clearTimeout(timer);signal.removeEventListener('abort',cancelled);local.abort();socket.onopen=socket.onmessage=socket.onclose=socket.onerror=null;try{socket.close();}catch{}resolve({result:{relay_url:url,status,code,ack_json},gate_failed});};
   const cancelled=()=>finish('unknown','TransportUnknown',null,true),timer=setTimeout(()=>finish('unknown','TransportUnknown',null,gating),Math.max(1,deadline-performance.now()));signal.addEventListener('abort',cancelled,{once:true});if(signal.aborted)cancelled();
   socket.onopen=()=>{try{endpointActive();socket.send(JSON.stringify({type:'HELLO',request_id:'hello',versions:['1']}));}catch{finish('unknown','TransportUnknown',null,true);}};socket.onclose=socket.onerror=()=>finish();
   socket.onmessage=message=>{processing=processing.then(async()=>{if(done)return;endpointActive();if(typeof message.data!=='string'||message.data.length>8192||encoder.encode(message.data).length>8192)throw fail();const frame=object(JSON.parse(this.#wasm.validate_relay_control(message.data)));
    if(!welcomed){if(frame.type!=='WELCOME'||frame.request_id!=='hello'||encoder.encode(packet).length>Number(object(frame.limits).frame_bytes))throw fail();welcomed=true;gating=true;try{await permission(local.signal,endpointActive);if(done)return;endpointActive();}catch{finish('unknown','TransportUnknown',null,true);return;}gating=false;socket.send(packet);sent=true;}
    else{if(!sent||frame.type!=='ACK'||frame.request_id!==requestId||frame.event_id!==id)throw fail();finish(frame.accepted===true?'accepted':'rejected',frame.code as string,message.data);}
   }).catch(()=>finish('unknown','TransportUnknown',null,gating));};
  });try{return await task;}finally{await processing;}
 }
}
