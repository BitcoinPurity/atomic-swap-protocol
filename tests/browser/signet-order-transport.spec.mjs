import {test,expect} from '@playwright/test';
import {signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';

function proposal(side,initiator){
  const anchor=Math.floor(Date.now()/1000)-1,r=signetFundingFixture(true,side,initiator==='taker',anchor),t=r.context.accept.payload.settlement;
  return {order:{side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:String(anchor+600)},
    take:{observed_revision:'0',fill_amount:'100000000',expires_at:String(anchor+300),constraints:r.context.take.payload.constraints},
    accept:{expires_at:String(anchor+300),reservation_deadline:r.context.accept.payload.reservation_deadline,
      first_locktime:t.first.refund_locktime,second_locktime:t.second.refund_locktime,...t.deadlines}};
}

for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`Signet transport ${side}/${initiator} discovers one public order and privately negotiates across two relays`,async({page,browser})=>{
  const input=proposal(side,initiator);await loadTradingPage(page);
  const result=await page.evaluate(async({input,initiator})=>{
    const [{BrowserSignetWallet:Wallet},wasm,{BrowserOrderDiscovery:Discovery}]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/dist/order-discovery.js'),
    ]);await wasm.default();
    if(typeof Wallet.prototype.sendTakerTake!=='function')throw Error('missing Signet order transport');
    const key=new Uint8Array(32).fill(51),maker=await Wallet.create(key,wasm),taker=await Wallet.create(key,wasm);
    const parent='a1'.repeat(32),tn='b1'.repeat(32),child='a2'.repeat(32),relays=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'];
    const discovery=Discovery.signet(relays,wasm),approvals=[];
    const approve=(r,s)=>{if(s.aborted||r.funds_authorized!==false||r.broadcast_authorized!==false||!Object.isFrozen(r))throw Error('bad transport grant');approvals.push(r.operation);return true;};
    const until=async check=>{for(let n=0;n<200;n++){if(check())return;await new Promise(r=>setTimeout(r,10));}throw Error('discovery not ready');};
    try{
      const order=await maker.stageMakerOrder(parent,initiator==='maker'?'Initiator':'Participant',input.order,()=>true);
      discovery.start();await until(()=>discovery.sources().every(s=>s.state==='ready'));
      const published=await maker.publishMakerOrder(parent,relays,approve);
      await until(()=>discovery.orders().some(r=>r.order_id===order.event_id&&r.sources.length===2));
      const selected=discovery.select(order.event_id);if(discovery.orders().filter(r=>r.order_id===order.event_id).length!==1)throw Error('duplicate public order');
      const take=await taker.stageTakerTake(tn,selected.order_json,selected.controls_json,input.take,()=>true);
      const sentTake=await taker.sendTakerTake(tn,relays,approve);
      for(const relay of relays)await maker.receiveMakerTakes(parent,relay);
      const inbox=await maker.getNegotiationInbox('maker',parent);
      if(inbox.messages.length!==1||inbox.messages[0].observations.length!==2||inbox.messages[0].inner_event_json!==take.event_json)throw Error('wrong TAKE inbox');
      if(JSON.parse((await maker.getMakerLedger(parent)).ledger_json).reserved_amount!=='0')throw Error('intake reserved inventory');
      const repeated=await maker.receiveMakerTakes(parent,relays[0]);if(repeated.changed!==0)throw Error('replayed source changed inbox');
      const accept=await maker.stageMakerAccept(parent,child,inbox.messages[0].inner_event_json,input.accept,()=>true);
      const sentAccept=await maker.sendMakerAccept(child,relays,approve);
      for(const relay of relays)await taker.receiveTakerReplies(tn,relay);
      const replies=await taker.getNegotiationInbox('taker',tn);
      if(replies.messages.length!==1||replies.messages[0].observations.length!==2||replies.conflict||
          (await taker.getTakerTake(tn)).binding!==null)throw Error('reply auto-bound or missing');
      await taker.bindTakerAccept(tn,replies.messages[0].inner_event_json,()=>true);
      const again=await taker.sendTakerTake(tn,relays,()=>{throw Error('already accepted relay prompted');});
      const histories={order:await maker.getOrderDeliveries('order',parent),take:await taker.getOrderDeliveries('take',tn),
        accept:await maker.getOrderDeliveries('accept',child)};
      for(const list of Object.values(histories))if(list.length!==2||list.some(row=>row.status!=='accepted'||!row.ack_json))throw Error('unverified delivery history');
      return {parent,tn,child,published,sentTake,sentAccept,again,approvals,inbox,replies,histories,
        packets:{maker:await maker.exportRecoveryBackup(new Uint8Array(32).fill(52)),taker:await taker.exportRecoveryBackup(new Uint8Array(32).fill(52))}};
    }finally{discovery.close();maker.close();taker.close();}
  },{input,initiator});
  expect(result.approvals).toEqual(['PUBLISH_SIGNET_ORDER','SEND_SIGNET_TAKE','SEND_SIGNET_ACCEPT']);
  for(const row of [result.published,result.sentTake,result.sentAccept,result.again])expect(row.accepted).toBe(2);
  const clean=await browser.newContext();
  try{
    const target=await clean.newPage();await loadTradingPage(target);
    const recovered=await target.evaluate(async r=>{
      const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
      const maker=await Wallet.restoreRecoveryBackup(r.packets.maker,new Uint8Array(32).fill(52),new Uint8Array(32).fill(53),wasm);
      const taker=await Wallet.restoreRecoveryBackup(r.packets.taker,new Uint8Array(32).fill(52),new Uint8Array(32).fill(53),wasm);
      try{
        const histories={order:await maker.getOrderDeliveries('order',r.parent),take:await taker.getOrderDeliveries('take',r.tn),accept:await maker.getOrderDeliveries('accept',r.child)};
        const inbox=await maker.getNegotiationInbox('maker',r.parent),replies=await taker.getNegotiationInbox('taker',r.tn);
        const stopped=await Promise.all([
          maker.publishMakerOrder(r.parent,[],()=>true),taker.sendTakerTake(r.tn,[],()=>true),maker.sendMakerAccept(r.child,[],()=>true),
          maker.receiveMakerTakes(r.parent,'ws://127.0.0.1:18877/ws'),taker.receiveTakerReplies(r.tn,'ws://127.0.0.1:18877/ws'),
        ].map(p=>p.then(()=>false,e=>/read-only recovery/.test(String(e)))));
        return {histories,inbox,replies,stopped};
      }finally{maker.close();taker.close();}
    },result);
    expect(recovered).toEqual({histories:result.histories,inbox:result.inbox,replies:result.replies,stopped:[true,true,true,true,true]});
  }finally{await clean.close();}
});

