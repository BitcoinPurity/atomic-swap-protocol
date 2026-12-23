import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetFundingFixture} from '../helpers/signet-funding-fixture.mjs';

test.setTimeout(60000);
function proposal(side='SELL',initiator='maker'){
 const anchor=Math.floor(Date.now()/1000)-1,f=signetFundingFixture(true,side,initiator==='taker',anchor),t=f.context.accept.payload.settlement;
 const w=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js'),market=JSON.parse(w.public_signet_market_profile()),constraints=structuredClone(f.context.take.payload.constraints);
 for(const fee of constraints.fees)fee.min_net_amount=fee.chain_profile===market.context.quote_chain_profile?'49000':'49999000';
 return {order:{side,price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:String(anchor+600)},
 take:{observed_revision:'0',fill_amount:'50000000',expires_at:String(anchor+300),constraints},
 accept:{expires_at:String(anchor+300),reservation_deadline:f.context.accept.payload.reservation_deadline,first_locktime:t.first.refund_locktime,second_locktime:t.second.refund_locktime,...t.deadlines},
 update:{message_type:'ORDER_UPDATE',expires_at:String(anchor+300)},cancel:{message_type:'CANCEL',reason_code:'USER_CANCEL',expires_at:String(anchor+300)},reject:{reason_code:'MAKER_DECLINED',expires_at:String(anchor+300)}};
}
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])test(`protected Signet actions ${side}/${initiator} retain mixed history and mutually exclusive rejection through transport and recovery`,async({page,browser})=>{
 const input=proposal(side,initiator);await loadTradingPage(page);
 const result=await page.evaluate(async({input,initiator})=>{
  const [{BrowserSignetWallet:W},w,{BrowserOrderDiscovery:D}]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/dist/order-discovery.js')]);await w.default();
  if(typeof W.prototype.stageMakerControl!=='function')throw Error('missing protected Signet actions');
  const key=new Uint8Array(32).fill(81);let maker=await W.create(key,w);const taker=await W.create(key,w),parent='a1'.repeat(32),r='b3'.repeat(32),a='b1'.repeat(32),b='b2'.repeat(32),relays=['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws'];
  const approval=(q,s)=>{if(s.aborted||q.funds_authorized!==false||q.broadcast_authorized!==false||!Object.isFrozen(q))throw Error('invalid grant');return true;};let prompts=0;
  const blocked=async fn=>fn().then(()=>false,()=>true);
  const discovery=D.signet(relays,w);
  try{
   const order=await maker.stageMakerOrder(parent,initiator==='maker'?'Initiator':'Participant',input.order,()=>true);await maker.publishMakerOrder(parent,relays,approval);
   const declined=await taker.stageTakerTake(r,order.event_json,'[]',input.take,()=>true);
   const reject=await maker.stageMakerReject(parent,'c1'.repeat(32),declined.event_json,input.reject,approval);
   const rejectedAC=await blocked(()=>maker.stageMakerAccept(parent,'a4'.repeat(32),declined.event_json,input.accept,()=>{prompts++;return true;}));
   const duplicate=await blocked(()=>maker.stageMakerReject(parent,'c4'.repeat(32),declined.event_json,input.reject,()=>{prompts++;return true;}));
   const ta=await taker.stageTakerTake(a,order.event_json,'[]',input.take,()=>true),aa=await maker.stageMakerAccept(parent,'a2'.repeat(32),ta.event_json,input.accept,()=>true);
   await taker.bindTakerAccept(a,aa.event_json,()=>true);const originalBinding=(await taker.getTakerTake(a)).binding;
   const update=await maker.stageMakerControl(parent,'c2'.repeat(32),input.update,approval);
   if(JSON.parse(update.event_json).payload.reserved_amount!=='50000000')throw Error('control changed reservation');
   const tb=await taker.stageTakerTake(b,order.event_json,JSON.stringify([JSON.parse(update.event_json)]),{...input.take,observed_revision:'1'},()=>true);
   const ab=await maker.stageMakerAccept(parent,'a3'.repeat(32),tb.event_json,input.accept,()=>true);
   if(ab.sequence!=='2')throw Error('changed old ACCEPT sequence');
   const acceptedReject=await blocked(()=>maker.stageMakerReject(parent,'c5'.repeat(32),ta.event_json,input.reject,()=>{prompts++;return true;}));
   const cancel=await maker.stageMakerControl(parent,'c3'.repeat(32),input.cancel,approval),ledger=await maker.getMakerLedger(parent),raw=JSON.parse(ledger.ledger_json);
   if(!raw.closed||raw.reserved_amount!=='100000000'||raw.entries.map(e=>e.kind).join()!=='Accept,Control,Accept,Control')throw Error('mixed history lost');
   const closed=await blocked(()=>maker.stageMakerAccept(parent,'a5'.repeat(32),tb.event_json,input.accept,()=>{prompts++;return true;}));
   const identity=await maker.getPublic(),tips=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,{network:'signet',chain,tip_hash:(chain==='bitcoin'?'11':'22').repeat(32),height:'327023',activation_block_hash:identity[chain].activation_block_hash,funds_authorized:false}]));
   const readers=Object.fromEntries(['bitcoin','purity'].map(chain=>[chain,{async getVerifiedSnapshot(){return tips[chain];},assertCurrentSnapshot(tip){if(tip!==tips[chain])throw Error('bad tip');},async recheckVerifiedTip(tip){this.assertCurrentSnapshot(tip);},async discoverConfirmedScript(tip,script,start){return {network:'signet',chain,tip_hash:tip.tip_hash,tip_height:tip.height,start_height:start,script_pubkey:script,outputs:[],funds_authorized:false};}}]));
   await maker.installSwapWatch('a2'.repeat(32),JSON.parse(aa.context_json),readers);
   if(JSON.stringify((await taker.getTakerTake(a)).binding)!==JSON.stringify(originalBinding))throw Error('cancel changed binding');
   const sent=[await maker.publishMakerControl(update.session_nonce,relays,approval),await maker.publishMakerControl(cancel.session_nonce,relays,approval),await maker.sendMakerReject(reject.session_nonce,relays,approval),await maker.sendMakerAccept(aa.session_nonce,relays,approval)];
   for(const relay of relays)await taker.receiveTakerReplies(r,relay);
   const replies=await taker.getNegotiationInbox('taker',r);if(!replies.rejected||replies.messages.length!==1)throw Error('private REJECT missing');
   discovery.start();for(let n=0;n<200;n++){if(discovery.sources().every(s=>s.state==='ready')&&discovery.orders().find(v=>v.order_id===order.event_id)?.status==='CANCELLED')break;await new Promise(r=>setTimeout(r,10));}
   const view=discovery.orders().find(v=>v.order_id===order.event_id);
   const actions=await maker.getMakerActions(parent),history={control:await maker.getOrderDeliveries('control',cancel.session_nonce),reject:await maker.getOrderDeliveries('reject',reject.session_nonce)};
   maker.close();maker=await W.open(maker.id,key,w);
   if(JSON.stringify(await maker.getMakerActions(parent))!==JSON.stringify(actions)||JSON.stringify(await maker.getMakerLedger(parent))!==JSON.stringify(ledger))throw Error('cold history differs');
   return {parent,ledger,actions,history,closed,rejectedAC,duplicate,acceptedReject,prompts,sent:sent.map(v=>v.accepted),view:view.status,watch:(await maker.listSwapWatches()).length,backup:await maker.exportRecoveryBackup(new Uint8Array(32).fill(82))};
  }finally{discovery.close();maker.close();taker.close();}
 },{input,initiator});
 expect({closed:result.closed,rejectedAC:result.rejectedAC,duplicate:result.duplicate,acceptedReject:result.acceptedReject,prompts:result.prompts,sent:result.sent,view:result.view,watch:result.watch}).toEqual({closed:true,rejectedAC:true,duplicate:true,acceptedReject:true,prompts:0,sent:[2,2,2,2],view:'CANCELLED',watch:1});
 expect(result.ledger.completed_accepts).toBe(2);expect(result.ledger.completed_controls).toBe(2);expect(result.ledger.pending_control_nonce).toBeNull();
 const clean=await browser.newContext();try{
  const target=await clean.newPage();await loadTradingPage(target);
  const restored=await target.evaluate(async result=>{
   const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();const wallet=await W.restoreRecoveryBackup(result.backup,new Uint8Array(32).fill(82),new Uint8Array(32).fill(83),w);
   try{return {ledger:await wallet.getMakerLedger(result.parent),actions:await wallet.getMakerActions(result.parent),history:{control:await wallet.getOrderDeliveries('control','c3'.repeat(32)),reject:await wallet.getOrderDeliveries('reject','c1'.repeat(32))},stopped:await Promise.all([
    wallet.stageMakerControl('', '',{},()=>true),wallet.stageMakerReject('','','',{},()=>true),wallet.publishMakerControl('',[],()=>true),wallet.sendMakerReject('',[],()=>true),
   ].map(p=>p.then(()=>false,e=>/read-only recovery/.test(String(e)))))};}finally{wallet.close();}
  },result);
  expect(restored).toEqual({ledger:result.ledger,actions:result.actions,history:result.history,stopped:[true,true,true,true]});
 }finally{await clean.close();}
});

