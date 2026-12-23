import { test, expect } from '@playwright/test';
import { riskFixture } from '../helpers/reveal-risk.mjs';
import { bindingMaterial } from '../helpers/swap-binding.mjs';
async function run(page, side, role, maker, mode = 'success') {
  const c = riskFixture(side, role, { anchor: Math.floor(Date.now()/1000)-1 }).context;
  await page.goto('/');
  return page.evaluate(async ({ c, maker, material, mode }) => {
    const wasm = await import('/wasm/purity_wasm.js'); await wasm.default();
    const { BrowserMakerOrderJournal, BROWSER_ORDER_JOURNAL_DB, BROWSER_ORDER_JOURNAL_STORE, browserOrderStorageKey } = await import('/dist/order-journal.js');
    const { BrowserTakerIntentJournal, BROWSER_TAKER_INTENT_DB } = await import('/dist/taker-intent.js');
    const { BrowserSwapJournal, BROWSER_JOURNAL_DB } = await import('/dist/journal.js');
    const key = n => n.toString(16).padStart(64, '0'), localKey = new Uint8Array(32).fill(61), swapKey = new Uint8Array(32).fill(51);
    let now = c.now_utc, book, swap, failed = false, duplicate = false;
    const options = { clock: () => now }, actor = c[maker ? 'order' : 'take'].author_pubkey;
    const readDisk = () => new Promise((resolve,reject) => { const r=indexedDB.open(BROWSER_JOURNAL_DB,1);r.onerror=reject;r.onupgradeneeded=()=>r.result.createObjectStore('journals');r.onsuccess=()=>{const db=r.result,t=db.transaction('journals'),q=t.objectStore('journals').get(c.accept.payload.trade_id);t.oncomplete=()=>{db.close();resolve(q.result)};t.onabort=reject}; });
    if (maker) { book=await BrowserMakerOrderJournal.create(JSON.stringify(c.order),JSON.stringify(c.asset_limits),actor,localKey,wasm,options);await book.accept(JSON.stringify(c.take),JSON.stringify(c.accept)); }
    else {
      const context=JSON.stringify({order_json:JSON.stringify(c.order),take_json:JSON.stringify(c.take),asset_limits_json:JSON.stringify(c.asset_limits),local_author_pubkey:actor});
      book=await BrowserTakerIntentJournal.create(context,JSON.stringify(c.order.payload.initiator_party==='taker'?{secret_hex:'07'.repeat(32)}:{}),localKey,wasm,options);
      const outer=wasm.seal_browser_order_message(JSON.stringify({...JSON.parse(context),local_author_pubkey:c.order.author_pubkey}),JSON.stringify(c.accept),key(1),JSON.stringify({nonce:key(81),entropy:key(82),aux:key(83)}),now);
      await book.recordReply(outer,key(22),{relay_url:'ws://127.0.0.1:18877/ws',subscription_id:'binding',cursor:'42:1'});
    }
    const before=await book.read(), abort=new AbortController(), original=crypto.subtle.encrypt.bind(crypto.subtle);
    if(mode==='cold') { book.close();book=maker?await BrowserMakerOrderJournal.open(c.order.event_id,localKey,wasm,options):await BrowserTakerIntentJournal.open(c.take.event_id,localKey,wasm,options); }
    if(mode==='wrong_key')material.swap_keys[0].key_hex=key(9);
    if(['expire','cancel','source_close','source_write'].includes(mode)) crypto.subtle.encrypt=async(...args)=>{const out=await original(...args);if(mode==='expire')now=c.accept.payload.reservation_deadline;if(mode==='cancel')abort.abort();if(mode==='source_close')book.close();if(mode==='source_write')await new Promise((resolve,reject)=>{const r=indexedDB.open(maker?BROWSER_ORDER_JOURNAL_DB:BROWSER_TAKER_INTENT_DB);r.onerror=reject;r.onsuccess=()=>{const db=r.result,t=db.transaction(maker?BROWSER_ORDER_JOURNAL_STORE:'intents','readwrite'),s=t.objectStore(maker?BROWSER_ORDER_JOURNAL_STORE:'intents'),id=maker?browserOrderStorageKey(c.order.event_id):c.take.event_id,q=s.get(id);q.onsuccess=()=>{s.put({...q.result,revision:'0'},id)};t.oncomplete=()=>{db.close();resolve()};t.onabort=reject}});return out;};
    let flags, coldOnly = false, encrypted = false, unchanged = false, boundDenied = false, verifierDenied = false;
    try {
      try {
        const create=()=>book.createSwap(c.accept.event_id+':ACCEPT',JSON.stringify(material),swapKey,wasm,{signal:abort.signal});
        if(mode==='concurrent'){const results=await Promise.allSettled([create(),create()]);if(results.filter(r=>r.status==='fulfilled').length!==1||results.filter(r=>r.status==='rejected').length!==1)throw Error('concurrent creation invariant');swap=results.find(r=>r.status==='fulfilled').value;}else swap=await create();
      } catch { failed=true; }
      if(swap){
        await swap.withWriter(async writer=>{const saved=await writer.read(),s=saved.snapshot;flags={trade:s.trade_id,agreement:s.agreement_id,role:s.state.role,ready:s.state.ready_sent,funding:s.state.funding_released,secret_exposed:s.state.secret_exposure_possible,outbox:s.outbox.length,runtime:Object.keys(s.runtime).length};
          const next=structuredClone(s);next.private_material.negotiation_keys.identity_key_hex=key(9);try{await writer.commit(saved.revision,next)}catch{boundDenied=true}});
        try{await book.createSwap(c.accept.event_id+':ACCEPT',JSON.stringify(material),swapKey,wasm)}catch{duplicate=true}
        const after=await book.read();unchanged=(maker?before.ledger_json===after.ledger_json:before.intent_json===after.intent_json)&&before.revision===after.revision;
        swap.close();const missing=await BrowserSwapJournal.open(c.accept.payload.trade_id,swapKey);try{await missing.withWriter(async writer=>writer.read())}catch{verifierDenied=true}finally{missing.close()}
        const cold=await BrowserSwapJournal.open(c.accept.payload.trade_id,swapKey,wasm);try{coldOnly=await cold.withWriter(async writer=>(await writer.read()).snapshot.state.recovery_only)}finally{cold.close()}
      }
      const disk=await readDisk();encrypted=disk!==undefined&&!JSON.stringify(disk).includes(c.accept.signature)&&!JSON.stringify(disk).includes(material.identity_key_hex);
      return {failed,duplicate,flags,coldOnly,encrypted,unchanged,boundDenied,verifierDenied,persisted:disk!==undefined};
    } finally {crypto.subtle.encrypt=original;swap?.close();book.close()}
  }, {c,maker,mode,material:bindingMaterial(c,maker)});
}
for(const side of ['BUY','SELL'])for(const role of ['maker','taker'])for(const maker of [false,true])test(`Chrome ${side}/${role}/${maker?'maker':'taker'} durable negotiation creates one encrypted bound swap`,async({page})=>{
  const r=await run(page,side,role,maker);expect(r.failed).toBe(false);expect(r.duplicate).toBe(true);expect(r.flags.role).toBe((role==='maker')===maker?'Initiator':'Participant');expect(r.flags.ready).toBe(false);expect(r.flags.funding).toBe(false);expect(r.flags.secret_exposed).toBe(false);expect(r.flags.outbox).toBe(0);expect(r.flags.runtime).toBe(0);expect(r.coldOnly).toBe(true);expect(r.encrypted).toBe(true);expect(r.unchanged).toBe(true);expect(r.boundDenied).toBe(true);expect(r.verifierDenied).toBe(true);
});
for(const maker of [false,true])for(const mode of ['cold','wrong_key','expire','cancel','source_close','source_write'])test(`Chrome ${maker?'maker':'taker'} ${mode} cannot commit negotiated swap`,async({page})=>{
  const r=await run(page,'SELL','maker',maker,mode);expect(r.failed).toBe(true);expect(r.persisted).toBe(false);
});
for(const maker of [false,true])test(`Chrome ${maker?'maker':'taker'} concurrent bound swap creation preserves one record`,async({page})=>{
  const r=await run(page,'SELL','maker',maker,'concurrent');expect(r.failed).toBe(false);expect(r.persisted).toBe(true);expect(r.duplicate).toBe(true);expect(r.unchanged).toBe(true);expect(r.coldOnly).toBe(true);
});
