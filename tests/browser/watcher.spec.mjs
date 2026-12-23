import {createRequire} from 'node:module';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {test,expect} from '@playwright/test';
import {createServer} from 'node:http';
import {riskBranch,riskFixture,signRiskEvent} from '../helpers/reveal-risk.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
const fixture=riskFixture('SELL','maker',{spent:true,mailboxNamespace:'watcher',anchor:Math.floor(Date.now()/1000)-2}),branches=Object.fromEntries(Object.entries(fixture.legs).map(([name,leg])=>[name,riskBranch(leg)])),servers=[],endpoints={},calls=[];
let firstMode='normal';
test.beforeAll(async()=>{
  for(const name of ['first','second']){
    const server=createServer(async(req,res)=>{
      res.setHeader('access-control-allow-origin','http://127.0.0.1:18080');res.setHeader('access-control-allow-methods','POST, OPTIONS');res.setHeader('access-control-allow-headers','content-type');
      if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
      let raw='';for await(const chunk of req)raw+=chunk;const q=JSON.parse(raw);
      calls.push({name,q,cookie:req.headers.cookie,authorization:req.headers.authorization,referer:req.headers.referer,origin:req.headers.origin});
      if(name==='first'&&firstMode==='broken'){res.writeHead(503);res.end();return;}
      const branch=name==='first'&&firstMode==='rollback'?{...branches.first,headers:branches.first.headers.slice(0,2),transactions:branches.first.transactions.slice(0,1)}:branches[name];
      res.setHeader('content-type','application/json');res.end(JSON.stringify(recoveryIndex(wasm,branch,fixture.context.now_utc,[],q)));
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));servers.push(server);endpoints[name]=`http://127.0.0.1:${server.address().port}/v1/query`;
  }
});
test.afterAll(async()=>{for(const server of servers)await new Promise(resolve=>server.close(resolve));});
test.beforeEach(()=>{firstMode='normal';calls.length=0;});
const args=namespace=>({context:fixture.context,actor:fixture.context.order.author_pubkey,readies:fixture.request.first_notice.payload.ready_events,namespace,configs:Object.fromEntries(['first','second'].map(name=>[name,readerConfig(branches[name],{endpoint:endpoints[name]})]))});

