export async function installLegacyOrder(page,context,{transport=false}={}){
 await page.goto('/');
 await page.evaluate(async({c,transport})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const {BrowserMakerOrderJournal:Maker,LEGACY_BROWSER_ORDER_JOURNAL_DB:old,BROWSER_ORDER_JOURNAL_DB:shared,browserOrderStorageKey}=await import('/dist/order-journal.js'),{encodeNegotiationStorage}=await import('/dist/negotiation-transport.js');
  const initial=w.create_browser_order_ledger(JSON.stringify(c.order),JSON.stringify(c.asset_limits),c.order.author_pubkey,c.now_utc),ledger=JSON.parse(w.prepare_browser_order_accept(initial,JSON.stringify(c.take),JSON.stringify(c.accept),c.now_utc)).ledger_json;
  const keyBytes=new Uint8Array(32).fill(61),key=await crypto.subtle.importKey('raw',keyBytes,'AES-GCM',false,['encrypt']),enc=new TextEncoder(),hex=b=>[...new Uint8Array(b)].map(n=>n.toString(16).padStart(2,'0')).join('');
  const seal=async(document,attempts=[],revision='1')=>{const iv=crypto.getRandomValues(new Uint8Array(12)),ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(JSON.stringify(['Purity/BrowserOrderJournal/v1',c.order.event_id,revision]))},key,enc.encode(encodeNegotiationStorage({document_json:document,attempts})));return {format:'purity-browser-order-journal-v1',id:c.order.event_id,revision,iv:hex(iv),ciphertext:hex(ciphertext)};};
  const read=(name,store,id)=>new Promise((resolve,reject)=>{const r=indexedDB.open(name,1);r.onupgradeneeded=()=>r.result.createObjectStore(store);r.onerror=reject;r.onsuccess=()=>{const d=r.result,t=d.transaction(store),s=t.objectStore(store),q=s.get(id),p=s.getKey(id);t.oncomplete=()=>{d.close();resolve({present:p.result!==undefined,value:q.result});};t.onabort=reject;};});
  const write=(name,store,id,value)=>new Promise((resolve,reject)=>{const r=indexedDB.open(name,1);r.onupgradeneeded=()=>r.result.createObjectStore(store);r.onerror=reject;r.onsuccess=()=>{const d=r.result,t=d.transaction(store,'readwrite');t.objectStore(store).put(value,id);t.oncomplete=()=>{d.close();resolve();};t.onabort=reject;};});
  const attempts=[];
  if(transport){const context=JSON.stringify({order_json:JSON.stringify(c.order),take_json:JSON.stringify(c.take),asset_limits_json:JSON.stringify(c.asset_limits),local_author_pubkey:c.order.author_pubkey}),outer=w.seal_browser_order_message(context,JSON.stringify(c.accept),'01'.padStart(64,'0'),JSON.stringify({nonce:'ab'.repeat(32),entropy:'ac'.repeat(32),aux:'ad'.repeat(32)}),c.now_utc),meta=JSON.parse(w.validate_browser_negotiation_attempt(context,JSON.stringify(c.accept),outer,c.now_utc));attempts.push({action_id:meta.action_id,request_id:meta.request_id,relay_url:'ws://127.0.0.1:18877/ws',outer_json:outer,started_at_utc:c.now_utc,delivery:{ack_json:null,observed_at_utc:c.now_utc}});}
  const original=await seal(ledger,attempts,transport?'2':'1');await write(old,'orders',c.order.event_id,original);
  let now=c.now_utc;
  window.legacy={w,Maker,c,old,shared,id:c.order.event_id,keyBytes,initial,ledger,attempts,original,read,write,seal,storageKey:browserOrderStorageKey(c.order.event_id),clock:()=>now,advance:n=>{now=String(BigInt(now)+BigInt(n));}};
 },{c:context,transport});
}