test('Signet transport rejects independent sending approval without publishing a frame',async({page})=>{
  const input=proposal('SELL','maker');await loadTradingPage(page);
  const result=await page.evaluate(async input=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
    if(typeof Wallet.prototype.publishMakerOrder!=='function')throw Error('missing Signet order transport');
    const wallet=await Wallet.create(new Uint8Array(32).fill(61),wasm),native=WebSocket;let opened=0;
    globalThis.WebSocket=class extends native{constructor(...args){opened++;super(...args);}};
    try{
      await wallet.stageMakerOrder('a1'.repeat(32),'Initiator',input.order,()=>true);
      const out=await wallet.publishMakerOrder('a1'.repeat(32),['ws://127.0.0.1:18877/ws'],()=>false);
      return {declined:out===null,opened,history:(await wallet.getOrderDeliveries('order','a1'.repeat(32))).length};
    }finally{wallet.close();globalThis.WebSocket=native;}
  },input);
  expect(result).toEqual({declined:true,opened:0,history:0});
});

test('Signet unknown TAKE delivery commits before disclosure and requires explicit same-frame retry',async({page})=>{
  const input=proposal('SELL','maker');await loadTradingPage(page);
  const result=await page.evaluate(async input=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
    const key=new Uint8Array(32).fill(64),maker=await Wallet.create(key,wasm);let taker=await Wallet.create(key,wasm);
    const native=WebSocket,handler=Object.getOwnPropertyDescriptor(native.prototype,'onmessage'),add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;
    const committed=new Set(),frames=[],observed=[],pending=new WeakMap(),complete=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'oncomplete');let drop=true,prompts=0;
    Object.defineProperty(IDBTransaction.prototype,'oncomplete',{...complete,set(fn){complete.set.call(this,fn?function(event){
      for(const slot of pending.get(this)??[])committed.add(slot);return fn.call(this,event);
    }:null);}});
    for(const [method,fn]of[['add',add],['put',put]])IDBObjectStore.prototype[method]=function(value,slot){
      if(typeof slot==='string'&&slot.startsWith('order-')){
        if(this.transaction.durability!=='strict'||!(value.ciphertext instanceof ArrayBuffer))throw Error('unprotected transport');
        const slots=pending.get(this.transaction)??[];slots.push(slot);pending.set(this.transaction,slots);
      }return fn.call(this,value,slot);
    };
    globalThis.WebSocket=class extends native{
      constructor(...args){super(...args);Object.defineProperty(this,'onmessage',{get:()=>handler.get.call(this),set:fn=>handler.set.call(this,fn?m=>{
        if(drop&&JSON.parse(m.data)[0]==='OK')return;fn(m);
      }:null)});}
      send(raw){const f=JSON.parse(raw);if(f[0]==='EVENT'){
        const attempts=[...committed].filter(k=>k.startsWith('order-attempt/'+taker.id+'/')).length;observed.push({committed:attempts>frames.length,count:committed.size,attempts});
        if(attempts<=frames.length)throw Error('disclosure before intent');frames.push(JSON.parse(f[1].content));
      }return super.send(raw);}
    };
    try{
      const parent='a1'.repeat(32),tn='b1'.repeat(32),relay='ws://127.0.0.1:18877/ws';
      const order=await maker.stageMakerOrder(parent,'Initiator',input.order,()=>true);
      await taker.stageTakerTake(tn,order.event_json,'[]',input.take,()=>true);
      const first=await taker.sendTakerTake(tn,[relay],()=>{prompts++;return true;});
      const before=await taker.getOrderDeliveries('take',tn);taker.close();taker=await Wallet.open(taker.id,key,wasm);
      const cold=await taker.getOrderDeliveries('take',tn);drop=false;
      const retry=await taker.sendTakerTake(tn,[relay],()=>{prompts++;return true;});
      const after=await taker.getOrderDeliveries('take',tn);
      const intake=await maker.receiveMakerTakes(parent,relay);const inbox=await maker.getNegotiationInbox('maker',parent);
      if(!inbox.messages.length)throw Error('empty retry inbox '+JSON.stringify({first,retry,intake,before:before.map(r=>r.status),after:after.map(r=>r.status),frames:frames.length,observed}));
      return {first:first.accepted,retry:retry.accepted,cold:JSON.stringify(before)===JSON.stringify(cold),
        before:before.map(r=>r.status),after:after.map(r=>r.status).sort(),same:JSON.stringify(frames[0])===JSON.stringify(frames[1]),
        frames:frames.length,prompts,candidates:inbox.messages.length,observations:inbox.messages[0].observations.length};
    }finally{maker.close();taker.close();globalThis.WebSocket=native;IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;Object.defineProperty(IDBTransaction.prototype,'oncomplete',complete);}
  },input);
  expect(result).toEqual({first:0,retry:1,cold:true,before:['unknown'],after:['accepted','unknown'],same:true,frames:2,prompts:2,candidates:1,observations:1});
});