test('two Chrome journals exchange ABORT and receipt-only ACK through two Rust relays while both watches continue',async({page})=>{
 await page.goto('/');const data=args('e4'.repeat(32)),own=data.readies.find(e=>e.author_pubkey===data.actor),peer=data.readies.find(e=>e.author_pubkey!==data.actor);
 data.abort=JSON.stringify(signRiskEvent(own,e=>{e.message_type='ABORT';e.created_at=data.context.now_utc;e.payload={trade_id:data.context.accept.payload.trade_id,agreement_id:data.context.accept.payload.agreement_id,phase:'NEGOTIATED',reason_code:'cancelled',known_transactions:[]};},1));
 data.ack=JSON.stringify(signRiskEvent(peer,e=>{e.message_type='ABORT_ACK';e.created_at=data.context.now_utc;e.payload={trade_id:data.context.accept.payload.trade_id,agreement_id:data.context.accept.payload.agreement_id,abort_id:JSON.parse(data.abort).event_id,stopped_actions:[]};},2));
 const r=await page.evaluate(async({context,actor,readies,namespace,configs,abort,ack})=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal}=await import('/dist/journal.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserPrivatePublisher}=await import('/dist/private-relay.js');
  const raw=JSON.stringify(context),journals={},keys={maker:new Uint8Array(32).fill(72),taker:new Uint8Array(32).fill(73)},names={maker:namespace,taker:'e5'.repeat(32)},roles={maker:actor,taker:context.take.author_pubkey},urls=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'];
  for(const party of ['maker','taker']){const c=new wasm.BrowserSwapState(raw,roles[party]),m=JSON.parse(c.snapshot());c.free();journals[party]=await BrowserSwapJournal.create(names[party],keys[party],{trade_id:m.trade_id,agreement_id:m.agreement_id,state:m.state,private_material:{signed_context_json:raw,local_author_pubkey:roles[party]},runtime:{},outbox:[]},wasm);}
  let peerReady,abortSent,ackSent;const peerPrepared=new Promise(r=>peerReady=r),aborted=new Promise(r=>abortSent=r),acknowledged=new Promise(r=>ackSent=r),snapshots={},outcomes={};
  try{await Promise.all(['maker','taker'].map(party=>journals[party].withWriter(async writer=>{
   const readers=Object.fromEntries(Object.entries(configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm,undefined,()=>context.now_utc)])),watcher=new BrowserSwapWatcher(writer,raw,roles[party],wasm,readers,{clock:()=>context.now_utc,interval_ms:1}),publisher=new BrowserPrivatePublisher(writer,wasm,{clock:()=>context.now_utc,timeout_ms:2000}),stop=new AbortController();let rounds=0;
   await watcher.run(async()=>{if(++rounds===1){await watcher.queueLocalReady(JSON.stringify(readies.find(e=>e.author_pubkey===roles[party])));
    if(party==='maker'){
     await peerPrepared;const id=await watcher.queueLocalTerminalControl(abort);outcomes.makerPublish=[await publisher.publishTerminalControl(id,'01'.padStart(64,'0'),urls[0]),await publisher.publishTerminalControl(id,'01'.padStart(64,'0'),urls[1],{republish:true})];abortSent();await acknowledged;
     snapshots.makerBefore=(await writer.read()).snapshot;outcomes.makerReceive=[];for(const url of urls)outcomes.makerReceive.push(await watcher.pollPrivateControl('15'.padStart(64,'0'),url,{timeout_ms:1500}));snapshots.makerFirst=(await writer.read()).snapshot;
    }else{
     peerReady();await aborted;outcomes.takerReceive=[];for(const url of urls)outcomes.takerReceive.push(await watcher.pollPrivateControl('16'.padStart(64,'0'),url,{timeout_ms:1500}));const id=await watcher.queueLocalTerminalControl(ack);outcomes.takerPublish=[await publisher.publishTerminalControl(id,'02'.padStart(64,'0'),urls[0]),await publisher.publishTerminalControl(id,'02'.padStart(64,'0'),urls[1],{republish:true})];ackSent();
    }
   }if(rounds===3)stop.abort();},stop.signal);snapshots[party]=(await writer.read()).snapshot;
  })));}finally{journals.maker.close();journals.taker.close();}
  const cold=await BrowserSwapJournal.open(names.maker,keys.maker,wasm);try{snapshots.cold=await cold.withWriter(async writer=>{
   const readers=Object.fromEntries(Object.entries(configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm,undefined,()=>context.now_utc)])),watcher=new BrowserSwapWatcher(writer,raw,actor,wasm,readers,{clock:()=>context.now_utc,interval_ms:1}),stop=new AbortController();let rounds=0;
   await watcher.run(status=>{if(!status.paused)throw Error('cold ACK resumed cooperation');if(++rounds===2)stop.abort();},stop.signal);return (await writer.read()).snapshot;
  });}finally{cold.close();}return {snapshots,outcomes};
 },data);
 for(const party of ['maker','taker']){expect(r.outcomes[party+'Publish'].map(x=>x.status)).toEqual(['accepted','accepted']);expect(r.outcomes[party+'Receive'].map(x=>x.changed)).toEqual([1,0]);expect(r.snapshots[party].runtime.watch.round).toBe('3');expect(r.snapshots[party].runtime.watch.paused).toBe(true);expect(r.snapshots[party].state.funding_released).toBe(false);expect(r.snapshots[party].state.secret_exposure_possible).toBe(false);}
 expect(r.snapshots.makerFirst.state).toEqual(r.snapshots.makerBefore.state);expect(r.snapshots.makerFirst.outbox).toEqual(r.snapshots.makerBefore.outbox);expect(r.snapshots.makerFirst.runtime.watch).toEqual(r.snapshots.makerBefore.runtime.watch);expect(r.snapshots.makerFirst.private_material.private_peer_abort_ack.abort_id).toBe(JSON.parse(data.abort).event_id);expect(r.snapshots.taker.private_material.private_peer_abort.inner_event_id).toBe(JSON.parse(data.abort).event_id);
 expect(r.snapshots.cold.runtime.watch.round).toBe('5');expect(r.snapshots.cold.private_material.private_peer_abort_ack).toEqual(r.snapshots.makerFirst.private_material.private_peer_abort_ack);expect(r.snapshots.cold.outbox).toEqual(r.snapshots.maker.outbox);expect(Object.keys(r.snapshots.maker.runtime.private_abort_ack_sources)).toHaveLength(2);
});

