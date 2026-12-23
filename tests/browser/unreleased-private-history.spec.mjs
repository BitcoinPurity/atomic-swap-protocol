import {unreleasedWasm} from '../helpers/unreleased-inventory.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {unreleasedPrivateFixture} from '../helpers/unreleased-private-history.mjs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
let service;const queries=new Map();
test.beforeAll(async()=>{
 service=createServer(async(req,res)=>{res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-methods','POST, OPTIONS');res.setHeader('access-control-allow-headers','content-type');if(req.method==='OPTIONS'){res.end();return;}let raw='';for await(const c of req)raw+=c;res.setHeader('content-type','application/json');try{res.end(JSON.stringify(queries.get(req.url)(JSON.parse(raw))));}catch{res.writeHead(400);res.end('{}');}});await new Promise(r=>service.listen(0,'127.0.0.1',r));
});
test.afterAll(async()=>{await new Promise(r=>service.close(r));});
function fixture(side,party){
 const previous=process.env.PURITY_REGTEST_MAILBOX_NAMESPACE;process.env.PURITY_REGTEST_MAILBOX_NAMESPACE='unreleased-private-'+randomBytes(16).toString('hex');
 try{const d=unreleasedPrivateFixture(side,party,Math.floor(Date.now()/1000)-2),configs={};for(const name of ['first','second']){const route='/query/'+randomBytes(16).toString('hex');queries.set(route,q=>recoveryIndex(unreleasedWasm,d.model.legs[name],d.now,[],q));configs[name]=readerConfig(d.model.legs[name],{endpoint:`http://127.0.0.1:${service.address().port}${route}`});}return {...d,model:undefined,configs};}finally{if(previous===undefined)delete process.env.PURITY_REGTEST_MAILBOX_NAMESPACE;else process.env.PURITY_REGTEST_MAILBOX_NAMESPACE=previous;}
}
async function cycle(page,d,mode='normal'){
 await page.exposeFunction('privateUnreleasedProof',r=>JSON.stringify(recoveryProof(r.keys,r.context)));await page.goto('/');
 return page.evaluate(async({d,mode})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),{BrowserMakerOrderJournal:O}=await import('/dist/order-journal.js'),{BrowserSwapWatcher:W}=await import('/dist/watcher.js'),{BrowserChainBackend:B}=await import('/dist/chain-backend.js');
  const initial=new w.BrowserSwapState(d.context,d.actor),m=JSON.parse(initial.snapshot());initial.free();const id=Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join(''),orderKey=new Uint8Array(32).fill(81),swapKey=new Uint8Array(32).fill(82),order=await O.create(JSON.stringify(d.c.order),JSON.stringify(d.c.asset_limits),d.actor,orderKey,w,{clock:()=>d.now});await order.accept(JSON.stringify(d.c.take),JSON.stringify(d.c.accept));
  const swap=await J.create(id,swapKey,{trade_id:m.trade_id,agreement_id:m.agreement_id,state:m.state,private_material:{signed_context_json:d.context,local_author_pubkey:d.actor,negotiation_keys:{encryption_key_hex:'15'.padStart(64,'0')}},runtime:{},outbox:[]},w);
  const {NostrRelaySocket}=await import('/dist/nostr-relay.js'),publish=(url,raw)=>new Promise((resolve,reject)=>{const ws=new NostrRelaySocket(url,w),timer=setTimeout(()=>{ws.close();reject(Error('fixture relay timeout'));},3000);ws.onopen=()=>ws.send(JSON.stringify({type:'HELLO',request_id:'hello',versions:['1']}));ws.onerror=()=>{clearTimeout(timer);ws.close();reject(Error('fixture relay error'));};ws.onmessage=e=>{const f=JSON.parse(e.data);if(f.type==='WELCOME')ws.send(JSON.stringify({type:'PUBLISH',request_id:'publish',event:JSON.parse(raw)}));if(f.type==='ACK'){clearTimeout(timer);ws.close();if(!f.accepted)reject(Error('fixture relay rejected'));else resolve();}};});
  for(const url of ['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'])await publish(url,d.messages.ready.outer);
  let result;try{result=await swap.withWriter(async writer=>{
   const readers=Object.fromEntries(Object.entries(d.configs).map(([k,v])=>[k,new B(v,w,undefined,()=>d.now)])),watch=new W(writer,d.context,d.actor,w,readers,{clock:()=>d.now,interval_ms:1}),stop=new AbortController();let round=0,before,after,resolved,proofs=0,phase='watch.run';
   try{await watch.run(async()=>{
    if(++round===1){phase='local READY';await watch.queueLocalReady(d.ready);phase='peer READY';const ready=await watch.pollPrivateReady('15'.padStart(64,'0'),'ws://127.0.0.1:18877/ws',{timeout_ms:500});for(const url of ['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'])for(const kind of ['funding_notice','abort'])await publish(url,d.messages[kind].outer);phase='peer control';const a=await watch.pollPrivateControl('15'.padStart(64,'0'),'ws://127.0.0.1:18877/ws',{timeout_ms:500}),b=await watch.pollPrivateControl('15'.padStart(64,'0'),'ws://127.0.0.1:18878/ws',{timeout_ms:500});phase='local ABORT';await watch.queueLocalTerminalControl(d.abort);before=await writer.read();
     if(mode==='normal'||mode==='retry'){phase='inventory';resolved=await order.resolveUnreleasedSwapInventory(writer,{mode:'UnreleasedAborted',clock:()=>d.now,proof_provider:r=>{proofs++;return window.privateUnreleasedProof(r);},approve:()=>mode==='normal'});after=await writer.read();}
     else stop.abort();result={ready,a,b};
    }else {if(mode==='retry'){phase='inventory retry';resolved=await order.resolveUnreleasedSwapInventory(writer,{mode:'UnreleasedAborted',clock:()=>d.now,proof_provider:r=>{proofs++;return window.privateUnreleasedProof(r);},approve:()=>true});after=await writer.read();}stop.abort();}
   },stop.signal);}catch(e){throw Error(phase+': '+String(e));}return {...result,before,after,resolved,proofs,round,saved:await writer.read(),order:await order.read()};
  });}finally{swap.close();order.close();}
  const coldOrder=await O.open(d.c.order.event_id,orderKey,w,{clock:()=>d.now}),coldSwap=await J.open(id,swapKey,w);
  try{let denied=false,called=false,duplicate;
   if(mode==='normal'||mode==='retry')duplicate=await coldOrder.resolveRecoveredSwapInventory(coldSwap,{mode:'UnreleasedAborted',approve:()=>{throw Error('duplicate must not approve');}});
   else try{await coldSwap.withWriter(writer=>coldOrder.resolveUnreleasedSwapInventory(writer,{mode:'UnreleasedAborted',clock:()=>d.now,proof_provider:()=>{called=true;throw Error('cold must not prove');},approve:()=>true}));}catch{denied=true;}
   return {...result,denied,called,duplicate,coldOrder:await coldOrder.read(),coldSwap:await coldSwap.withWriter(x=>x.read())};
  }finally{coldOrder.close();coldSwap.close();}
 },{d,mode});
}
for(const side of ['BUY','SELL'])for(const party of ['maker','taker'])test(`Chrome private-history ${side}/${party} observes two chains and two relays, resolves local never-funded reservation and keeps observing`,async({page})=>{
 const r=await cycle(page,fixture(side,party));expect(r.ready.changed).toBe(1);expect(r.a.changed).toBe(2);expect(r.b.changed).toBe(0);expect(r.resolved.inventory_release_authorized).toBe(true);expect(r.proofs).toBe(1);expect(r.round).toBe(2);expect(r.saved.snapshot.runtime.watch.round).not.toBe(r.before.snapshot.runtime.watch.round);expect(r.after.snapshot.runtime.watch).toEqual(r.before.snapshot.runtime.watch);expect(r.after.snapshot.outbox).toEqual(r.before.snapshot.outbox);expect(r.after.snapshot.private_material.private_peer_ready).toEqual(r.before.snapshot.private_material.private_peer_ready);expect(r.after.snapshot.private_material.private_peer_funding_notice).toEqual(r.before.snapshot.private_material.private_peer_funding_notice);expect(r.after.snapshot.private_material.private_peer_abort).toEqual(r.before.snapshot.private_material.private_peer_abort);expect(Object.keys(r.before.snapshot.runtime.private_funding_notice_sources)).toHaveLength(2);expect(Object.keys(r.before.snapshot.runtime.private_abort_sources)).toHaveLength(2);expect(r.duplicate.duplicate).toBe(true);expect(r.duplicate.inventory_release_authorized).toBe(false);expect(JSON.parse(r.coldOrder.ledger_json).reserved_amount).toBe('0');expect(JSON.parse(r.coldOrder.ledger_json).remaining_amount).toBe('100000000');expect(r.coldSwap.snapshot.state.recovery_only).toBe(true);expect(r.coldSwap.snapshot.state.funding_released).toBe(false);
});
test('Chrome cold private-history journal cannot infer first inventory release from authenticated peer messages',async({page})=>{const r=await cycle(page,fixture('SELL','maker'),'cold');expect(r.denied).toBe(true);expect(r.called).toBe(false);expect(JSON.parse(r.coldOrder.ledger_json).reserved_amount).toBe('100000000');expect(r.coldSwap.snapshot.private_material.inventory_resolution).toBeUndefined();});

test('Chrome same original writer can decline inventory then retry after the watcher durably preserves isolation telemetry',async({page})=>{const r=await cycle(page,fixture('SELL','maker'),'retry');expect(r.proofs).toBe(2);expect(r.resolved.inventory_release_authorized).toBe(true);expect(r.saved.snapshot.runtime.watch_pause_causes.some(c=>c.reason==='RECOVERY_ISOLATION')).toBe(true);expect(JSON.parse(r.coldOrder.ledger_json).reserved_amount).toBe('0');expect(r.duplicate.inventory_release_authorized).toBe(false);});
