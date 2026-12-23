import {NostrRelaySocket,type NostrVerifier} from './nostr-relay.js';
export type DiscoveryVerifier=NostrVerifier&{validate_event(raw:string,now:string):string;validate_relay_control(raw:string):string;validate_browser_order_frame(raw:string):string;validate_browser_order_market(profiles:string,limits:string):string;project_browser_order(profiles:string,limits:string,order:string,controls:string,now:string):string};
export type DiscoveryOrder=Readonly<{order_id:string;revision:string;remaining_amount:string;reserved_amount:string;available_amount:string;status:string;selectable:boolean;funds_authorized:false;order_json:string;controls_json:string;sources:readonly string[]}>;
export type DiscoverySource=Readonly<{url:string;state:'connecting'|'snapshot'|'ready'|'closed'|'error';error:string|null}>;
type Socket=Pick<WebSocket,'onopen'|'onmessage'|'onerror'|'onclose'|'send'|'close'>;
type Event=Record<string,any>;
type Source={url:string;socket:Socket;state:DiscoverySource['state'];error:string|null;boundary:{epoch:string;n:bigint}|null;last:bigint;seen:Map<string,string>;timer:ReturnType<typeof setTimeout>|null};
type DiscoveryOptions={clock?:()=>string;socket?:(url:string)=>Socket;changed?:()=>void};
type SignetDiscoveryVerifier=Pick<DiscoveryVerifier,'validate_event'|'validate_relay_control'|'validate_browser_order_frame'|keyof NostrVerifier> & {
 public_signet_market_profile():string;project_signet_order(order:string,controls:string,now:string):string;
};
const uint=(v:unknown)=>{if(typeof v!=='string'||!/^(0|[1-9][0-9]*)$/.test(v)||v.length>20||BigInt(v)>0xffffffffffffffffn)throw Error('invalid unsigned integer');return BigInt(v);};
const cursor=(v:unknown)=>{if(typeof v!=='string'||!/^([0-9]+):([0-9]+)$/.test(v))throw Error('invalid relay cursor');const [epoch,n]=v.split(':');if(epoch.length>40)throw Error('invalid relay epoch');return {epoch,n:uint(n)};};
export class BrowserOrderDiscovery{
 static signet(relays:readonly string[],wasm:SignetDiscoveryVerifier,options:DiscoveryOptions={}):BrowserOrderDiscovery{
  const {public_signet_market_profile:marketProfile,project_signet_order:project,validate_event:verify,
   validate_relay_control:control,validate_browser_order_frame:frame,nostr_wrap,nostr_filter,nostr_receive}=wasm;
  const market=JSON.parse(marketProfile()),profiles=JSON.stringify(market.profiles),limits=JSON.stringify(market.asset_limits);
  const check=(p:string,l:string)=>{if(p!==profiles||l!==limits)throw Error('Signet market changed');};
  return new BrowserOrderDiscovery(relays,profiles,limits,{
   validate_event:verify,validate_relay_control:control,validate_browser_order_frame:frame,nostr_wrap,nostr_filter,nostr_receive,
   validate_browser_order_market(p,l){check(p,l);return JSON.stringify({context:market.context,network_context:market.network_context,funds_authorized:false});},
   project_browser_order(p,l,o,c,n){check(p,l);return project(o,c,n);},
  },options,1);
 }
 #profiles:string;#limits:string;#wasm:DiscoveryVerifier;#network:string;#urls:string[];#sources:Source[]=[];#events=new Map<string,{event:Event;raw:string;sources:Set<string>}>();#closed=false;#started=false;#clock:()=>string;#socket:(url:string)=>Socket;#change:()=>void;
 constructor(
  relays:readonly string[],profiles:string,limits:string,wasm:DiscoveryVerifier,
  options:DiscoveryOptions={},minimumRelays:1|2=2,
 ){
  if(relays.length<minimumRelays||relays.length>8)throw Error(`configure ${minimumRelays}–8 independent relays`);
  this.#urls=relays.map(raw=>{const u=new URL(raw);if(raw.length>2048||u.username||u.password||u.hash||u.search||!(u.protocol==='wss:'||u.protocol==='ws:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))throw Error('invalid public relay URL');return u.href;});if(new Set(this.#urls).size!==this.#urls.length)throw Error('duplicate relay URL');
  this.#wasm=wasm;this.#profiles=profiles;this.#limits=limits;const market=JSON.parse(wasm.validate_browser_order_market(profiles,limits));if(market.funds_authorized!==false||!/^[0-9a-f]{64}$/.test(market.network_context))throw Error('invalid market');this.#network=market.network_context;this.#clock=options.clock??(()=>String(Math.floor(Date.now()/1000)));uint(this.#clock());this.#socket=options.socket??(url=>new NostrRelaySocket(url,wasm,this.#clock));this.#change=options.changed??(()=>{});
 }
 start(){if(this.#closed||this.#started)throw Error('discovery already started or closed');this.#started=true;for(const url of this.#urls){const socket=this.#socket(url),source:Source={url,socket,state:'connecting',error:null,boundary:null,last:0n,seen:new Map(),timer:null};this.#sources.push(source);source.timer=setTimeout(()=>this.#fail(source,'relay snapshot timeout'),5000);socket.onopen=()=>{try{socket.send(JSON.stringify({type:'HELLO',request_id:'hello',versions:['1']}));}catch{this.#fail(source,'relay handshake failed');}};socket.onmessage=m=>{if(this.#closed||['error','closed'].includes(source.state))return;const previous=source.state;try{this.#receive(source,m.data);if(source.state!==previous||source.state==='ready')this.#change();}catch{this.#fail(source,'relay frame or event rejected');}};socket.onerror=()=>this.#fail(source,'relay connection failed');socket.onclose=()=>{if(source.state!=='error')source.state='closed';this.#clearTimer(source);this.#change();};}this.#change();}
 #clearTimer(s:Source){if(s.timer!==null)clearTimeout(s.timer);s.timer=null;}
 #fail(s:Source,error:string){s.state='error';s.error=error;this.#clearTimer(s);s.socket.onopen=s.socket.onmessage=s.socket.onerror=s.socket.onclose=null;s.socket.close();this.#change();}
 #receive(s:Source,raw:unknown){if(typeof raw!=='string'||new TextEncoder().encode(raw).length>65536)throw Error('invalid relay frame');
  if(s.state==='connecting'){const f=JSON.parse(this.#wasm.validate_relay_control(raw));if(f.type!=='WELCOME'||f.request_id!=='hello'||f.version!=='1'||!f.capabilities.includes('snapshot'))throw Error('snapshot unsupported');s.state='snapshot';s.socket.send(JSON.stringify({type:'SUBSCRIBE',request_id:'subscribe',subscription_id:'orders',filter:{message_types:['ORDER','ORDER_UPDATE','CANCEL']}}));return;}
  const f=JSON.parse(this.#wasm.validate_browser_order_frame(raw));if(f.type==='ERROR')throw Error('relay subscription failed');if(f.subscription_id!=='orders'||f.request_id!==(f.type==='EVENT'?'live':'subscribe'))throw Error('wrong relay subscription');
  if(f.type==='SNAPSHOT_BEGIN'){if(s.state!=='snapshot'||s.boundary!==null)throw Error('duplicate snapshot boundary');s.boundary=cursor(f.boundary_cursor);return;}
  if(f.type==='SNAPSHOT_END'){const c=cursor(f.boundary_cursor);if(s.state!=='snapshot'||!s.boundary||c.epoch!==s.boundary.epoch||c.n!==s.boundary.n)throw Error('wrong snapshot boundary');s.last=c.n;s.state='ready';this.#clearTimer(s);return;}
  const c=cursor(f.cursor);if(!s.boundary||c.epoch!==s.boundary.epoch||c.n===0n)throw Error('wrong relay epoch');
  if(f.type==='SNAPSHOT_EVENT'){if(s.state!=='snapshot'||c.n>s.boundary.n)throw Error('outside snapshot boundary');}
  else if(f.type==='EVENT'){if(s.state!=='ready')throw Error('premature live event');if(c.n<=s.boundary.n){const seen=s.seen.get(f.cursor);if(seen!==undefined&&seen!==f.event.event_id)throw Error('unseen historical live event');return;}if(c.n<=s.last){if(s.seen.get(f.cursor)===f.event.event_id)return;throw Error('nonmonotonic live cursor');}s.last=c.n;}
  else throw Error('unsupported frame');
  // Retained cancellation history can outlive its transport TTL; current expiry is projected separately.
  const now=this.#clock();uint(now);const created=String(uint(f.event.created_at));const e=JSON.parse(this.#wasm.validate_event(JSON.stringify(f.event),created));if(!['ORDER','ORDER_UPDATE','CANCEL'].includes(e.message_type))throw Error('unexpected event');// Anyone can post a future-dated event to a public relay; skipping it keeps the source.
  if(uint(e.created_at)>uint(now))return;
  const oldCursor=s.seen.get(f.cursor);if(oldCursor!==undefined&&oldCursor!==e.event_id)throw Error('conflicting cursor');// One relay source may retain more events than these budgets; drop the oldest instead of failing the relay.
  if(s.seen.size>=4096&&!s.seen.has(f.cursor))s.seen.delete(s.seen.keys().next().value!);s.seen.set(f.cursor,e.event_id);
  if(e.network_context!==this.#network)return;const old=this.#events.get(e.event_id);if(old){old.sources.add(s.url);return;}if(this.#events.size>=1024){let oldest:[string,{event:Event}]|undefined;for(const row of this.#events)if(!oldest||uint(row[1].event.created_at)<uint(oldest[1].event.created_at))oldest=row;if(uint(oldest![1].event.created_at)>=uint(e.created_at))return;this.#events.delete(oldest![0]);}this.#events.set(e.event_id,{event:e,raw:JSON.stringify(e),sources:new Set([s.url])});
 }
 sources():readonly DiscoverySource[]{return Object.freeze(this.#sources.map(s=>Object.freeze({url:s.url,state:s.state,error:s.error})));}
 orders():readonly DiscoveryOrder[]{const now=this.#clock();uint(now);const ready=new Set(this.#sources.filter(s=>s.state==='ready').map(s=>s.url));const rows:DiscoveryOrder[]=[];
  for(const {event:o,raw,sources} of this.#events.values()){if(o.message_type!=='ORDER')continue;const controls=[...this.#events.values()].filter(r=>r.event.message_type!=='ORDER'&&r.event.payload.order_id===o.event_id&&r.event.author_pubkey===o.author_pubkey).map(r=>r.event);let p;try{p=JSON.parse(this.#wasm.project_browser_order(this.#profiles,this.#limits,raw,JSON.stringify(controls),now));}catch{p={order_id:o.event_id,revision:'0',remaining_amount:o.payload.amount,reserved_amount:'0',available_amount:'0',status:'INVALID_HISTORY',selectable:false,funds_authorized:false};}
   if(p.funds_authorized!==false)throw Error('invalid discovery permission');const live=[...sources].some(url=>ready.has(url));rows.push(Object.freeze({...p,selectable:p.selectable===true&&live,order_json:raw,controls_json:JSON.stringify(controls),sources:Object.freeze([...sources].sort())}));}
  return Object.freeze(rows.sort((a,b)=>a.order_id.localeCompare(b.order_id)));
 }
 select(id:string):DiscoveryOrder{if(this.#closed)throw Error('discovery closed');const row=this.orders().find(r=>r.order_id===id);if(!row?.selectable)throw Error('order is not currently selectable');return row;}
 close(){if(this.#closed)return;this.#closed=true;for(const s of this.#sources){this.#clearTimer(s);s.socket.onopen=s.socket.onmessage=s.socket.onerror=s.socket.onclose=null;s.socket.close();if(s.state!=='error')s.state='closed';}this.#change();}
}