test('Chrome watcher stages local ABORT while retaining continuous observations and cold recovery duties',async({page})=>{
 await page.goto('/');const data=args('e1'.repeat(32)),own=data.readies.find(e=>e.author_pubkey===data.actor);
 data.abort=JSON.stringify(signRiskEvent(own,e=>{e.message_type='ABORT';e.created_at=data.context.now_utc;e.payload={trade_id:data.context.accept.payload.trade_id,agreement_id:data.context.accept.payload.agreement_id,phase:'NEGOTIATED',reason_code:'cancelled',known_transactions:[]};},1));
 const r=await page.evaluate(async({context,actor,readies,namespace,configs,abort})=>{
  const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal}=await import('/dist/journal.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js');
  const raw=JSON.stringify(context),native=new wasm.BrowserSwapState(raw,actor),meta=JSON.parse(native.snapshot()),key=new Uint8Array(32).fill(71);native.free();
  const j=await BrowserSwapJournal.create(namespace,key,{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:raw,local_author_pubkey:actor},runtime:{},outbox:[]},wasm);let staged;
  try{staged=await j.withWriter(async writer=>{
   const readers=Object.fromEntries(Object.entries(configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm,undefined,()=>context.now_utc)])),watcher=new BrowserSwapWatcher(writer,raw,actor,wasm,readers,{clock:()=>context.now_utc,interval_ms:1}),stop=new AbortController();let rounds=0,id,before,first;
   await watcher.run(async status=>{if(++rounds===1){await watcher.queueLocalReady(JSON.stringify(readies.find(e=>e.author_pubkey===actor)));before=(await writer.read()).snapshot;id=await watcher.queueLocalTerminalControl(abort);first=(await writer.read()).snapshot;}else if(!status.paused)throw Error('terminal watch resumed');if(rounds===3)stop.abort();},stop.signal);
   return {id,before,first,after:(await writer.read()).snapshot,rounds};
  });}finally{j.close();}
  const cold=await BrowserSwapJournal.open(namespace,key,wasm);try{staged.cold=await cold.withWriter(async writer=>{
   const readers=Object.fromEntries(Object.entries(configs).map(([n,c])=>[n,new BrowserChainBackend(c,wasm,undefined,()=>context.now_utc)])),watcher=new BrowserSwapWatcher(writer,raw,actor,wasm,readers,{clock:()=>context.now_utc,interval_ms:1}),stop=new AbortController();let rounds=0,denied=false;
   await watcher.run(async status=>{if(!status.paused)throw Error('cold terminal watch resumed');if(++rounds===1)try{await watcher.queueLocalTerminalControl(abort);}catch{denied=true;}if(rounds===2)stop.abort();},stop.signal);
   return {denied,rounds,snapshot:(await writer.read()).snapshot};
  });}finally{cold.close();}return staged;
 },data);
 expect(r.rounds).toBe(3);expect(r.id).toBe(JSON.parse(data.abort).event_id+':ABORT');expect(r.first.state).toEqual({...r.before.state,recovery_only:true});expect(r.first.runtime.watch.legs).toEqual(r.before.runtime.watch.legs);
 expect(r.after.runtime.watch.round).toBe('3');expect(r.after.runtime.watch.paused).toBe(true);expect(r.after.runtime.watch.legs.first.known_spends).toHaveLength(1);expect(r.after.runtime.watch.legs.second.known_outputs).toHaveLength(1);expect(r.after.outbox.at(-1).acknowledged).toBe(false);
 expect(r.cold.denied).toBe(true);expect(r.cold.rounds).toBe(2);expect(r.cold.snapshot.runtime.watch.round).toBe('5');expect(r.cold.snapshot.private_material.terminal_controls).toEqual(r.first.private_material.terminal_controls);expect(r.cold.snapshot.outbox).toEqual(r.after.outbox);
 expect(calls.filter(c=>c.q.op==='tip'&&c.name==='first').length).toBeGreaterThanOrEqual(5);expect(calls.filter(c=>c.q.op==='tip'&&c.name==='second').length).toBeGreaterThanOrEqual(5);
});