test('protected Signet pending control retains uncertainty and pauses only new inventory decisions',async({page})=>{
 const input=proposal();await loadTradingPage(page);
 const result=await page.evaluate(async input=>{
  const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();if(typeof W.prototype.stageMakerControl!=='function')throw Error('missing protected Signet actions');
  let signs=0;const verifier={...w,sign_signet_order_control(...args){signs++;w.sign_signet_order_control(...args);throw Error('injected unknown control signing');}};
  const key=new Uint8Array(32).fill(91);let maker=await W.create(key,verifier);const taker=await W.create(key,w),parent='a1'.repeat(32);let prompts=0;
  try{
   const order=await maker.stageMakerOrder(parent,'Initiator',input.order,()=>true),take=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,()=>true);
   const accept=await maker.stageMakerAccept(parent,'a2'.repeat(32),take.event_json,input.accept,()=>true);
   const failed=await maker.stageMakerControl(parent,'c1'.repeat(32),input.cancel,()=>true).then(()=>false,()=>true);
   maker.close();maker=await W.open(maker.id,key,verifier);const record=await maker.getMakerControl('c1'.repeat(32)),ledger=await maker.getMakerLedger(parent);
   const stopped=await Promise.all([maker.stageMakerControl(parent,'c2'.repeat(32),input.update,()=>{prompts++;return true;}),maker.stageMakerAccept(parent,'a3'.repeat(32),take.event_json,input.accept,()=>{prompts++;return true;})].map(p=>p.then(()=>false,()=>true)));
   return {failed,signs,prompts,stopped,status:record.status,event:record.event_json,pending:ledger.pending_control_nonce,reserved:JSON.parse(ledger.ledger_json).reserved_amount,oldAccept:(await maker.getMakerAccept(accept.session_nonce)).event_id===accept.event_id};
  }finally{maker.close();taker.close();}
 },input);
 expect(result).toEqual({failed:true,signs:1,prompts:0,stopped:[true,true],status:'prepared',event:null,pending:'c1'.repeat(32),reserved:'50000000',oldAccept:true});
});