test('Signet transport storage failures preserve unknown history and never disclose before strict intent',async({page})=>{
  const input=proposal('SELL','maker');await loadTradingPage(page);
  const result=await page.evaluate(async input=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
    const wallet=await Wallet.create(new Uint8Array(32).fill(65),wasm),native=WebSocket,add=IDBObjectStore.prototype.add;
    let phase='intent',sent=0;
    IDBObjectStore.prototype.add=function(value,slot){if(typeof slot==='string'&&slot.startsWith(phase==='intent'?'order-attempt/':'order-result/'))throw Error('injected transport storage failure');return add.call(this,value,slot);};
    globalThis.WebSocket=class extends native{send(raw){if(JSON.parse(raw)[0]==='EVENT')sent++;return super.send(raw);}};
    try{
      const nonce='a1'.repeat(32);await wallet.stageMakerOrder(nonce,'Initiator',input.order,()=>true);
      const failBefore=await wallet.publishMakerOrder(nonce,['ws://127.0.0.1:18877/ws'],()=>true).then(()=>false,()=>true);
      const first={sent,history:(await wallet.getOrderDeliveries('order',nonce)).length};phase='result';
      const failAfter=await wallet.publishMakerOrder(nonce,['ws://127.0.0.1:18877/ws'],()=>true).then(()=>false,()=>true);
      return {failBefore,first,failAfter,sent,history:(await wallet.getOrderDeliveries('order',nonce)).map(r=>({status:r.status,ack:r.ack_json}))};
    }finally{wallet.close();IDBObjectStore.prototype.add=add;globalThis.WebSocket=native;}
  },input);
  expect(result).toEqual({failBefore:true,first:{sent:0,history:0},failAfter:true,sent:1,history:[{status:'unknown',ack:null}]});
});