test('Chrome continuously watches both signed scripts before durable single READY and reload resumes observation only',async({page})=>{
  await page.goto('/');const data=args('c1'.repeat(32));
  const first=await page.evaluate(async({context,actor,readies,namespace,configs})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');
    const {BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal,BROWSER_JOURNAL_DB}=await import('/dist/journal.js');
    const raw=JSON.stringify(context),control=new wasm.BrowserSwapState(raw,actor),meta=JSON.parse(control.snapshot());control.free();
    const own=readies.find(e=>e.author_pubkey===actor),journal=await BrowserSwapJournal.create(namespace,new Uint8Array(32).fill(9),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:raw,local_author_pubkey:actor},runtime:{},outbox:[]});
    let rounds=0;const stop=new AbortController();
    try{return await journal.withWriter(async writer=>{
      const readers=Object.fromEntries(Object.entries(configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>context.now_utc)]));
      const watcher=new BrowserSwapWatcher(writer,raw,actor,wasm,readers,{interval_ms:1,clock:()=>context.now_utc});
      await watcher.run(async()=>{rounds++;if(rounds===1){const current=await writer.read();if(!current.snapshot.runtime.watch.legs.first.last||!current.snapshot.runtime.watch.legs.second.last)throw Error('missing durable watch');await watcher.queueLocalReady(JSON.stringify(own));}if(rounds===3)stop.abort();},stop.signal);
      const current=await writer.read();const sealed=await new Promise((resolve,reject)=>{const r=indexedDB.open(BROWSER_JOURNAL_DB);r.onerror=reject;r.onsuccess=()=>{const db=r.result,tx=db.transaction('journals');const read=tx.objectStore('journals').get(namespace);tx.oncomplete=()=>{db.close();resolve(read.result);};};});
      return {rounds,active:watcher.active,state:current.snapshot.state,watch:current.snapshot.runtime.watch,outbox:current.snapshot.outbox,encrypted:!JSON.stringify(sealed).includes(own.event_id)&&!JSON.stringify(sealed).includes('known_outputs')};
    });}finally{journal.close();}
  },data);
  expect(first.rounds).toBe(3);expect(first.active).toBe(false);expect(first.encrypted).toBe(true);expect(first.state.ready_sent).toBe(true);expect(first.state.peer_ready).toBe(false);
  expect(first.outbox).toHaveLength(1);expect(first.outbox[0].payload.inner_event_json).toBe(JSON.stringify(data.readies.find(e=>e.author_pubkey===data.actor)));
  expect(first.watch.legs.first.known_spends).toHaveLength(1);expect(first.watch.legs.second.known_outputs).toHaveLength(1);
  await page.reload();
  const reopened=await page.evaluate(async({context,actor,readies,namespace,configs})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');const {BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
    const journal=await BrowserSwapJournal.open(namespace,new Uint8Array(32).fill(9));let rounds=0,denied=false;const stop=new AbortController();
    try{return await journal.withWriter(async writer=>{
      const readers=Object.fromEntries(Object.entries(configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>context.now_utc)]));
      const watcher=new BrowserSwapWatcher(writer,JSON.stringify(context),actor,wasm,readers,{interval_ms:1,clock:()=>context.now_utc});
      await watcher.run(async status=>{rounds++;if(!status.paused)throw Error('automatic recovery activation');try{await watcher.recordPeerReady(JSON.stringify(readies.find(e=>e.author_pubkey!==actor)));}catch{denied=true;}if(rounds===2)stop.abort();},stop.signal);
      return {rounds,denied,snapshot:(await writer.read()).snapshot};
    });}finally{journal.close();}
  },data);
  expect(reopened.rounds).toBe(2);expect(reopened.denied).toBe(true);expect(reopened.snapshot.state.recovery_only).toBe(true);expect(reopened.snapshot.state.ready_sent).toBe(true);expect(reopened.snapshot.state.peer_ready).toBe(false);
  expect(reopened.snapshot.outbox).toEqual(first.outbox);expect(reopened.snapshot.runtime.watch.round).toBe('5');expect(reopened.snapshot.runtime.watch.legs.first.known_spends).toEqual(first.watch.legs.first.known_spends);
  expect(calls.every(c=>['tip','electrum_positions','electrum_script_history'].includes(c.q.op)&&!c.cookie&&!c.authorization&&!c.referer&&c.origin==='http://127.0.0.1:18080')).toBe(true);
});

