import {hash} from '../helpers/browser-chain.mjs';
import {recoveryIndex} from '../helpers/recovery-index.mjs';
import {test,expect} from '@playwright/test';
import {createRequire} from 'node:module';
import {environment} from '../helpers/browser-funding-runtime.mjs';
import {mineFundingObservation} from '../helpers/funding-observation.mjs';
import {htlcObservedSpend} from '../helpers/htlc-observation.mjs';
import {readerConfig} from '../helpers/isolation-reader.mjs';
import {observeOwnedQueryBodies} from '../helpers/owned-query-bodies.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');

test('Chrome encrypts mempool knowledge before callback and retains exact history after reload without source data',async({page})=>{
 test.setTimeout(120000);let index=0;
 const queries=await observeOwnedQueryBodies(page,Array.from({length:16},(_,i)=>`http://127.0.0.1:${19000+i}/v1/query`));
 for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const leg of ['first','second']){
  const e=environment(side,role,leg),stop=new AbortController(),w=e.watcher();
  await w.run(async()=>{await e.stage(w);stop.abort();},stop.signal);
  mineFundingObservation(e.f,leg);
  const value=htlcObservedSpend(wasm,e.f,leg,'redeem',{sequence:0xfffffffc});
  const spend={txid:value.txid,wtxid:hash(value.raw),tx_hex:value.raw};
  let visible=true,reads=0;
  const endpoints=Object.fromEntries(['first','second'].map(name=>[name,`http://127.0.0.1:${19000+index*2+(name==='second'?1:0)}/v1/query`]));
  await page.route('**/v1/query',async route=>{
   const request=route.request();
   if(request.method()==='OPTIONS'){
    expect(request.headers().origin).toBe('http://127.0.0.1:18080');
    await route.fulfill({status:204,headers:{'access-control-allow-origin':'http://127.0.0.1:18080','access-control-allow-methods':'POST','access-control-allow-headers':'content-type','vary':'Origin'}});return;
   }
   const q=queries.postDataJSON(request),name=Object.keys(endpoints).find(name=>endpoints[name]===request.url());
   if(q.op==='electrum_outpoint'&&name===leg)reads++;
   const body=recoveryIndex(wasm,e.f.legs[name],e.f.now,name===leg&&visible?[spend]:[],q);
   await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
  });
  const data={namespace:(0xc0+index++).toString(16).repeat(32),snapshot:e.saved(),context:JSON.stringify(e.f.context),actor:e.f.actor(leg),now:e.f.now,configs:Object.fromEntries(['first','second'].map(name=>[name,readerConfig(e.f.legs[name],{endpoint:endpoints[name]})]))};
  await page.goto('/');
  const before=await page.evaluate(async data=>{
   const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal,BROWSER_JOURNAL_DB}=await import('/dist/journal.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js');
   const initial={...data.snapshot,state:Object.fromEntries(Object.keys(data.snapshot.state).map(k=>[k,k==='role'?data.snapshot.state.role:false])),runtime:{},outbox:[]};
   const journal=await BrowserSwapJournal.create(data.namespace,new Uint8Array(32).fill(11),initial),stop=new AbortController();
   try{return await journal.withWriter(async writer=>{
    const baseline=await writer.read();await writer.commit(baseline.revision,data.snapshot);
    const readers=Object.fromEntries(Object.entries(data.configs).map(([name,c])=>[name,new BrowserChainBackend(c,wasm,undefined,()=>data.now)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:1,clock:()=>data.now});
    let record;await watcher.run(async()=>{const s=(await writer.read()).snapshot;record=s.private_material.observed_mempool_preimage;if(!record||s.state.settled)throw Error('missing durable public knowledge');stop.abort();},stop.signal);
    const stored=await new Promise((resolve,reject)=>{const r=indexedDB.open(BROWSER_JOURNAL_DB);r.onerror=reject;r.onsuccess=()=>{const db=r.result,q=db.transaction('journals').objectStore('journals').get(data.namespace);q.onerror=reject;q.onsuccess=()=>{db.close();resolve(JSON.stringify(q.result));};};});
    if(stored.includes('07'.repeat(32))||stored.includes('observed_mempool_preimage')||stored.includes(record.node_hint.outpoint.spender.tx_hex))throw Error('unencrypted knowledge');
    return JSON.stringify(record);
   });}finally{journal.close();}
  },data);
  visible=false;await page.reload();
  const after=await page.evaluate(async data=>{
   const wasm=await import('/wasm/purity_wasm.js');await wasm.default();const {BrowserSwapJournal}=await import('/dist/journal.js'),{BrowserSwapWatcher}=await import('/dist/watcher.js'),{BrowserChainBackend}=await import('/dist/chain-backend.js');
   const journal=await BrowserSwapJournal.open(data.namespace,new Uint8Array(32).fill(11)),stop=new AbortController();
   try{return await journal.withWriter(async writer=>{
    const readers=Object.fromEntries(Object.entries(data.configs).map(([name,c])=>[name,new BrowserChainBackend(c,wasm,undefined,()=>data.now)])),watcher=new BrowserSwapWatcher(writer,data.context,data.actor,wasm,readers,{interval_ms:1,clock:()=>data.now});
    await watcher.run(status=>{if(!status.recovery_only||status.funds_authorized||status.secret_exposure_authorized)throw Error('recovery granted authority');stop.abort();},stop.signal);
    const s=(await writer.read()).snapshot;if(s.state.settled)throw Error('knowledge invented settlement');return JSON.stringify(s.private_material.observed_mempool_preimage);
   });}finally{journal.close();}
  },data);
  expect(after).toBe(before);expect(reads).toBeGreaterThanOrEqual(2);queries.assertComplete();await page.unroute('**/v1/query');
 }
});
