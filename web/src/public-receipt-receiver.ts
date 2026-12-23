import {checkedPrivateRelayEndpoint} from './private-relay.js';
import {NostrRelaySocket,type NostrVerifier} from './nostr-relay.js';
import type {PeerPublicReceiptVerifier} from './peer-public-receipt.js';
import type {BrowserWriter} from './journal.js';
type Obj=Record<string,unknown>;
type Verifier=PeerPublicReceiptVerifier & NostrVerifier & {validate_public_receipt_frame(raw:string,now:string):string};
const fail=()=>Error('browser public receipt intake rejected');
const object=(v:unknown):Obj=>{if(!v||typeof v!=='object'||Array.isArray(v))throw fail();return v as Obj;};
const uint=(v:unknown):bigint=>{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,19})$/.test(v)||BigInt(v)>0xffffffffffffffffn)throw fail();return BigInt(v);};
const cursor=(v:unknown):{epoch:string;sequence:bigint}=>{if(typeof v!=='string'||!/^(0|[1-9][0-9]{0,38}):(0|[1-9][0-9]{0,19})$/.test(v))throw fail();const [epoch,sequence]=v.split(':');return {epoch,sequence:uint(sequence)};};
const encoder=new TextEncoder();
export class BrowserPublicReceiptReceiver{
 #writer:BrowserWriter;#w:Verifier;#clock:()=>string;#budget:number;#busy=false;
 constructor(writer:BrowserWriter,w:Verifier,options:{clock?:()=>string;timeout_ms?:number}={}){const budget=options.timeout_ms??1000;if(!Number.isSafeInteger(budget)||budget<1||budget>3000)throw fail();this.#writer=writer;this.#w=w;this.#clock=options.clock??(()=>String(Math.floor(Date.now()/1000)));this.#budget=budget;}
 async poll(relayUrl:string,options:{receive_public_receipts?:()=>boolean;signal?:AbortSignal;sourceGuard?:()=>Promise<void>}={}):Promise<{snapshot_complete:true;received:number;changed:number;rejected:number}>{
  const grant=options.receive_public_receipts,signal=options.signal,sourceGuard=options.sourceGuard,url=checkedPrivateRelayEndpoint(relayUrl);if(this.#busy||typeof grant!=='function'||url!==relayUrl)throw fail();this.#busy=true;
  try{
   let last=uint(this.#clock()),stopped=false,ended=false,processing=Promise.resolve(),failure:unknown;const deadline=performance.now()+this.#budget,epoch=this.#writer.epoch,now=()=>{const v=this.#clock(),n=uint(v);if(n<last)throw fail();last=n;return v;};
   const active=()=>{this.#writer.check();if(this.#writer.epoch!==epoch||grant()!==true||signal?.aborted||stopped||performance.now()>=deadline)throw fail();now();};active();await sourceGuard?.();active();const initial=await this.#writer.read();active();const s=initial.snapshot,context=s.private_material.signed_context_json,actor=s.private_material.local_author_pubkey,ready=s.runtime.local_ready_json;if(typeof context!=='string'||typeof actor!=='string'||typeof ready!=='string'||s.state.recovery_only||!s.state.ready_sent||!s.state.watch_installed)throw fail();
   const spec=object(JSON.parse(this.#w.browser_public_receipt_subscription(context,actor,url)));await sourceGuard?.();active();const subscription=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');let count=0,bytes=0,phase='hello',boundary:string|undefined,origin:string|undefined,received=0,changed=0,rejected=0;const seen=new Map<string,string>();
   const session=new Promise<void>((resolve,reject)=>{
    let socket:NostrRelaySocket;try{socket=new NostrRelaySocket(url,this.#w,this.#clock);}catch(error){reject(error);return;}
    const finish=(error?:unknown)=>{if(stopped)return;stopped=true;clearTimeout(timer);signal?.removeEventListener('abort',cancelled);socket.onopen=socket.onmessage=socket.onerror=socket.onclose=null;try{socket.close();}catch{}if(error)reject(error);else resolve();};
    const cancelled=()=>finish(fail()),timer=setTimeout(()=>finish(ended?undefined:fail()),Math.max(1,deadline-performance.now()));signal?.addEventListener('abort',cancelled,{once:true});if(signal?.aborted)cancelled();
    socket.onopen=()=>{try{active();socket.send(JSON.stringify({type:'HELLO',request_id:'hello',versions:['1']}));}catch(error){finish(error);}};socket.onclose=socket.onerror=cancelled;
    socket.onmessage=m=>{processing=processing.then(async()=>{
     if(stopped)return;active();if(typeof m.data!=='string'||m.data.length>65536||++count>64||(bytes+=encoder.encode(m.data).length)>1048576)throw fail();const f=object(JSON.parse(this.#w.validate_public_receipt_frame(m.data,now())));
     if(phase==='hello'){if(f.type!=='WELCOME'||f.request_id!=='hello'||!Array.isArray(f.capabilities)||!f.capabilities.includes('snapshot'))throw fail();const packet=JSON.stringify({type:'SUBSCRIBE',request_id:subscription,subscription_id:subscription,filter:spec.filter});if(encoder.encode(packet).length>Number(object(f.limits).frame_bytes))throw fail();phase='begin';active();socket.send(packet);return;}
     if(f.type==='ERROR'||f.subscription_id!==subscription)throw fail();if(phase==='begin'){if(f.type!=='SNAPSHOT_BEGIN'||f.request_id!==subscription)throw fail();boundary=f.boundary_cursor as string;origin=cursor(boundary).epoch;phase='snapshot';return;}
     if(f.type==='SNAPSHOT_END'){if(phase!=='snapshot'||f.request_id!==subscription||f.boundary_cursor!==boundary)throw fail();phase='live';ended=true;return;}
     if(!((phase==='snapshot'&&f.type==='SNAPSHOT_EVENT'&&f.request_id===subscription)||(phase==='live'&&f.type==='EVENT'&&f.request_id==='live')))throw fail();const position=cursor(f.cursor);if(position.epoch!==origin||phase==='snapshot'&&position.sequence>cursor(boundary).sequence||typeof f.event_json!=='string')throw fail();const id=object(JSON.parse(f.event_json)).event_id,old=seen.get(f.cursor as string);if(typeof id!=='string'||old!==undefined&&old!==id)throw fail();received++;
     try{this.#w.validate_browser_peer_public_receipt(context,actor,ready,f.event_json,now());}catch{active();rejected++;return;}
     await sourceGuard?.();active();const result=await this.#writer.acceptPeerPublicReceipt({event_json:f.event_json,source:{relay_url:url,subscription_id:subscription,cursor:f.cursor as string,source_id:spec.source_id as string,filter_hash:spec.filter_hash as string},now_utc:now(),clock:now,receive_public_receipts:grant,check:active,sourceGuard});await sourceGuard?.();active();seen.set(f.cursor as string,id);if(result.changed)changed++;
    }).catch(error=>{failure=error;finish(error);});};
   });try{await session;}finally{await processing;}if(failure!==undefined)throw failure;await sourceGuard?.();this.#writer.check();if(signal?.aborted||grant()!==true)throw fail();return {snapshot_complete:true,received,changed,rejected};
  }finally{this.#busy=false;}
 }
}