test('protected Signet pending rejection blocks its TAKE while independent takers remain acceptable',async({page})=>{
 const input=proposal();await loadTradingPage(page);
 const result=await page.evaluate(async input=>{
  const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();if(typeof W.prototype.stageMakerReject!=='function')throw Error('missing protected Signet actions');
  const verifier={...w,sign_signet_reject(){throw Error('injected rejection signer failure');}},key=new Uint8Array(32).fill(92),maker=await W.create(key,verifier),taker=await W.create(key,w);let prompts=0;
  try{
   const parent='a1'.repeat(32),order=await maker.stageMakerOrder(parent,'Initiator',input.order,()=>true),a=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,()=>true),b=await taker.stageTakerTake('b2'.repeat(32),order.event_json,'[]',input.take,()=>true);
   const failed=await maker.stageMakerReject(parent,'c1'.repeat(32),a.event_json,input.reject,()=>true).then(()=>false,()=>true);
   const stopped=await Promise.all([maker.stageMakerAccept(parent,'a2'.repeat(32),a.event_json,input.accept,()=>{prompts++;return true;}),maker.stageMakerReject(parent,'c2'.repeat(32),a.event_json,input.reject,()=>{prompts++;return true;})].map(p=>p.then(()=>false,()=>true)));
   await maker.stageMakerAccept(parent,'a3'.repeat(32),b.event_json,input.accept,()=>true);const state=await maker.getMakerLedger(parent);
   return {failed,stopped,prompts,status:(await maker.getMakerReject('c1'.repeat(32))).status,reserved:JSON.parse(state.ledger_json).reserved_amount,accepts:state.completed_accepts};
  }finally{maker.close();taker.close();}
 },input);
 expect(result).toEqual({failed:true,stopped:[true,true],prompts:0,status:'prepared',reserved:'50000000',accepts:1});
});

