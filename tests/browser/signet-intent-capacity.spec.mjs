import {test,expect} from '@playwright/test';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetNegotiation} from '../helpers/signet-negotiation.mjs';
test.setTimeout(60000);
test('Signet ACCEPT refuses known completed-byte overflow before signing or persisting its intent',async({page,browser})=>{
 const fixture=signetNegotiation('SELL','maker');
 const setup=async(p,measure)=>{await loadTradingPage(p);return p.evaluate(async({fixture,measure})=>{
  const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();
  const key=new Uint8Array(32).fill(42),live=new Map();let signs=0,prepared=0;
  const bytes=map=>32+(map.size?1:2)+[...map].filter(([k])=>!k.startsWith('intent-capacity/')).reduce((n,[k,v])=>n+k.length+(v===true?4:v.ciphertext.byteLength-16)+6,0);
  const verifier={...w,sign_signet_accept(...args){signs++;prepared=bytes(live);return w.sign_signet_accept(...args);}};
  const maker=await W.restore(fixture.backups.maker,new Uint8Array(32).fill(41),key,verifier),taker=await W.restore(fixture.backups.taker,new Uint8Array(32).fill(41),key,w),c=fixture.contexts.maker;
  const order=await maker.stageMakerOrder('a1'.repeat(32),'Initiator',{side:'SELL',price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:c.order.expires_at},()=>true);
  const take=await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',{observed_revision:'0',fill_amount:'100000000',expires_at:c.take.expires_at,constraints:c.take.payload.constraints},()=>true),terms=c.accept.payload.settlement,draft={expires_at:c.accept.expires_at,reservation_deadline:c.accept.payload.reservation_deadline,first_locktime:terms.first.refund_locktime,second_locktime:terms.second.refund_locktime,...terms.deadlines};
  const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
  const read=()=>new Promise((resolve,reject)=>{const tx=db.transaction('funding','readonly'),s=tx.objectStore('funding'),a=s.getAllKeys(),b=s.getAll();tx.oncomplete=()=>resolve(new Map(a.result.map((k,i)=>[String(k),b.result[i]]).filter(([k])=>k.split('/')[1]===maker.id)));tx.onabort=()=>reject(tx.error);});
  const beforeMap=await read(),before=bytes(beforeMap);for(const row of beforeMap)live.set(...row);
  const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;
  for(const [name,original] of [['add',add],['put',put]])IDBObjectStore.prototype[name]=function(value,k){if(this.name==='funding'&&String(k).split('/')[1]===maker.id)live.set(String(k),value);return original.call(this,value,k);};
  window.capacityHarness={maker,taker,db,draft,take,read,key,signs:()=>signs,bytes,accept:()=>maker.stageMakerAccept('a1'.repeat(32),'a2'.repeat(32),take.event_json,draft,()=>true),cleanup:()=>{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;}};
  if(!measure)return {before};
  await window.capacityHarness.accept();const after=bytes(await read());return {preparedDelta:prepared-before,completeDelta:after-before,signs};
 },{fixture,measure});};
 const warm=await setup(page,true);expect(warm.signs).toBe(1);expect(warm.completeDelta).toBeGreaterThan(warm.preparedDelta);
 const context=await browser.newContext();try{const p=await context.newPage(),base=await setup(p,false),result=await p.evaluate(async({base,warm})=>{
  const h=window.capacityHarness,max=32*1024*1024,paddingSlot='capacity-fixture/'+h.maker.id+'/'+'fe'.repeat(32),room=Math.floor((warm.completeDelta+warm.preparedDelta)/2),plaintextBytes=max-base.before-room-paddingSlot.length-6;
  const pub=await h.maker.getPublic(),domain='Purity/SignetWallet/v1',format='purity-signet-wallet-frozen-funding-v1',hex=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16)),material=await crypto.subtle.importKey('raw',h.key,'HKDF',false,['deriveKey']),key=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:hex(h.maker.id),info:new TextEncoder().encode(domain+'/'+format)},material,{name:'AES-GCM',length:256},false,['encrypt']),iv=crypto.getRandomValues(new Uint8Array(12)),clear=new TextEncoder().encode(JSON.stringify({padding:'0'.repeat(plaintextBytes-14)}));
  if(clear.length!==plaintextBytes)throw Error('fixture byte accounting mismatch');const aad=new TextEncoder().encode(JSON.stringify([domain,format,h.maker.id,pub.bitcoin.activation_block_hash,pub.purity.activation_block_hash,paddingSlot])),ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad},key,clear);clear.fill(0);
  await new Promise((resolve,reject)=>{const tx=h.db.transaction('funding','readwrite',{durability:'strict'});tx.objectStore('funding').add({iv:Array.from(iv,n=>n.toString(16).padStart(2,'0')).join(''),ciphertext},paddingSlot);tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
  const measured=h.bytes(await h.read()),preparedFits=measured+warm.preparedDelta<=max,completionOverflows=measured+warm.completeDelta>max,rejected=await h.accept().then(()=>false,()=>true),record=await h.maker.getMakerAccept('a2'.repeat(32)),ledger=await h.maker.getMakerLedger('a1'.repeat(32));return {preparedFits,completionOverflows,rejected,signs:h.signs(),status:record?.status??null,pending:ledger.pending_accept_nonce};
 },{base,warm});expect(result).toEqual({preparedFits:true,completionOverflows:true,rejected:true,signs:0,status:null,pending:null});}finally{await context.close();}
});

