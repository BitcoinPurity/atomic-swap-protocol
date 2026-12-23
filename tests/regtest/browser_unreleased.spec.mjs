import {test,expect} from '@playwright/test';
import {readFileSync} from 'node:fs';
import {recoveryProof} from '../helpers/recovery-keys.mjs';

test('browser peers using dual Electrum abort before funding, release maker reservation and continue observing',async({page,context},info)=>{
 const path=process.env.PURITY_LIVE_UNRELEASED_FIXTURE;expect(path).toBeTruthy();const f=JSON.parse(readFileSync(path)),pages={maker:page,taker:await context.newPage()},raw=JSON.stringify(f.context),urls=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'];
 await page.exposeFunction('unreleasedOwnership',q=>JSON.stringify(recoveryProof(q.keys,q.context)));
 for(const [party,p] of Object.entries(pages)){
  await p.goto('/');await p.evaluate(async d=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();const {BrowserSwapJournal:J}=await import('/dist/journal.js'),{BrowserMakerOrderJournal:O}=await import('/dist/order-journal.js'),{BrowserSwapWatcher:W}=await import('/dist/watcher.js'),{BrowserChainBackend:B}=await import('/dist/chain-backend.js'),{BrowserPrivatePublisher:P}=await import('/dist/private-relay.js');
   const native=new w.BrowserSwapState(d.raw,d.actor),m=JSON.parse(native.snapshot());native.free();const key=new Uint8Array(32).fill(d.party==='maker'?81:82),id=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,'0')).join('');
   const e=window.unreleased={d,w,key,id,stop:new AbortController(),parked:false,step:'idle',phase:'setup',proofs:0,approvals:0,moneyUploads:0};
   if(d.party==='maker'){const c=JSON.parse(d.raw);e.order=await O.create(JSON.stringify(c.order),JSON.stringify(c.asset_limits),d.actor,new Uint8Array(32).fill(83),w);await e.order.accept(JSON.stringify(c.take),JSON.stringify(c.accept));}
   e.journal=await J.create(id,key,{trade_id:m.trade_id,agreement_id:m.agreement_id,state:m.state,private_material:{signed_context_json:d.raw,local_author_pubkey:d.actor,negotiation_keys:{encryption_key_hex:d.inboxKey}},runtime:{},outbox:[]},w);
   e.running=e.journal.withWriter(async writer=>{
    e.writer=writer;const query=(url,o)=>{const q=JSON.parse(o.body);if(q.raw!==undefined||q.op!=='tip'&&!q.op.startsWith('electrum_')){e.moneyUploads++;throw Error('unreleased observation attempted a non-Electrum query or money upload');}return fetch(url,o);};
    const readers=Object.fromEntries(Object.entries(d.configs).map(([n,c])=>[n,new B(c,w,query)])),watch=e.watch=new W(writer,d.raw,d.actor,w,readers,{interval_ms:1}),publisher=new P(writer,w,{timeout_ms:2000});
    await watch.run(async()=>{
     if(!e.readyId){e.phase='queue READY';e.readyId=await watch.queueLocalReady(d.ready);}
     e.snapshot=(await writer.read()).snapshot;e.parked=true;await new Promise(r=>e.resume=r);e.parked=false;if(e.stop.signal.aborted)return;e.phase=e.step;
     if(e.step==='ready'||e.step==='abort'){
      const abort=e.step==='abort',id=abort?await watch.queueLocalTerminalControl(d.abort):e.readyId;e.deliveries=[];
      for(const [i,url] of d.urls.entries())e.deliveries.push((await publisher[abort?'publishTerminalControl':'publishReady'](id,d.identityKey,url,{republish:i!==0})).status);
     }else if(e.step==='receive'){e.received=[];for(const url of d.urls)e.received.push(await watch.pollPrivateControl(d.inboxKey,url,{timeout_ms:500}));}
     else if(e.step==='resolve'){
      const before=await writer.read(),orderBefore=await e.order.read();e.resolved=await e.order.resolveUnreleasedSwapInventory(writer,{mode:'UnreleasedAborted',proof_provider:q=>{e.proofs++;return window.unreleasedOwnership(q);},approve:()=>{e.approvals++;return true;}});
      const after=await writer.read(),orderAfter=await e.order.read(),oldPrivate=structuredClone(before.snapshot.private_material),newPrivate=structuredClone(after.snapshot.private_material);delete newPrivate.inventory_resolution;
      e.inventory={before,after,orderBefore,orderAfter,source_history_preserved:JSON.stringify(oldPrivate)===JSON.stringify(newPrivate)&&JSON.stringify(before.snapshot.outbox)===JSON.stringify(after.snapshot.outbox),source_watch_preserved:JSON.stringify(before.snapshot.runtime.watch)===JSON.stringify(after.snapshot.runtime.watch)};
     }
     e.step='idle';
    },e.stop.signal);
   }).catch(error=>{e.error=e.phase+': '+String(error);});
  },{party,raw,actor:f.context[party==='maker'?'order':'take'].author_pubkey,identityKey:(party==='maker'?'01':'02').padStart(64,'0'),inboxKey:(party==='maker'?'15':'16').padStart(64,'0'),ready:JSON.stringify(f.ready[party]),abort:JSON.stringify(f.abort[party]),urls,configs:Object.fromEntries(['first','second'].map(n=>[n,f.chains.find(c=>c.config.expected_profile_id===f.contracts[n].chain_profile).config]))});
 }
 const parked=async()=>{for(const p of Object.values(pages))await expect.poll(()=>p.evaluate(()=>({parked:unreleased.parked,error:unreleased.error??null})),{timeout:120000}).toEqual({parked:true,error:null});};
 const move=async(party,step)=>{await pages[party].evaluate(step=>{unreleased.step=step;unreleased.resume();},step);await parked();};
 try{
  await parked();for(const party of ['maker','taker']){await move(party,'ready');expect(await pages[party].evaluate(()=>unreleased.deliveries)).toEqual(['accepted','accepted']);}
  for(const party of ['maker','taker']){await move(party,'receive');expect(await pages[party].evaluate(()=>unreleased.snapshot.state.peer_ready)).toBe(true);}
  for(const party of ['maker','taker']){await move(party,'abort');expect(await pages[party].evaluate(()=>unreleased.deliveries)).toEqual(['accepted','accepted']);}
  for(const party of ['maker','taker']){await move(party,'receive');expect(await pages[party].evaluate(()=>!!unreleased.snapshot.private_material.private_peer_abort)).toBe(true);}
  await move('maker','resolve');expect(await page.evaluate(()=>unreleased.resolved.inventory_release_authorized)).toBe(true);
  const advanced=await fetch(f.control,{method:'POST',headers:{'content-type':'application/json'},body:'{}'});expect(advanced.status).toBe(200);
  for(const party of ['maker','taker'])await move(party,'idle');
  const result=await page.evaluate(async()=>{
   const e=unreleased,{BrowserSwapJournal:J}=await import('/dist/journal.js'),{BrowserMakerOrderJournal:O}=await import('/dist/order-journal.js'),before=e.inventory.before.snapshot,after=e.snapshot;
   const observation=s=>({round:s.runtime.watch.round,legs:Object.fromEntries(Object.entries(s.runtime.watch.legs).map(([n,v])=>[n,{chain_profile:v.chain_profile,script_pubkey:v.script_pubkey,birthday_height:v.birthday_height,birthday_block_hash:v.birthday_block_hash,tip_hash:v.last.tip_hash,tip_height:v.last.tip_height,known_outputs:v.known_outputs,known_spends:v.known_spends,matches:v.last.matches,error:v.error,reorg_seen:v.reorg_seen}]))});
   const result={format:'purity-browser-electrum-unreleased-inventory-v1',before_ledger_json:e.inventory.orderBefore.ledger_json,ledger_json:e.inventory.orderAfter.ledger_json,record_json:JSON.parse(e.inventory.orderAfter.ledger_json).entries.at(-1).record_json,order_revision_before:e.inventory.orderBefore.revision,order_revision_after:e.inventory.orderAfter.revision,swap_revision_before:e.inventory.before.revision,swap_revision_after:e.inventory.after.revision,state:after.state,observations:{before:observation(before),after:observation(after)},proof_requests:e.proofs,approval_requests:e.approvals,money_uploads:e.moneyUploads,source_history_preserved:e.inventory.source_history_preserved,source_watch_preserved:e.inventory.source_watch_preserved};
   e.stop.abort();e.resume();await e.running;e.journal.close();e.order.close();const swap=await J.open(e.id,e.key,e.w),order=await O.open(JSON.parse(e.d.raw).order.event_id,new Uint8Array(32).fill(83),e.w);
   try{const duplicate=await order.resolveRecoveredSwapInventory(swap,{mode:'UnreleasedAborted',approve:()=>{throw Error('historical duplicate requested approval');}}),saved=await swap.withWriter(w=>w.read());Object.assign(result,{cold_duplicate:duplicate.duplicate,cold_inventory_authorized:duplicate.inventory_release_authorized,cold_funds_authorized:duplicate.funds_authorized,cold_history_preserved:JSON.stringify(saved.snapshot.private_material)===JSON.stringify(after.private_material)&&JSON.stringify(saved.snapshot.outbox)===JSON.stringify(after.outbox)});}finally{swap.close();order.close();}return result;
  });
  expect(result.source_history_preserved).toBe(true);expect(result.source_watch_preserved).toBe(true);expect(result.cold_history_preserved).toBe(true);expect(result.cold_duplicate).toBe(true);expect(result.cold_inventory_authorized).toBe(false);expect(result.cold_funds_authorized).toBe(false);expect(result.money_uploads).toBe(0);
  for(const party of ['maker','taker']){const s=await pages[party].evaluate(()=>unreleased.snapshot);expect(s.state).toMatchObject({funding_released:false,secret_exposure_possible:false,recovery_only:true});for(const n of ['first','second']){expect(s.runtime.watch.legs[n].known_outputs).toEqual([]);expect(s.runtime.watch.legs[n].known_spends).toEqual([]);}}
  await info.attach('browser-unreleased-evidence',{body:Buffer.from(JSON.stringify(result)),contentType:'application/json'});
 }finally{
  for(const p of Object.values(pages))await p.evaluate(async()=>{const e=unreleased;e.stop.abort();if(e.parked)e.resume();await e.running;e.journal.close();e.order?.close();});
 }
});
