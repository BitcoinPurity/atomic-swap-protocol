import {checkedPrivateRelayEndpoint} from './private-relay.js';
import {NostrRelaySocket,type NostrVerifier} from './nostr-relay.js';
import type {BrowserWriter} from './journal.js';
import type {ReceiptTransportVerifier} from './receipt-transport.js';
type Obj=Record<string,unknown>;
type Verifier=ReceiptTransportVerifier & NostrVerifier & {seal_event(inner:string,recipient:string,key:string,randomness:string,now:string):string;validate_event(raw:string,now:string):string;validate_relay_control(raw:string):string};
export type ReceiptRelayDelivery={relay_url:string;status:'accepted'|'rejected'|'unknown'|'already_acknowledged';request_id:string|null;event_id:string|null};
const failure=()=>Error('browser private receipt publication rejected');
const encoder=new TextEncoder();
function object(v:unknown):Obj{if(!v||typeof v!=='object'||Array.isArray(v))throw failure();return v as Obj;}
function utc(v:unknown):bigint{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw failure();return BigInt(v);}
function random():string{return Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');}
export class BrowserReceiptProposalPublisher{
 #writer:BrowserWriter;#wasm:Verifier;#clock:()=>string;#budget:number;#busy=false;#last?:bigint;
 constructor(writer:BrowserWriter,wasm:Verifier,options:{clock?:()=>string;timeout_ms?:number}={}){
  const budget=options.timeout_ms??10000;if(!Number.isSafeInteger(budget)||budget<1||budget>60000)throw failure();this.#writer=writer;this.#wasm=wasm;this.#clock=options.clock??(()=>String(Math.floor(Date.now()/1000)));this.#budget=budget;
 }
 #now():string{const s=this.#clock(),n=utc(s);if(this.#last!==undefined&&n<this.#last)throw failure();this.#last=n;return s;}
 async publish(id:string,key:string,relayUrls:readonly string[],options:{send_receipt_proposals?:()=>boolean;signal?:AbortSignal;sourceGuard?:()=>Promise<void>}={}):Promise<ReceiptRelayDelivery[]>{
  const grant=options.send_receipt_proposals,signal=options.signal,sourceGuard=options.sourceGuard,urls=[...relayUrls];
  if(this.#busy||typeof grant!=='function'||urls.length<1||urls.length>8||urls.some(u=>checkedPrivateRelayEndpoint(u)!==u)||new Set(urls).size!==urls.length)throw failure();
  this.#busy=true;
  try{
   const started=this.#now(),deadline=performance.now()+this.#budget,active=()=>{this.#writer.check();if(grant()!==true||signal?.aborted||performance.now()>=deadline||utc(this.#now())<utc(started))throw failure();};
   active();await sourceGuard?.();active();const initial=object(JSON.parse(await this.#writer.checkReceiptSendPermission(id,this.#now())));active();
   const before=await this.#writer.read();active();const action=before.snapshot.outbox.find(a=>a.action_id===id);
   if(initial.format!=='purity-browser-receipt-send-permission-v1'||initial.action_id!==id||typeof initial.inner_event_json!=='string'||typeof initial.recipient_json!=='string'||!action)throw failure();
   if(action.acknowledged){const deliveries=(before.snapshot.private_material.receipt_send_deliveries??[]) as Obj[];return urls.map(relay_url=>({relay_url,status:deliveries.some(d=>d.action_id===id&&d.relay_url===relay_url&&d.status==='accepted')?'already_acknowledged':'unknown',request_id:null,event_id:null}));}
   const nonce=random(),outer=this.#wasm.seal_event(initial.inner_event_json,initial.recipient_json,key,JSON.stringify({nonce,entropy:random(),aux:random()}),this.#now()),event=object(JSON.parse(this.#wasm.validate_event(outer,this.#now())));active();
   if(event.nonce!==nonce||typeof event.event_id!=='string')throw failure();const packet=JSON.stringify({type:'PUBLISH',request_id:nonce,event});
   await this.#writer.stageReceiptSendAttempt({action_id:id,relay_urls:urls,outer_json:outer,started_at_utc:started,now_utc:this.#now(),check:active,sourceGuard});
   const results:ReceiptRelayDelivery[]=[];
   for(const url of urls){
    try{active();await sourceGuard?.();active();}catch{break;}
    const permission=async()=>{active();await sourceGuard?.();active();const next=object(JSON.parse(await this.#writer.checkReceiptSendPermission(id,this.#now())));active();if(next.inner_event_json!==initial.inner_event_json||next.recipient_json!==initial.recipient_json)throw failure();this.#wasm.validate_event(outer,this.#now());};
    const outcome=await this.#exchange(url,packet,nonce,event.event_id,deadline,signal,active,permission);
    if(outcome.status==='accepted'){try{await permission();}catch{outcome.status='unknown';outcome.code='TransportUnknown';outcome.ack_json=null;}}
    await this.#writer.stageReceiptSendDelivery({action_id:id,request_id:nonce,relay_url:url,...outcome,now_utc:this.#now(),sourceGuard,check:()=>{this.#writer.check();if(outcome.status==='accepted')active();}});
    results.push({relay_url:url,status:outcome.status,request_id:nonce,event_id:event.event_id});
   }
   this.#writer.check();return results;
  }finally{this.#busy=false;}
 }
 async #exchange(url:string,packet:string,nonce:string,eventId:string,deadline:number,signal:AbortSignal|undefined,active:()=>void,permission:()=>Promise<void>):Promise<{status:'accepted'|'rejected'|'unknown';code:string;ack_json:string|null}>{
  let processing=Promise.resolve();const task=new Promise<{status:'accepted'|'rejected'|'unknown';code:string;ack_json:string|null}>(resolve=>{
   let socket:NostrRelaySocket;try{socket=new NostrRelaySocket(url,this.#wasm);}catch{resolve({status:'unknown',code:'TransportUnknown',ack_json:null});return;}let done=false,welcomed=false,sent=false;
   const finish=(status:'accepted'|'rejected'|'unknown',code='TransportUnknown',ack_json:string|null=null)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',cancelled);socket.onopen=socket.onmessage=socket.onclose=socket.onerror=null;try{socket.close();}catch{}resolve({status,code,ack_json});};
   const cancelled=()=>finish('unknown'),timer=setTimeout(cancelled,Math.max(1,deadline-performance.now()));signal?.addEventListener('abort',cancelled,{once:true});if(signal?.aborted)cancelled();
   socket.onopen=()=>{try{active();socket.send(JSON.stringify({type:'HELLO',request_id:'hello',versions:['1']}));}catch{finish('unknown');}};socket.onclose=socket.onerror=cancelled;
   socket.onmessage=message=>{processing=processing.then(async()=>{
    if(done)return;active();if(typeof message.data!=='string'||encoder.encode(message.data).length>8192)throw failure();const frame=object(JSON.parse(this.#wasm.validate_relay_control(message.data)));
    if(!welcomed){
     if(frame.type!=='WELCOME'||frame.request_id!=='hello'||!Array.isArray(frame.capabilities)||!frame.capabilities.includes('mailbox')||encoder.encode(packet).length>Number(object(frame.limits).frame_bytes))throw failure();welcomed=true;
     await permission();if(done)return;active();socket.send(packet);sent=true;
    }else{
     if(!sent||frame.type!=='ACK'||frame.request_id!==nonce||frame.event_id!==eventId)throw failure();finish(frame.accepted===true?'accepted':'rejected',frame.code as string,message.data);
    }
   }).catch(()=>finish('unknown'));};
  });try{return await task;}finally{await processing;}
 }
}