for(const action of ['control','reject'])test(`protected Signet ${action} commits encrypted intent before signing and rolls back failed completion`,async({page})=>{
 const input=proposal();await loadTradingPage(page);
 const result=await page.evaluate(async({input,action})=>{
  const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();
  const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put,committed=new Set();let completion=false,signs=0,previewSeed;
  for(const [method,original] of [['add',add],['put',put]])IDBObjectStore.prototype[method]=function(value,slot){
   if(typeof slot==='string'&&slot.startsWith('signet-')){
    if(this.transaction.durability!=='strict'||!(value.ciphertext instanceof ArrayBuffer))throw Error('unprotected action');
    if(completion&&method==='put'&&slot.startsWith(action==='control'?'signet-ledger/':'signet-reject/'))throw Error('injected completion failure');
    this.transaction.addEventListener('complete',()=>committed.add(slot));
   }return original.call(this,value,slot);
  };
  let id;const prepare=action==='control'?'prepare_signet_order_control':'prepare_signet_reject',sign=action==='control'?'sign_signet_order_control':'sign_signet_reject',nonce='c1'.repeat(32);
  const verifier={...w,[prepare](...args){previewSeed=args[0];return w[prepare](...args);},[sign](...args){if(!committed.has('signet-'+action+'/'+id+'/'+nonce))throw Error('signature before intent');signs++;completion=true;return w[sign](...args);}};
  const key=new Uint8Array(32).fill(93);let maker=await W.create(key,verifier);id=maker.id;const taker=await W.create(key,w);
  try{
   const parent='a1'.repeat(32),order=await maker.stageMakerOrder(parent,'Initiator',input.order,()=>true),take=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,()=>true);
   const approval=()=>{if(!previewSeed.every(b=>b===0))throw Error('seed retained during approval');return true;};
   const failed=await (action==='control'?maker.stageMakerControl(parent,nonce,input.update,approval):maker.stageMakerReject(parent,nonce,take.event_json,input.reject,approval)).then(()=>false,()=>true);completion=false;
   maker.close();maker=await W.open(id,key,verifier);const record=await (action==='control'?maker.getMakerControl(nonce):maker.getMakerReject(nonce)),ledger=await maker.getMakerLedger(parent);
   return {failed,signs,status:record.status,event:record.event_json,completed:record.completed_at_utc,reserved:JSON.parse(ledger.ledger_json).reserved_amount,controls:ledger.completed_controls,pending:ledger.pending_control_nonce};
  }finally{maker.close();taker.close();IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;}
 },{input,action});
 expect(result).toEqual({failed:true,signs:1,status:'prepared',event:null,completed:null,reserved:'0',controls:0,pending:action==='control'?'c1'.repeat(32):null});
});