test('Chrome persists read failure and rollback without losing candidates or stopping the other chain',async({page})=>{
  await page.exposeFunction('changeChain',mode=>{firstMode=mode;});await page.goto('/');
  const result=await page.evaluate(async({context,actor,readies,namespace,configs})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');const {BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
    const raw=JSON.stringify(context),control=new wasm.BrowserSwapState(raw,actor),meta=JSON.parse(control.snapshot());control.free();
    const journal=await BrowserSwapJournal.create(namespace,new Uint8Array(32).fill(9),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:raw,local_author_pubkey:actor},runtime:{},outbox:[]});
    let rounds=0,now=context.now_utc;const stop=new AbortController(),states=[];
    try{return await journal.withWriter(async writer=>{
      const readers=Object.fromEntries(Object.entries(configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>now)]));
      const watcher=new BrowserSwapWatcher(writer,raw,actor,wasm,readers,{interval_ms:1,clock:()=>now});
      await watcher.run(async status=>{rounds++;states.push({status,watch:(await writer.read()).snapshot.runtime.watch});
        if(rounds===1){await watcher.queueLocalReady(JSON.stringify(readies.find(e=>e.author_pubkey===actor)));await window.changeChain('broken');}
        if(rounds===2){await window.changeChain('rollback');now=String(BigInt(now)+1001n);}
        if(rounds===3)await window.changeChain('normal');
        if(rounds===4){await watcher.halt('ABORT');stop.abort();}
      },stop.signal);return {states,snapshot:(await writer.read()).snapshot};
    });}finally{journal.close();}
  },args('c2'.repeat(32)));
  expect(result.states).toHaveLength(4);expect(result.states[1].watch.legs.first.error).toBe('CHAIN_READ_FAILED');expect(result.states[1].watch.legs.second.error).toBeNull();
  expect(result.states[2].watch.legs.first.reorg_seen).toBe(true);expect(result.states[2].watch.legs.first.last.matches).toHaveLength(0);
  for(const state of result.states.slice(1)){expect(state.status.paused).toBe(true);expect(state.watch.legs.first.known_outputs).toHaveLength(1);expect(state.watch.legs.first.known_spends).toHaveLength(1);}
  expect(result.snapshot.outbox).toHaveLength(1);expect(result.snapshot.state.ready_sent).toBe(true);expect(result.snapshot.state.recovery_only).toBe(true);
  expect(result.snapshot.runtime.watch_pause_causes.map(x=>[x.reason,x.leg])).toEqual([['CHAIN_READ_FAILED','first'],['CHAIN_REORG','first'],['LOCAL_ABORT',null]]);
  expect(result.snapshot.runtime.watch_pause_causes[0].observed_at_utc).toBe(fixture.context.now_utc);
  expect(result.snapshot.runtime.watch_pause_causes[0].round).toBe('1');
});