for (const missing of ['attempt', 'outbox']) {
  test(`Signet TAKE cannot resend with a missing transport ${missing} after recovery`, async ({page, browser}) => {
    const input = proposal('SELL','maker');
    await loadTradingPage(page);
    const source = await page.evaluate(async ({input, missing}) => {
      const [{BrowserSignetWallet:Wallet},wasm] = await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
      await wasm.default();
      const key = new Uint8Array(32).fill(64), backup = new Uint8Array(32).fill(65);
      const maker = await Wallet.create(key,wasm);
      let taker = await Wallet.create(key,wasm);
      const tn = 'b1'.repeat(32), sibling = 'b2'.repeat(32), relay = 'ws://127.0.0.1:18877/ws', id = taker.id;
      const db = await new Promise((resolve,reject) => {
        const request = indexedDB.open('purity-signet-wallet-v1');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const rows = () => new Promise((resolve,reject) => {
        const tx = db.transaction('funding','readonly'), store = tx.objectStore('funding');
        const keys = store.getAllKeys(), values = store.getAll();
        tx.oncomplete = () => resolve(keys.result.map((slot,i) => [slot,values.result[i]]).filter(([slot]) => slot.split('/')[1] === id));
        tx.onabort = () => reject(tx.error);
      });
      const change = (slot,value) => new Promise((resolve,reject) => {
        const tx = db.transaction('funding','readwrite',{durability:'strict'}), store = tx.objectStore('funding');
        if (value === undefined) store.delete(slot); else store.put(value,slot);
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
      const snapshot = async () => JSON.stringify((await rows()).map(([slot,row]) => [slot,row === true ? true : [row.iv,Array.from(new Uint8Array(row.ciphertext))]]));
      const read = (route,nonce) => taker.getOrderDeliveries(route,nonce).then(value => ({value}),() => ({rejected:true}));
      try {
        const order = await maker.stageMakerOrder('a1'.repeat(32),'Initiator',input.order,() => true);
        await taker.stageTakerTake(tn,order.event_json,'[]',input.take,() => true);
        await taker.stageMakerOrder(sibling,'Initiator',input.order,() => true);
        const sent = await taker.sendTakerTake(tn,[relay],() => true);
        const original = await taker.getOrderDeliveries('take',tn);
        const entries = await rows();
        const result = entries.find(([slot]) => slot === `order-result/${id}/${original[0].attempt_id}`);
        const parent = entries.find(([slot]) => slot.startsWith(`order-${missing}/${id}/`));
        await change(result[0]);
        const unknown = (await taker.getOrderDeliveries('take',tn)).map(row => [row.attempt_id,row.status,row.ack_json]);
        await change(...result);
        await change(parent[0]);
        const orphan = await taker.exportRecoveryBackup(backup);
        let seals = 0, approvals = 0;
        taker.close();
        taker = await Wallet.open(id,key,{...wasm,seal_signet_order_message(...args) { seals++; return wasm.seal_signet_order_message(...args); }});
        const before = await snapshot();
        const history = await read('take',tn), siblingHistory = await read('order',sibling);
        const rejected = await taker.sendTakerTake(tn,[relay],() => { approvals++; return true; }).then(() => false,() => true);
        const unchanged = before === await snapshot();
        await change(...parent);
        const restored = await taker.getOrderDeliveries('take',tn);
        const valid = await taker.exportRecoveryBackup(backup);
        return {sent,original,unknown,history,siblingHistory,rejected,unchanged,seals,approvals,restored,valid,orphan,tn};
      } finally { db.close(); maker.close(); taker.close(); }
    },{input,missing});
    expect(source.sent.accepted).toBe(1);
    expect(source.original).toHaveLength(1);
    expect(source.unknown).toEqual([[source.original[0].attempt_id,'unknown',null]]);
    expect(source).toMatchObject({history:{rejected:true},siblingHistory:missing === 'attempt' ? {rejected:true} : {value:[]},
      rejected:true,unchanged:true,seals:0,approvals:0,restored:source.original});
    for (const orphan of [true,false]) {
      const context = await browser.newContext();
      try {
        const target = await context.newPage();
        await loadTradingPage(target);
        const history = await target.evaluate(async ({packet,tn}) => {
          const [{BrowserSignetWallet:Wallet},wasm] = await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
          await wasm.default();
          const wallet = await Wallet.restoreRecoveryBackup(packet,new Uint8Array(32).fill(65),new Uint8Array(32).fill(66),wasm);
          try {
            const history = await wallet.getOrderDeliveries('take',tn).then(value => ({value}),() => ({rejected:true}));
            return {readonly:wallet.recoveryOnly,history};
          } finally { wallet.close(); }
        },{packet:orphan ? source.orphan : source.valid,tn:source.tn});
        expect(history).toEqual({readonly:true,history:orphan ? {rejected:true} : {value:source.original}});
      } finally { await context.close(); }
    }
  });
}

for (const retained of ['outbox', 'attempt', 'result']) {
  test(`Signet TAKE cannot reuse a lost session with retained transport ${retained}`, async ({page}) => {
    await loadTradingPage(page);
    const result = await page.evaluate(async ({input,retained}) => {
      const [{BrowserSignetWallet:Wallet},wasm] = await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
      await wasm.default();
      const key = new Uint8Array(32).fill(67), nonce = 'c1'.repeat(32), fresh = 'c2'.repeat(32);
      const maker = await Wallet.create(key,wasm);
      let taker = await Wallet.create(key,wasm);
      const id = taker.id;
      const db = await new Promise((resolve,reject) => {
        const request = indexedDB.open('purity-signet-wallet-v1');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const rows = () => new Promise((resolve,reject) => {
        const tx = db.transaction('funding','readonly'), store = tx.objectStore('funding');
        const keys = store.getAllKeys(), values = store.getAll();
        tx.oncomplete = () => resolve(keys.result.map((slot,i) => [slot,values.result[i]]).filter(([slot]) => slot.split('/')[1] === id));
        tx.onabort = () => reject(tx.error);
      });
      const snapshot = async () => JSON.stringify((await rows()).map(([slot,row]) => [slot,row === true ? true : [row.iv,Array.from(new Uint8Array(row.ciphertext))]]));
      try {
        const first = await maker.stageMakerOrder('c3'.repeat(32),'Initiator',input.order,() => true);
        const second = await maker.stageMakerOrder('c4'.repeat(32),'Initiator',input.order,() => true);
        await taker.stageTakerTake(nonce,first.event_json,'[]',input.take,() => true);
        const sent = await taker.sendTakerTake(nonce,['ws://127.0.0.1:18877/ws'],() => retained !== 'outbox');
        const transport = new Set(['order-outbox','order-attempt','order-result']);
        const entries = (await rows()).filter(([slot]) => {
          const [kind,,session] = slot.split('/');
          return transport.has(kind) || session === nonce;
        });
        await new Promise((resolve,reject) => {
          const tx = db.transaction('funding','readwrite',{durability:'strict'}), store = tx.objectStore('funding');
          for (const [slot] of entries) if (!slot.startsWith('order-' + retained + '/')) store.delete(slot);
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error);
        });
        let prepares = 0, signatures = 0, approvals = 0;
        taker.close();
        taker = await Wallet.open(id,key,{...wasm,
          prepare_signet_take(...args) { prepares++; return wasm.prepare_signet_take(...args); },
          sign_signet_take(...args) { signatures++; return wasm.sign_signet_take(...args); }});
        const before = await snapshot();
        const retry = await taker.stageTakerTake(nonce,second.event_json,'[]',input.take,() => {
          approvals++; return true;
        }).then(() => 'signed', error => error.message);
        const afterRetry = {prepares,signatures,approvals,unchanged:before === await snapshot()};
        const freshAttempt = await taker.stageTakerTake(fresh,second.event_json,'[]',input.take,() => {
          approvals++; return false;
        }).then(() => 'signed', error => error.message);
        return {retry,freshAttempt,afterRetry,afterFresh:{prepares,signatures,approvals,unchanged:before === await snapshot()},
          distinct:first.event_id !== second.event_id, acknowledged:sent?.accepted ?? 0,
          originals:entries.map(([slot]) => slot.split('/')[0]).sort()};
      } finally { db.close(); maker.close(); taker.close(); }
    },{input:proposal('SELL','maker'),retained});
    expect(result.distinct).toBe(true);
    expect(result.acknowledged).toBe(retained === 'outbox' ? 0 : 1);
    expect(result.originals).toEqual(retained === 'outbox' ? ['intent-capacity','order-outbox','signet-take'] :
      ['intent-capacity','order-attempt','order-outbox','order-result','signet-take']);
    expect(result.retry).toBe(retained === 'result' ? 'Signet order transport result requires its original attempt' : 'Signet session nonce already in use');
    expect(result.afterRetry).toEqual({prepares:0,signatures:0,approvals:0,unchanged:true});
    expect(result.freshAttempt).toBe(retained === 'result' ? 'Signet order transport result requires its original attempt' : 'Signet TAKE signature declined');
    const expected = retained === 'result' ? 0 : 1;
    expect(result.afterFresh).toEqual({prepares:expected,signatures:0,approvals:expected,unchanged:true});
  });
}

for (const kind of ['maker', 'taker']) {
  test(`Signet ${kind} mailbox reserves a lost session nonce after cold reopen`, async ({page}) => {
    await loadTradingPage(page);
    const result = await page.evaluate(async ({kind,input}) => {
      const [{BrowserSignetWallet:Wallet},wasm] = await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);
      await wasm.default();
      const key = new Uint8Array(32).fill(69), mn = 'd1'.repeat(32), tn = 'd2'.repeat(32), fresh = 'd3'.repeat(32);
      const maker = await Wallet.create(key,wasm), taker = await Wallet.create(key,wasm);
      const local = kind === 'maker' ? maker : taker, nonce = kind === 'maker' ? mn : tn;
      const relay = 'ws://127.0.0.1:18877/ws';
      const db = await new Promise((resolve,reject) => {
        const request = indexedDB.open('purity-signet-wallet-v1');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const rows = () => new Promise((resolve,reject) => {
        const tx = db.transaction('funding','readonly'), store = tx.objectStore('funding');
        const keys = store.getAllKeys(), values = store.getAll();
        tx.oncomplete = () => resolve(keys.result.map((slot,i) => [slot,values.result[i]]).filter(([slot]) => slot.split('/')[1] === local.id));
        tx.onabort = () => reject(tx.error);
      });
      const snapshot = async () => JSON.stringify((await rows()).map(([slot,row]) =>
        [slot,row === true ? true : [row.iv,Array.from(new Uint8Array(row.ciphertext))]]));
      let reopened;
      try {
        const order = await maker.stageMakerOrder(mn,'Initiator',input.order,() => true);
        const take = await taker.stageTakerTake(tn,order.event_json,'[]',input.take,() => true);
        let inner;
        if (kind === 'maker') {
          await taker.sendTakerTake(tn,[relay],() => true);
          await maker.receiveMakerTakes(mn,relay);
          inner = take.event_json;
        } else {
          const child = 'd4'.repeat(32);
          const accept = await maker.stageMakerAccept(mn,child,take.event_json,input.accept,() => true);
          await maker.sendMakerAccept(child,[relay],() => true);
          await taker.receiveTakerReplies(tn,relay);
          inner = accept.event_json;
        }
        const original = await local.getNegotiationInbox(kind,nonce);
        const source = (await rows()).filter(([slot]) => slot.endsWith('/' + nonce));
        await new Promise((resolve,reject) => {
          const tx = db.transaction('funding','readwrite',{durability:'strict'}), store = tx.objectStore('funding');
          for (const [slot] of source) store.delete(slot);
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error);
        });
        const retained = (await rows()).map(([slot]) => slot.split('/')[0]).sort();
        local.close();
        let signatures = 0, approvals = 0;
        reopened = await Wallet.open(local.id,key,{...wasm,
          sign_signet_maker_order(...args) { signatures++; return wasm.sign_signet_maker_order(...args); }});
        const before = await snapshot(), changedDraft = {...input.order,price:{N:'200000',D:'1'}};
        const retry = await reopened.stageMakerOrder(nonce,'Participant',changedDraft,() => {
          approvals++; return true;
        }).then(() => 'signed', error => error.message);
        const unchanged = before === await snapshot();
        const freshAttempt = await reopened.stageMakerOrder(fresh,'Participant',changedDraft,() => {
          approvals++; return false;
        }).then(() => 'signed', error => error.message);
        const freshUnchanged = before === await snapshot();
        await new Promise((resolve,reject) => {
          const tx = db.transaction('funding','readwrite',{durability:'strict'}), store = tx.objectStore('funding');
          for (const [slot,value] of source) store.put(value,slot);
          tx.oncomplete = resolve;
          tx.onabort = () => reject(tx.error);
        });
        const restored = await reopened.getNegotiationInbox(kind,nonce);
        return {retry,unchanged,freshAttempt,freshUnchanged,signatures,approvals,retained,
          removed:source.map(([slot]) => slot.split('/')[0]).sort(),
          authenticated:original.messages.length === 1 && original.messages[0].inner_event_json === inner,
          restored:JSON.stringify(restored) === JSON.stringify(original)};
      } finally { reopened?.close(); db.close(); maker.close(); taker.close(); }
    },{kind,input:proposal('SELL','maker')});
    expect(result.authenticated).toBe(true);
    expect(result.removed).toEqual(['intent-capacity',kind === 'maker' ? 'maker-order' : 'signet-take']);
    expect(result.retained.filter(prefix => prefix.startsWith('order-'))).toEqual(['order-inbox']);
    expect(result.retry).toBe('Signet session nonce already in use');
    expect(result).toMatchObject({unchanged:true,freshAttempt:'Signet ORDER signature declined',freshUnchanged:true,signatures:0,approvals:1,restored:true});
  });
}

test('Signet independent send approval rejects changed source and cancellation before PUBLISH',async({page})=>{
  const input=proposal('BUY','taker');await loadTradingPage(page);
  const result=await page.evaluate(async input=>{
    const [{BrowserSignetWallet:Wallet},wasm]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await wasm.default();
    const wallet=await Wallet.create(new Uint8Array(32).fill(66),wasm),native=WebSocket;let sent=0,db;
    globalThis.WebSocket=class extends native{send(raw){if(JSON.parse(raw)[0]==='EVENT')sent++;return super.send(raw);}};
    try{
      const nonce='a1'.repeat(32),slot='maker-order/'+wallet.id+'/'+nonce;
      await wallet.stageMakerOrder(nonce,'Participant',input.order,()=>true);
      db=await new Promise((resolve,reject)=>{const r=indexedDB.open('purity-signet-wallet-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
      let original;
      const changed=await wallet.publishMakerOrder(nonce,['ws://127.0.0.1:18877/ws'],async()=>{
        await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'}),s=tx.objectStore('funding'),r=s.get(slot);
          r.onsuccess=()=>{original=r.result;s.delete(slot);};tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});return true;
      }).then(()=>false,e=>/source changed/.test(String(e)));
      await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'});tx.objectStore('funding').put(original,slot);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
      const stop=new AbortController();let offered=false;
      const pending=wallet.publishMakerOrder(nonce,['ws://127.0.0.1:18877/ws'],()=>{offered=true;return new Promise(()=>{});},stop.signal);
      for(let n=0;n<200&&!offered;n++)await new Promise(r=>setTimeout(r,5));if(!offered)throw Error('approval never offered');
      stop.abort();const cancelled=await pending.then(()=>false,()=>true);
      const history=await wallet.getOrderDeliveries('order',nonce);
      return {changed,cancelled,sent,history:history.length};
    }finally{wallet.close();db?.close();globalThis.WebSocket=native;}
  },input);
  expect(result).toEqual({changed:true,cancelled:true,sent:0,history:0});
});

for(const bindFirst of [false,true])test(`Signet authenticated conflicting replies preserve ${bindFirst?'existing binding':'unbound TAKE'} without choosing a winner`,async({page})=>{
  test.setTimeout(60_000);
  const input=proposal('SELL','maker');await loadTradingPage(page);
  const result=await page.evaluate(async({input,bindFirst})=>{
    const [{BrowserSignetWallet:Wallet},wasm,{sendMakerOrder}]=await Promise.all([
      import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/dist/wallet-maker.js'),
    ]);await wasm.default();let seed;
    const verifier={...wasm,sign_signet_accept(...args){seed=args[0].slice();return wasm.sign_signet_accept(...args);}};
    const key=new Uint8Array(32).fill(67),maker=await Wallet.create(key,verifier),taker=await Wallet.create(key,wasm);
    try{
      const parent='a1'.repeat(32),tn='b1'.repeat(32),relay='ws://127.0.0.1:18877/ws';
      const order=await maker.stageMakerOrder(parent,'Initiator',input.order,()=>true),ledger=await maker.getMakerLedger(parent);
      const take=await taker.stageTakerTake(tn,order.event_json,'[]',input.take,()=>true);
      const accept=await maker.stageMakerAccept(parent,'a2'.repeat(32),take.event_json,input.accept,()=>true);
      await maker.sendMakerAccept('a2'.repeat(32),[relay],()=>true);await taker.receiveTakerReplies(tn,relay,{timeout_ms:4000});
      if(bindFirst)await taker.bindTakerAccept(tn,accept.event_json,()=>true);const bound=await taker.getTakerTake(tn);
      const alternate=wasm.sign_signet_accept(seed,parent,'a3'.repeat(32),ledger.ledger_json,take.event_json,JSON.stringify(input.accept),
        JSON.stringify({nonce:'91'.repeat(32),aux:'92'.repeat(32)}),JSON.parse(accept.event_json).created_at);
      const context=JSON.stringify({order_json:order.event_json,take_json:take.event_json,local_author_pubkey:JSON.parse(order.event_json).author_pubkey,
        asset_limits_json:JSON.stringify(JSON.parse(wasm.public_signet_market_profile()).asset_limits)});
      const outer=wasm.seal_signet_order_message(seed,parent,context,alternate,new Uint8Array(96).fill(71),String(Math.floor(Date.now()/1000)));
      await sendMakerOrder(outer,relay,'c1'.repeat(32),wasm,async()=>{},()=>{},new AbortController().signal);
      await taker.receiveTakerReplies(tn,relay,{timeout_ms:4000});const inbox=await taker.getNegotiationInbox('taker',tn);
      let prompts=0;const blocked=await taker.bindTakerAccept(tn,alternate,()=>{prompts++;return true;}).then(()=>false,()=>true);
      return {candidates:inbox.messages.length,conflict:inbox.conflict,blocked,prompts,unchanged:JSON.stringify(bound)===JSON.stringify(await taker.getTakerTake(tn))};
    }finally{seed?.fill(0);maker.close();taker.close();}
  },{input,bindFirst});
  expect(result).toEqual({candidates:2,conflict:true,blocked:true,prompts:0,unchanged:true});
});