for(const kind of ['ORDER','TAKE','ACCEPT','CONTROL','REJECT'])for(const mode of ['success','signer-failure','completion-failure','declined'])
test(`Signet ${kind} ${mode} keeps encrypted completion capacity atomic through cold open and recovery`,async({page,browser})=>{
 const fixture=signetNegotiation('SELL','maker');await loadTradingPage(page);
 const result=await page.evaluate(async({fixture,kind,mode})=>{
  const [{BrowserSignetWallet:W},w,{canonicalJson}]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js'),import('/dist/canonical.js')]);await w.default();
  const key=new Uint8Array(32).fill(42),c=fixture.contexts.maker,parent='a1'.repeat(32),nonce=(kind==='ORDER'?'a1':kind==='TAKE'?'b1':kind==='ACCEPT'?'a2':'c1').repeat(32),
   prefix={ORDER:'maker-order',TAKE:'signet-take',ACCEPT:'signet-accept',CONTROL:'signet-control',REJECT:'signet-reject'}[kind],method={ORDER:'sign_signet_maker_order',TAKE:'sign_signet_take',ACCEPT:'sign_signet_accept',CONTROL:'sign_signet_order_control',REJECT:'sign_signet_reject'}[kind];
  let armed=false,signs=0,snapshot=[],commits=0,capacityWrites=0;const live=new Map(),verifier={...w,[method](...args){
   if(armed){signs++;snapshot=[...live];if(mode==='signer-failure')throw Error('fixture signing unavailable');}return w[method](...args);
  }};
  const maker=await W.restore(fixture.backups.maker,new Uint8Array(32).fill(41),key,kind==='TAKE'?w:verifier),taker=await W.restore(fixture.backups.taker,new Uint8Array(32).fill(41),key,kind==='TAKE'?verifier:w),wallet=kind==='TAKE'?taker:maker;
  const draft={side:'SELL',price:{N:'100000',D:'1'},amount:'100000000',min_fill:'10000000',expires_at:c.order.expires_at},takeDraft={observed_revision:'0',fill_amount:'100000000',expires_at:c.take.expires_at,constraints:c.take.payload.constraints},terms=c.accept.payload.settlement,
   acceptDraft={expires_at:c.accept.expires_at,reservation_deadline:c.accept.payload.reservation_deadline,first_locktime:terms.first.refund_locktime,second_locktime:terms.second.refund_locktime,...terms.deadlines};
  const order=kind==='ORDER'?null:await maker.stageMakerOrder(parent,'Initiator',draft,()=>true),take=['ACCEPT','REJECT'].includes(kind)?await taker.stageTakerTake('b1'.repeat(32),order.event_json,'[]',takeDraft,()=>true):null;
  const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);}),slot=prefix+'/'+wallet.id+'/'+nonce,capacitySlot='intent-capacity/'+wallet.id+'/'+nonce;
  const read=()=>new Promise((resolve,reject)=>{const tx=db.transaction('funding','readonly'),s=tx.objectStore('funding'),a=s.getAllKeys(),b=s.getAll();tx.oncomplete=()=>resolve(new Map(a.result.map((k,i)=>[String(k),b.result[i]]).filter(([k])=>k.split('/')[1]===wallet.id)));tx.onabort=()=>reject(tx.error);});
  for(const entry of await read())live.set(...entry);
  const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;
  for(const [name,original] of [['add',add],['put',put]])IDBObjectStore.prototype[name]=function(value,k){
   if(this.name==='funding'&&String(k).split('/')[1]===wallet.id){
    if(this.transaction.durability!=='strict'||!(value.ciphertext instanceof ArrayBuffer))throw Error('unprotected write');
    if(k===capacitySlot&&++capacityWrites===2&&mode==='completion-failure'){this.transaction.abort();throw Error('fixture completion unavailable');}
    this.transaction.addEventListener('complete',()=>{live.set(k,value);commits++;});
   }return original.call(this,value,k);
  };
  armed=true;const approve=()=>mode!=='declined',stage=()=>kind==='ORDER'?wallet.stageMakerOrder(nonce,'Initiator',draft,approve):kind==='TAKE'?wallet.stageTakerTake(nonce,order.event_json,'[]',takeDraft,approve):kind==='ACCEPT'?wallet.stageMakerAccept(parent,nonce,take.event_json,acceptDraft,approve):kind==='CONTROL'?wallet.stageMakerControl(parent,nonce,{message_type:'CANCEL',reason_code:'USER_CANCEL',expires_at:c.take.expires_at},approve):wallet.stageMakerReject(parent,nonce,take.event_json,{reason_code:'MAKER_DECLINED',expires_at:c.take.expires_at},approve);
  let rejected;try{rejected=await stage().then(()=>false,()=>true);}finally{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;armed=false;}
  const after=await read(),pub=await wallet.getPublic(),domain='Purity/SignetWallet/v1',format='purity-signet-wallet-frozen-funding-v1',hex=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16)),material=await crypto.subtle.importKey('raw',key,'HKDF',false,['deriveKey']),aes=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:hex(wallet.id),info:new TextEncoder().encode(domain+'/'+format)},material,{name:'AES-GCM',length:256},false,['decrypt']);
  const open=async(k,v)=>{const clear=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:hex(v.iv),additionalData:new TextEncoder().encode(JSON.stringify([domain,format,wallet.id,pub.bitcoin.activation_block_hash,pub.purity.activation_block_hash,k]))},aes,v.ciphertext));try{return JSON.parse(new TextDecoder().decode(clear));}finally{clear.fill(0);}};
  const before=new Map(snapshot),pending=before.has(capacitySlot)?await open(capacitySlot,before.get(capacitySlot)):null,completed=after.has(capacitySlot)?await open(capacitySlot,after.get(capacitySlot)):null,original=before.has(slot)?await open(slot,before.get(slot)):null;
  const input=pending?[domain.replace('/SignetWallet/','/SignetIntentCapacity/'),wallet.id,slot,original.prepared_json]:null;
  const digest=input?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson(input)))),n=>n.toString(16).padStart(2,'0')).join(''):null;
  const bytes=map=>[...map].reduce((n,[k,v])=>n+k.length+v.ciphertext.byteLength,0),same=(a,b)=>a.iv===b.iv&&Array.from(new Uint8Array(a.ciphertext)).join()===Array.from(new Uint8Array(b.ciphertext)).join();
  const inspect=()=>kind==='ORDER'?wallet.getMakerOrder(nonce):kind==='TAKE'?wallet.getTakerTake(nonce):kind==='ACCEPT'?wallet.getMakerAccept(nonce):kind==='CONTROL'?wallet.getMakerControl(nonce):wallet.getMakerReject(nonce),record=await inspect(),id=wallet.id;
  const packet=await wallet.exportRecoveryBackup(new Uint8Array(32).fill(43));maker.close();taker.close();
  const cold=await W.open(id,key,w),coldRecord=await (kind==='ORDER'?cold.getMakerOrder(nonce):kind==='TAKE'?cold.getTakerTake(nonce):kind==='ACCEPT'?cold.getMakerAccept(nonce):kind==='CONTROL'?cold.getMakerControl(nonce):cold.getMakerReject(nonce));cold.close();db.close();
  return {packet,kind,nonce,id,rejected,signs,commits,record,coldRecord,capacity:completed,pendingStatus:pending?.status??null,preparedStatus:original?.status??null,
   bound:!!pending&&pending.claim_slot===slot&&pending.prepared_digest===digest&&pending.nonce===nonce&&pending.wallet_id===id,
   reserveValid:!!pending&&pending.reserve.length===Number(pending.reserved_bytes)&&!(/[^0]/.test(pending.reserve)),
   nonGrowing:bytes(after)<=bytes(before),unchanged:!!pending&&same(before.get(capacitySlot),after.get(capacitySlot))&&same(before.get(slot),after.get(slot))};
 },{fixture,kind,mode});
 expect(result.rejected).toBe(mode!=='success');expect(result.signs).toBe(mode==='declined'?0:1);expect(result.coldRecord).toEqual(result.record);
 if(mode==='declined'){expect(result.record).toBeNull();expect(result.capacity).toBeNull();expect(result.commits).toBe(0);}
 else{expect(result.pendingStatus).toBe('reserved');expect(result.preparedStatus).toBe('prepared');expect(result.bound).toBe(true);expect(result.reserveValid).toBe(true);
  expect(result.record.status).toBe(mode==='success'?'signed':'prepared');expect(result.capacity.status).toBe(mode==='success'?'completed':'reserved');
  expect(result.capacity.funds_authorized).toBe(false);expect(result.capacity.signing_authorized).toBe(false);expect(result.capacity.broadcast_authorized).toBe(false);
  expect(result.nonGrowing).toBe(true);if(mode==='success')expect(result.capacity.reserve).toBe('');else expect(result.unchanged).toBe(true);
 }
 const context=await browser.newContext();try{const p=await context.newPage();await loadTradingPage(p);const recovered=await p.evaluate(async r=>{
  const [{BrowserSignetWallet:W},w]=await Promise.all([import('/dist/signet-wallet-vault.js'),import('/wasm/purity_wasm.js')]);await w.default();const wallet=await W.restoreRecoveryBackup(r.packet,new Uint8Array(32).fill(43),new Uint8Array(32).fill(44),w);
  try{const record=await (r.kind==='ORDER'?wallet.getMakerOrder(r.nonce):r.kind==='TAKE'?wallet.getTakerTake(r.nonce):r.kind==='ACCEPT'?wallet.getMakerAccept(r.nonce):r.kind==='CONTROL'?wallet.getMakerControl(r.nonce):wallet.getMakerReject(r.nonce));
   const blocked=await wallet.stageMakerOrder('d1'.repeat(32),'Initiator',{},()=>{throw Error('unexpected approval');}).then(()=>false,e=>/read-only recovery/.test(String(e)));
   const slot='intent-capacity/'+wallet.id+'/'+r.nonce,db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});
   const sealed=await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readonly'),q=tx.objectStore('funding').get(slot);tx.oncomplete=()=>resolve(q.result);tx.onabort=()=>reject(tx.error);});db.close();let capacity=null;
   if(sealed){const pub=await wallet.getPublic(),domain='Purity/SignetWallet/v1',format='purity-signet-wallet-frozen-funding-v1',hex=s=>Uint8Array.from(s.match(/../g),x=>parseInt(x,16)),material=await crypto.subtle.importKey('raw',new Uint8Array(32).fill(44),'HKDF',false,['deriveKey']),aes=await crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:hex(wallet.id),info:new TextEncoder().encode(domain+'/'+format)},material,{name:'AES-GCM',length:256},false,['decrypt']),clear=new Uint8Array(await crypto.subtle.decrypt({name:'AES-GCM',iv:hex(sealed.iv),additionalData:new TextEncoder().encode(JSON.stringify([domain,format,wallet.id,pub.bitcoin.activation_block_hash,pub.purity.activation_block_hash,slot]))},aes,sealed.ciphertext));try{capacity=JSON.parse(new TextDecoder().decode(clear));}finally{clear.fill(0);}}
   return {record,blocked,capacity};}finally{wallet.close();}
 },result);expect(recovered).toEqual({record:result.record,blocked:true,capacity:result.capacity});}finally{await context.close();}
});