test('two Chrome tabs serialize the whole watcher job and takeover retains historical READY without new actions',async({page,context:browser})=>{
  await page.goto('/');const data=args('c3'.repeat(32));
  await page.evaluate(async({context,actor,readies,namespace,configs})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');const {BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
    const raw=JSON.stringify(context),control=new wasm.BrowserSwapState(raw,actor),meta=JSON.parse(control.snapshot());control.free();
    const journal=await BrowserSwapJournal.create(namespace,new Uint8Array(32).fill(9),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:raw,local_author_pubkey:actor},runtime:{},outbox:[]});
    window.watchStop=new AbortController();window.watchRounds=0;
    window.watchJob=journal.withWriter(async writer=>{
      const readers=Object.fromEntries(Object.entries(configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>context.now_utc)]));
      const watcher=new BrowserSwapWatcher(writer,raw,actor,wasm,readers,{interval_ms:20,clock:()=>context.now_utc});
      await watcher.run(async()=>{window.watchRounds++;if(window.watchRounds===1)await watcher.queueLocalReady(JSON.stringify(readies.find(e=>e.author_pubkey===actor)));},window.watchStop.signal);
      return (await writer.read()).snapshot;
    }).finally(()=>journal.close());
  },data);
  await page.waitForFunction(()=>window.watchRounds>=2);
  const other=await browser.newPage();await other.goto('/');
  await other.evaluate(async({context,actor,namespace,configs})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');const {BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
    const journal=await BrowserSwapJournal.open(namespace,new Uint8Array(32).fill(9));window.contenderEntered=false;
    window.contenderJob=journal.withWriter(async writer=>{
      window.contenderEntered=true;const stop=new AbortController();let rounds=0;
      const readers=Object.fromEntries(Object.entries(configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>context.now_utc)]));
      const watcher=new BrowserSwapWatcher(writer,JSON.stringify(context),actor,wasm,readers,{interval_ms:1,clock:()=>context.now_utc});
      await watcher.run(status=>{if(!status.paused)throw Error('takeover activated');if(++rounds===2)stop.abort();},stop.signal);
      return (await writer.read()).snapshot;
    }).finally(()=>journal.close());
  },data);
  expect(await other.evaluate(()=>window.contenderEntered)).toBe(false);
  const owner=await page.evaluate(async()=>{window.watchStop.abort();return await window.watchJob;});
  const taken=await other.evaluate(async()=>await window.contenderJob);expect(taken.state.recovery_only).toBe(true);expect(taken.state.ready_sent).toBe(true);expect(taken.outbox).toEqual(owner.outbox);
  expect(BigInt(taken.runtime.watch.round)).toBe(BigInt(owner.runtime.watch.round)+2n);await other.close();
});