for(const action of ['control','reject'])test(`protected Signet ${action} includes action sources in CAS and reserves portable capacity before signing`,async({page})=>{
 const input=proposal();await loadTradingPage(page);
 const result=await page.evaluate(async({input,action})=>{
  const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();let signs=0;
  const sign=action==='control'?'sign_signet_order_control':'sign_signet_reject',verifier={...w,[sign](...args){signs++;return w[sign](...args);}},key=new Uint8Array(32).fill(94),maker=await W.create(key,verifier),taker=await W.create(key,w);let db;
  try{
   const parent='a1'.repeat(32),order=await maker.stageMakerOrder(parent,'Initiator',input.order,()=>true),take=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,()=>true);
   db=await new Promise((resolve,reject)=>{const r=indexedDB.open('purity-signet-wallet-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
   const write=(slot,value)=>new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'}),store=tx.objectStore('funding');if(value===undefined)store.delete(slot);else store.put(value,slot);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
   const raw=await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readonly'),r=tx.objectStore('funding').get('maker-order/'+maker.id+'/'+parent);tx.oncomplete=()=>resolve(r.result);tx.onabort=()=>reject(tx.error);});
   const extra='signet-'+(action==='control'?'reject':'control')+'/'+maker.id+'/'+'f1'.repeat(32);
   const stage=approve=>action==='control'?maker.stageMakerControl(parent,'c1'.repeat(32),input.update,approve):maker.stageMakerReject(parent,'c1'.repeat(32),take.event_json,input.reject,approve);
   const changed=await stage(async()=>{await write(extra,raw);return true;}).then(()=>false,e=>/source changed/.test(String(e)));await write(extra,undefined);
   await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'}),s=tx.objectStore('funding');for(let n=1;n<=4094;n++)s.add(true,'input/'+maker.id+'/'+n.toString(16).padStart(64,'0'));const keys=s.getAllKeys();tx.oncomplete=()=>keys.result.filter(k=>String(k).split('/')[1]===maker.id).length===4096?resolve():reject(Error('fixture must fill exactly 4096 owned rows'));tx.onabort=()=>reject(tx.error);});
   const capacity=await stage(()=>true).then(()=>false,e=>/portable recovery limit/.test(String(e)));
   const absent=await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readonly'),r=tx.objectStore('funding').getKey('signet-'+action+'/'+maker.id+'/'+'c1'.repeat(32));tx.oncomplete=()=>resolve(r.result===undefined);tx.onabort=()=>reject(tx.error);});
   return {changed,capacity,absent,signs};
  }finally{maker.close();taker.close();db?.close();}
 },{input,action});
 expect(result).toEqual({changed:true,capacity:true,absent:true,signs:0});
});

for(const first of ['accept','reject'])test(`protected Signet concurrent ${first} wins exactly one decision for a TAKE`,async({page})=>{
 const input=proposal();await loadTradingPage(page);
 const result=await page.evaluate(async({input,first})=>{
  const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();
  const key=new Uint8Array(32).fill(95),maker=await W.create(key,w),taker=await W.create(key,w);let prompts=0;
  try{
   const parent='a1'.repeat(32),order=await maker.stageMakerOrder(parent,'Initiator',input.order,()=>true),take=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,()=>true);
   const stage={accept:()=>maker.stageMakerAccept(parent,'a2'.repeat(32),take.event_json,input.accept,()=>{prompts++;return true;}),reject:()=>maker.stageMakerReject(parent,'c1'.repeat(32),take.event_json,input.reject,()=>{prompts++;return true;})};
   const states=await Promise.allSettled([stage[first](),stage[first==='accept'?'reject':'accept']()]),ledger=await maker.getMakerLedger(parent),actions=await maker.getMakerActions(parent);
   return {states:states.map(s=>s.status),prompts,accepts:ledger.completed_accepts,rejects:actions.rejects.length,reserved:JSON.parse(ledger.ledger_json).reserved_amount};
  }finally{maker.close();taker.close();}
 },{input,first});
 expect(result).toEqual({states:['fulfilled','rejected'],prompts:1,accepts:first==='accept'?1:0,rejects:first==='reject'?1:0,reserved:first==='accept'?'50000000':'0'});
});

test('protected Signet mixed history rejects omitted controls and action nonces cannot acquire another purpose',async({page})=>{
 const input=proposal();await loadTradingPage(page);
 const result=await page.evaluate(async input=>{
  const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();
  const key=new Uint8Array(32).fill(96),maker=await W.create(key,w),taker=await W.create(key,w);let db,prompts=0;
  try{
   const parent='a1'.repeat(32),order=await maker.stageMakerOrder(parent,'Initiator',input.order,()=>true),take=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',input.take,()=>true);
   const control=await maker.stageMakerControl(parent,'c1'.repeat(32),input.update,()=>true),reject=await maker.stageMakerReject(parent,'c2'.repeat(32),take.event_json,input.reject,()=>true),blocked=[];
   for(const n of [control.session_nonce,reject.session_nonce]){
    blocked.push(await maker.stageMakerOrder(n,'Initiator',input.order,()=>{prompts++;return true;}).then(()=>false,()=>true));
    blocked.push(await maker.stageMakerControl(parent,n,input.update,()=>{prompts++;return true;}).then(()=>false,()=>true));
   }
   db=await new Promise((resolve,reject)=>{const r=indexedDB.open('purity-signet-wallet-v1');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
   const slot='signet-control/'+maker.id+'/'+control.session_nonce;
   const original=await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'}),s=tx.objectStore('funding'),r=s.get(slot);r.onsuccess=()=>s.delete(slot);tx.oncomplete=()=>resolve(r.result);tx.onabort=()=>reject(tx.error);});
   let missing;try{missing=await Promise.all([maker.getMakerLedger(parent),maker.getMakerReject(reject.session_nonce),maker.stageMakerControl(parent,'c3'.repeat(32),input.update,()=>{prompts++;return true;})].map(p=>p.then(()=>false,()=>true)));}
   finally{await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'});tx.objectStore('funding').put(original,slot);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}
   return {blocked,missing,prompts,controls:(await maker.getMakerLedger(parent)).completed_controls};
  }finally{maker.close();taker.close();db?.close();}
 },input);
 expect(result).toEqual({blocked:[true,true,true,true],missing:[true,true,true],prompts:0,controls:1});
});