test('Chrome drains an entered READY across callback failure before ending native control and journal writer ownership',async({page})=>{
  await page.goto('/');
  const result=await page.evaluate(async({context,actor,readies,namespace,configs})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js');const {BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
    const raw=JSON.stringify(context),control=new wasm.BrowserSwapState(raw,actor),meta=JSON.parse(control.snapshot());control.free();
    const journal=await BrowserSwapJournal.create(namespace,new Uint8Array(32).fill(9),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:raw,local_author_pubkey:actor},runtime:{},outbox:[]});
    try{return await journal.withWriter(async writer=>{
      let held=false,release,pending,callbackFailed=false,concurrentDenied=false;
      const proxy={epoch:writer.epoch,read:async()=>{const current=await writer.read();if(held)await new Promise(resolve=>{release=resolve;});return current;},commit:(...args)=>writer.commit(...args)};
      const readers=Object.fromEntries(Object.entries(configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>context.now_utc)]));
      const watcher=new BrowserSwapWatcher(proxy,raw,actor,wasm,readers,{interval_ms:1,clock:()=>context.now_utc}),stop=new AbortController(),own=readies.find(e=>e.author_pubkey===actor);
      try{await watcher.run(async()=>{
        held=true;pending=watcher.queueLocalReady(JSON.stringify(own));pending.catch(()=>{});
        try{await watcher.recordPeerReady(JSON.stringify(readies.find(e=>e.author_pubkey!==actor)));}catch{concurrentDenied=true;}
        while(!release)await new Promise(resolve=>setTimeout(resolve,1));held=false;release();throw Error('callback stopped');
      },stop.signal);}catch(error){callbackFailed=String(error).includes('callback stopped');}
      const id=await pending,current=await writer.read();return {callbackFailed,concurrentDenied,id,active:watcher.active,state:current.snapshot.state,outbox:current.snapshot.outbox};
    });}finally{journal.close();}
  },args('c5'.repeat(32)));
  expect(result.callbackFailed).toBe(true);expect(result.concurrentDenied).toBe(true);expect(result.active).toBe(false);expect(result.state.ready_sent).toBe(true);expect(result.state.peer_ready).toBe(false);expect(result.outbox).toHaveLength(1);expect(result.id).toBe(result.outbox[0].action_id);
});
test('Chrome encrypts and freezes peer READY bytes before reload preserves an expired agreement in observation-only recovery',async({page})=>{
  await page.goto('/');const data=args('c6'.repeat(32));
  const before=await page.evaluate(async({context,actor,readies,namespace,configs})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal,BROWSER_JOURNAL_DB}=await import('/dist/journal.js');
    const raw=JSON.stringify(context),control=new wasm.BrowserSwapState(raw,actor),meta=JSON.parse(control.snapshot());control.free();
    const journal=await BrowserSwapJournal.create(namespace,new Uint8Array(32).fill(9),{trade_id:meta.trade_id,agreement_id:meta.agreement_id,state:meta.state,private_material:{signed_context_json:raw,local_author_pubkey:actor},runtime:{},outbox:[]});
    const own=readies.find(e=>e.author_pubkey===actor),peer=readies.find(e=>e.author_pubkey!==actor);let conflictDenied=false;
    try{return await journal.withWriter(async writer=>{
      const readers=Object.fromEntries(Object.entries(configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>context.now_utc)])),watcher=new BrowserSwapWatcher(writer,raw,actor,wasm,readers,{interval_ms:1,clock:()=>context.now_utc}),stop=new AbortController();
      await watcher.run(async()=>{
        await watcher.recordPeerReady(JSON.stringify(peer));await watcher.recordPeerReady(JSON.stringify(peer));
        try{await watcher.recordPeerReady(JSON.stringify(peer,null,2));}catch{conflictDenied=true;}
        await watcher.queueLocalReady(JSON.stringify(own));stop.abort();
      },stop.signal);
      const current=await writer.read(),sealed=await new Promise((resolve,reject)=>{const r=indexedDB.open(BROWSER_JOURNAL_DB);r.onerror=reject;r.onsuccess=()=>{const db=r.result,tx=db.transaction('journals'),get=tx.objectStore('journals').get(namespace);tx.oncomplete=()=>{db.close();resolve(get.result);};};});
      return {snapshot:current.snapshot,conflictDenied,encrypted:!JSON.stringify(sealed).includes(peer.event_id)&&!JSON.stringify(sealed).includes('peer_ready_json')};
    });}finally{journal.close();}
  },data);
  expect(before.conflictDenied).toBe(true);expect(before.encrypted).toBe(true);expect(before.snapshot.state.peer_ready).toBe(true);expect(before.snapshot.state.funding_released).toBe(false);expect(before.snapshot.runtime.peer_ready_json).toBe(JSON.stringify(data.readies.find(e=>e.author_pubkey!==data.actor)));
  await page.reload();
  const after=await page.evaluate(async({context,actor,readies,namespace,configs})=>{
    const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserChainBackend}=await import('/dist/chain-backend.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserSwapJournal}=await import('/dist/journal.js');
    const journal=await BrowserSwapJournal.open(namespace,new Uint8Array(32).fill(9)),peer=readies.find(e=>e.author_pubkey!==actor),now=String(BigInt(peer.expires_at)+1n);let denied=false;
    try{return await journal.withWriter(async writer=>{
      const readers=Object.fromEntries(Object.entries(configs).map(([name,config])=>[name,new BrowserChainBackend(config,wasm,undefined,()=>now)])),watcher=new BrowserSwapWatcher(writer,JSON.stringify(context),actor,wasm,readers,{interval_ms:1,clock:()=>now}),stop=new AbortController();
      await watcher.run(async()=>{try{await watcher.recordPeerReady(JSON.stringify(peer));}catch{denied=true;}stop.abort();},stop.signal);
      return {denied,snapshot:(await writer.read()).snapshot};
    });}finally{journal.close();}
  },data);
  expect(after.denied).toBe(true);expect(after.snapshot.state.recovery_only).toBe(true);expect(after.snapshot.state.peer_ready).toBe(true);expect(after.snapshot.state.funding_released).toBe(false);expect(after.snapshot.runtime.peer_ready_json).toBe(before.snapshot.runtime.peer_ready_json);expect(after.snapshot.outbox).toEqual(before.snapshot.outbox);
});
