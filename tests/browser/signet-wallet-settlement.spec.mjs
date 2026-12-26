import {test,expect} from '@playwright/test';
import {createHash} from 'node:crypto';
import {loadTradingPage} from '../helpers/browser-load-navigation.mjs';
import {signetEvidenceFixture} from '../helpers/signet-evidence-fixture.mjs';
import {installWalletSettlement} from '../helpers/signet-wallet-settlement.mjs';
test.setTimeout(60000);
const hash=raw=>createHash('sha256').update(createHash('sha256').update(Buffer.from(raw,'hex')).digest()).digest().reverse().toString('hex');
async function bitcoinSpend(page){
 const {rows,hashes}=signetEvidenceFixture('bitcoin'),headers=rows.map(row=>row.header_hex);
 const bitcoinFunding=await page.evaluate(()=>window.settlementHarness.fundings.second.txid);
 const raw='0200000001'+Buffer.from(bitcoinFunding,'hex').reverse().toString('hex')+'0000000000ffffffff01a086010000000000015100000000';
 return {headers,hashes,spend:{height:327023,block_hash:hashes[1],txid:hash(raw),tx_hex:raw}};
}
test('wallet exposes original-source dual-chain settlement review',async({page})=>{
 await loadTradingPage(page);expect(await page.evaluate(async()=>typeof (await import('/dist/signet-wallet-vault.js')).BrowserSignetWallet.prototype.reviewSwapSettlement)).toBe('function');
});
for(const side of ['BUY','SELL'])for(const initiator of ['maker','taker'])for(const party of ['maker','taker'])test(`wallet settlement ${side}/${initiator}/${party} composes original sources and real retained histories read-only`,async({page})=>{
 await installWalletSettlement(page,{side,initiator,party});const r=await page.evaluate(async()=>{
  const h=window.settlementHarness,before=await h.journal(),views=[];
  for(const state of Object.values(h.states))state.windowOnly=true;
  for(const branch of ['redeem','refund']){h.mode.branch=branch;views.push(await h.wallet.reviewSwapSettlement(h.trade,h.readers,h.policy,'1'));}
  return {before,after:await h.journal(),views,calls:h.calls,resources:h.resources,watch:h.watch,policy:h.policy,fundings:h.fundings};
 });
 expect(r.after).toEqual(r.before);expect(r.calls).toHaveLength(2);expect(r.resources).toEqual({created:2,freed:2,spends:4,spendFree:4});
 for(const [i,v] of r.views.entries()){
  const s=JSON.parse(v.settlement_json);expect(v.format).toBe('purity-signet-wallet-settlement-review-v1');expect(v.trade_id).toBe(r.watch.ownership.trade_id);expect(s.outcome).toBe(i?'refunded':'redeemed');expect(s.policy).toEqual(r.policy);expect(s.local_author_pubkey).toBe(r.watch.ownership.local_author_pubkey);expect(s.utc_upper).toBe(v.reviewed_at_utc);expect(BigInt(s.utc_upper)-BigInt(s.utc_lower)).toBe(1n);
  for(const leg of ['first','second']){expect(s[leg].funding_txid).toBe(r.fundings[leg].txid);expect(s[leg].funding_wtxid).toBe(r.fundings[leg].wtxid);expect(s.history[leg].funding_txid).toBe(r.fundings[leg].txid);expect(s.history[leg].declared_proofs_complete).toBe(true);expect(s[leg].binding.binding_type).toBe(leg===r.watch.ownership.local_leg?'frozen':'notice');expect(v.last_record_ids[leg]).toMatch(/^[a-f0-9]{64}$/);expect(v.funding_sources[leg]).toEqual(leg===r.watch.ownership.local_leg?{local_wtxid:r.fundings[leg].wtxid}:{notice_event_id:s[leg].binding.notice_event_id});}
  for(const k of ['source_authenticated','history_completeness_proved','funds_authorized','broadcast_authorized','secret_exposure_authorized','recovery_reactivated','inventory_release_authorized','receipt_authorized'])expect(v[k]).toBe(false);expect(v.settlement_json).not.toMatch(/signed_tx_hex|request_json|context_json|preimage|secret_hex|seed_hex/);
 }
});
test('wallet settlement real Native boundary rejects modeled spends without promoting them to actual inclusion',async({page})=>{
 await installWalletSettlement(page,{native:true});expect(await page.evaluate(async()=>{const h=window.settlementHarness,before=await h.journal();const rejected=await h.wallet.reviewSwapSettlement(h.trade,h.readers,h.policy,'1').then(()=>false,()=>true);return {rejected,unchanged:JSON.stringify(before)===JSON.stringify(await h.journal()),released:h.resources.spends===h.resources.spendFree};})).toEqual({rejected:true,unchanged:true,released:true});
});
test('wallet settlement rejects malformed or weaker explicit risk before querying the chains',async({page})=>{
 await installWalletSettlement(page);const r=await page.evaluate(async()=>{const h=window.settlementHarness,readers={bitcoin:{getVerifiedSnapshot(){throw Error('unexpected chain query');}},purity:{getVerifiedSnapshot(){throw Error('unexpected chain query');}}},out=[];
  for(const change of [p=>p.extra=true,p=>p.first.min_confirmations='0',p=>p.second.min_chainwork_delta='01',p=>p.first.min_chainwork_delta=String(1n<<128n),p=>p.first.max_age='0',p=>p.first.max_recent_reorg_depth='4294967296',p=>p.max_clock_uncertainty='3',p=>p.max_first_amount='0',p=>p.max_second_amount='18446744073709551616']){const p=structuredClone(h.policy);change(p);out.push(await h.wallet.reviewSwapSettlement(h.trade,readers,p,'1').then(()=>false,e=>!/unexpected chain query/.test(String(e))));}
  out.push(await h.wallet.reviewSwapSettlement(h.trade,readers,h.policy,'2').then(()=>false,e=>!/unexpected chain query/.test(String(e))));return out;
 });expect(r).toEqual(Array(10).fill(true));
});
test('wallet settlement passes a work minimum of several mainnet blocks to the verifier unchanged',async({page})=>{
 await installWalletSettlement(page);const work=String(3n<<78n);
 const minimums=await page.evaluate(async work=>{const h=window.settlementHarness;h.policy.first.min_chainwork_delta=h.policy.second.min_chainwork_delta=work;
  const {policy}=JSON.parse((await h.wallet.reviewSwapSettlement(h.trade,h.readers,h.policy,'1')).settlement_json);return [policy.first,policy.second].map(leg=>leg.min_chainwork_delta);
 },work);
 expect(minimums).toEqual([work,work]);
});
test('wallet settlement checks every returned contract history policy outcome deadline and public field',async({page})=>{
 await installWalletSettlement(page);const r=await page.evaluate(async()=>{const h=window.settlementHarness,before=await h.journal(),out=[];for(const bad of ['point','history','policy','outcome','flags','expiry','raw']){h.mode.bad=bad;out.push(await h.wallet.reviewSwapSettlement(h.trade,h.readers,h.policy,'1').then(()=>false,()=>true));}return {out,unchanged:JSON.stringify(before)===JSON.stringify(await h.journal()),resources:h.resources};});expect(r.out).toEqual(Array(7).fill(true));expect(r.unchanged).toBe(true);expect(r.resources.created).toBe(r.resources.freed);expect(r.resources.spends).toBe(r.resources.spendFree);
});
test('wallet settlement rejects wrong reader changed tip cancellation rewind expiry and wallet close',async({page})=>{
 await installWalletSettlement(page);const r=await page.evaluate(async()=>{const h=window.settlementHarness,before=await h.journal(),out=[],call=(readers=h.readers,signal)=>h.wallet.reviewSwapSettlement(h.trade,readers,h.policy,'1',signal).then(()=>false,()=>true);
  out.push(await call({bitcoin:h.readers.purity,purity:h.readers.bitcoin}));const abort=new AbortController();h.mode.onProof=()=>abort.abort();out.push(await call(h.readers,abort.signal));const now=Date.now;
  for(const delta of [-1000,30000]){h.mode.onProof=()=>{Date.now=()=>now()+delta;};try{out.push(await call());}finally{Date.now=now;}}
  h.mode.onProof=()=>{h.states.purity.stale=true;};out.push(await call());h.states.purity.stale=false;h.mode.onProof=()=>h.wallet.close();out.push(await call());return {out,unchanged:JSON.stringify(before)===JSON.stringify(await h.journal()),resources:h.resources};
 });expect(r.out).toEqual(Array(6).fill(true));expect(r.unchanged).toBe(true);expect(r.resources.created).toBe(r.resources.freed);expect(r.resources.spends).toBe(r.resources.spendFree);
});
test('wallet settlement cancels while waiting for the original source lock',async({page})=>{
 await installWalletSettlement(page);expect(await page.evaluate(async()=>{const h=window.settlementHarness,stop=new AbortController();let enter,release;const entered=new Promise(r=>enter=r),held=navigator.locks.request('Purity/SignetWallet/v1/'+h.wallet.id,async()=>{enter();await new Promise(r=>release=r);});await entered;const pending=h.wallet.reviewSwapSettlement(h.trade,h.readers,h.policy,'1',stop.signal).then(()=>false,()=>true);stop.abort();let timer;try{return await Promise.race([pending,new Promise(r=>timer=setTimeout(()=>r(false),1000))]);}finally{clearTimeout(timer);release();await held;await pending;}})).toBe(true);
});
test('wallet settlement captures Native capability and policy and supports cold read-only review',async({page})=>{
 await installWalletSettlement(page);const r=await page.evaluate(async()=>{const h=window.settlementHarness,id=h.wallet.id;h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.provider);h.provider.BrowserSignetSettlementReview=class{constructor(){throw Error('late capability mutation');}};const before=await h.journal(),policy=structuredClone(h.policy);let once=false;h.mode.onProof=()=>{if(!once){once=true;policy.first.max_age='1';}};const result=await h.wallet.reviewSwapSettlement(h.trade,h.readers,policy,'1');return {frozen:Object.isFrozen(result)&&Object.isFrozen(result.funding_sources)&&Object.isFrozen(result.funding_sources.first)&&Object.isFrozen(result.last_record_ids),unchanged:JSON.stringify(before)===JSON.stringify(await h.journal()),policy:JSON.parse(result.settlement_json).policy,expected:h.policy};});expect(r.frozen&&r.unchanged).toBe(true);expect(r.policy).toEqual(r.expected);
});
test('wallet settlement fences funding READY archive and observation ciphertext through final checks',async({page})=>{
 await installWalletSettlement(page);const r=await page.evaluate(async()=>{
  const h=window.settlementHarness,before=await h.journal(),out=[],db=await new Promise(resolve=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);}),write=(slot,value)=>new Promise((resolve,reject)=>{const t=db.transaction('funding','readwrite',{durability:'strict'});t.objectStore('funding').put(value,slot);t.oncomplete=resolve;t.onabort=()=>reject(t.error);});
  try{for(const prefix of ['signed/','peer-funding/','ready/','peer-ready/','watch-evidence/','watch-evidence-head/','watch-observation/']){
   let slot,original,changed,once=false;h.mode.onProof=async()=>{if(once)return;once=true;[slot,original]=await new Promise((resolve,reject)=>{const t=db.transaction('funding','readonly'),s=t.objectStore('funding'),q=s.openCursor(IDBKeyRange.bound(prefix+h.wallet.id+'/',prefix+h.wallet.id+'/\uffff'));q.onsuccess=()=>{const c=q.result;if(!c){reject(Error('missing source fixture '+prefix));return;}resolve([c.key,c.value]);};q.onerror=()=>reject(q.error);});changed=structuredClone(original);new Uint8Array(changed.ciphertext)[0]^=1;await write(slot,changed);};
   const rejected=await h.wallet.reviewSwapSettlement(h.trade,h.readers,h.policy,'1').then(()=>false,e=>/source changed/.test(String(e)));if(!original)throw Error('source mutation did not occur '+prefix);const row=(await h.journal()).find(([s])=>s===slot);out.push({prefix,rejected,retained:row[1].ciphertext.join()===Array.from(new Uint8Array(changed.ciphertext)).join()});await write(slot,original);
  }}finally{db.close();}return {out,unchanged:JSON.stringify(before)===JSON.stringify(await h.journal()),released:h.resources.spends===h.resources.spendFree&&h.resources.created===h.resources.freed};
 });expect(r.out).toHaveLength(7);expect(r.out.every(v=>v.rejected&&v.retained)).toBe(true);expect(r.unchanged&&r.released).toBe(true);
});
test('wallet settlement applies the UTC budget after final source reads finish',async({page})=>{
 await installWalletSettlement(page);const r=await page.evaluate(async()=>{
  const h=window.settlementHarness,now=Date.now,get=IDBObjectStore.prototype.getAll;let armed=false,reads=0;h.mode.onFinish=()=>{armed=true;};
  IDBObjectStore.prototype.getAll=function(...args){const q=get.apply(this,args);if(armed&&this.name==='funding'){q.addEventListener('success',()=>{if(++reads===1)Date.now=()=>now()+30000;});}return q;};
  try{const rejected=await h.wallet.reviewSwapSettlement(h.trade,h.readers,h.policy,'1').then(()=>false,()=>true);return {rejected,reads};}finally{IDBObjectStore.prototype.getAll=get;Date.now=now;}
 });expect(r.reads).toBeGreaterThan(0);expect(r.rejected).toBe(true);
});
test('wallet settlement refuses retained observation faults without clearing their history',async({page})=>{
 await installWalletSettlement(page);const r=await page.evaluate(async()=>{const h=window.settlementHarness;h.states.purity.onBlock=()=>{h.states.purity.stale=true;};await h.wallet.observeSwapWatch(h.trade,h.readers);h.states.purity.onBlock=null;h.states.purity.stale=false;const before=await h.journal(),rejected=await h.wallet.reviewSwapSettlement(h.trade,h.readers,h.policy,'1').then(()=>false,e=>/history is incomplete or paused/.test(String(e)));return {rejected,unchanged:JSON.stringify(before)===JSON.stringify(await h.journal()),nativeCalls:h.calls.length};});expect(r).toEqual({rejected:true,unchanged:true,nativeCalls:0});
});
test('demo wallet settlement resumes read-only review after a fresh observation of a previous read failure',async({page})=>{
 await installWalletSettlement(page);const {headers,hashes,spend}=await bitcoinSpend(page);
 const r=await page.evaluate(async({tip,spend})=>{
  const h=window.settlementHarness,review=()=>h.wallet.reviewSwapSettlement(h.trade,h.readers,h.policy,'1');
  for(const reader of Object.values(h.readers))Object.defineProperty(reader,'demoTrustElectrum',{value:true,configurable:true});
  for(const state of Object.values(h.states))state.confirmFunding=true;
  // A spent contract output keeps the pause, because the demo wallet resumes only unspent funding.
  h.states.bitcoin.tip=tip;h.states.bitcoin.spendingTransaction=spend;
  h.states.purity.onBlock=()=>{h.states.purity.stale=true;};
  const failed=await h.wallet.observeSwapWatch(h.trade,h.readers);
  h.states.purity.onBlock=null;h.states.purity.stale=false;
  const refusedWhileFailed=await review().then(()=>false,e=>/history is incomplete or paused/.test(String(e)));
  const recovered=await h.wallet.observeSwapWatch(h.trade,h.readers);
  const before=await h.journal(),result=JSON.parse((await review()).settlement_json);
  const unchanged=JSON.stringify(before)===JSON.stringify(await h.journal());
  Object.defineProperty(h.readers.bitcoin,'demoTrustElectrum',{value:false});
  const strictRejected=await review().then(()=>false,e=>/history is incomplete or paused/.test(String(e)));
  return {failed:failed.first.outcome,recovered:recovered.first.outcome,pause:recovered.first.pause?.reason,
   outcome:result.outcome,refusedWhileFailed,unchanged,strictRejected};
 },{tip:{height:327024,hash:hashes[2],headers},spend});expect(r).toEqual({failed:'read_failed',recovered:'observed',pause:'read_failed',outcome:'redeemed',
  refusedWhileFailed:true,unchanged:true,strictRejected:true});
});
test('demo wallet settlement can finish a current review after 30 seconds of reads',async({page})=>{
 await installWalletSettlement(page);const outcome=await page.evaluate(async()=>{
  const h=window.settlementHarness,originalNow=Date.now,start=originalNow();
  for(const reader of Object.values(h.readers))Object.defineProperty(reader,'demoTrustElectrum',{value:true});
  for(const state of Object.values(h.states))state.confirmFunding=true;
  h.mode.onProof=()=>{Date.now=()=>start+35000;};
  try{return JSON.parse((await h.wallet.reviewSwapSettlement(h.trade,h.readers,h.policy,'1')).settlement_json).outcome;}
  finally{Date.now=originalNow;}
 });expect(outcome).toBe('redeemed');
});
test('demo settlement can fill an earlier observation gap with current evidence and retains reorg rejection',async({page})=>{
 await installWalletSettlement(page);const r=await page.evaluate(async()=>{
  const h=window.settlementHarness,reader=h.readers.purity,review=()=>h.wallet.reviewSwapSettlement(h.trade,h.readers,h.policy,'1');
  for(const state of Object.values(h.states))state.confirmFunding=true;
  const capture=reader.captureScriptEvidence,discover=reader.discoverConfirmedScript;
  reader.captureScriptEvidence=undefined;
  reader.discoverConfirmedScript=Object.getPrototypeOf(reader).discoverConfirmedScript;
  try{await h.wallet.observeSwapWatch(h.trade,h.readers);}finally{
   reader.captureScriptEvidence=capture;reader.discoverConfirmedScript=discover;
  }
  const recent=await h.wallet.observeSwapWatch(h.trade,h.readers),history=await h.wallet.getSwapWatchEvidence(h.trade);
  const strictRejected=await review().then(()=>false,e=>/history is incomplete or paused/.test(String(e)));
  for(const r of Object.values(h.readers))Object.defineProperty(r,'demoTrustElectrum',{value:true});
  const before=await h.journal(),outcome=JSON.parse((await review()).settlement_json).outcome;
  const unchanged=JSON.stringify(before)===JSON.stringify(await h.journal());
  h.states.purity.confirmFunding=false;
  const reorg=await h.wallet.observeSwapWatch(h.trade,h.readers);
  h.states.purity.confirmFunding=true;
  await h.wallet.observeSwapWatch(h.trade,h.readers);
  const reorgRejected=await review().then(()=>false,e=>/history is incomplete or paused/.test(String(e)));
  return {gap:history.first.records.some(e=>e.phase==='unproved'),recent:recent.first.outcome,
   strictRejected,outcome,unchanged,reorg:reorg.first.outcome,reorgRejected};
 });expect(r).toEqual({gap:true,recent:'observed',strictRejected:true,outcome:'redeemed',unchanged:true,reorg:'chain_reorg',reorgRejected:true});
});
test('demo settlement reviews a one-block tip reorg above the original spend and blocks a displaced spend',async({page})=>{
 await installWalletSettlement(page);
 const {headers,hashes,spend}=await bitcoinSpend(page);
 const forkHeader=(header,nonce)=>header.slice(0,-2)+nonce;
 const tip=(block,chainHeaders)=>({height:327024,hash:block,headers:chainHeaders});
 const shallow=forkHeader(headers[2],'11'),changedSpend=forkHeader(headers[1],'22');
 const deeper=headers[2].slice(0,8)+Buffer.from(hash(changedSpend),'hex').reverse().toString('hex')+headers[2].slice(72);
 const outcome=await page.evaluate(async({original,fork,displaced,spend})=>{
  const h=window.settlementHarness,bitcoin=h.states.bitcoin;
  const policy=structuredClone(h.policy);
  policy.second.max_recent_reorg_depth='1';
  const review=(risk=policy)=>h.wallet.reviewSwapSettlement(h.trade,h.readers,risk,'1');
  const blocked=(risk)=>review(risk).then(()=>false,e=>/bitcoin settlement history is incomplete or paused/.test(String(e)));
  for(const state of Object.values(h.states))state.confirmFunding=true;
  bitcoin.tip=original;bitcoin.spendingTransaction=spend;
  const beforeFork=await h.wallet.observeSwapWatch(h.trade,h.readers);
  bitcoin.tip=fork;
  const reorg=await h.wallet.observeSwapWatch(h.trade,h.readers);
  const current=await h.wallet.observeSwapWatch(h.trade,h.readers);
  const standardBlocked=await blocked();
  for(const reader of Object.values(h.readers))Object.defineProperty(reader,'demoTrustElectrum',{value:true});
  const zeroBudgetBlocked=await blocked(h.policy);
  const beforeReview=await h.journal();
  const result=JSON.parse((await review()).settlement_json);
  const unchanged=JSON.stringify(beforeReview)===JSON.stringify(await h.journal());
  bitcoin.tip=displaced;
  bitcoin.spendingTransaction={...spend,block_hash:displaced.spendingBlock};
  const spendReorg=await h.wallet.observeSwapWatch(h.trade,h.readers);
  await h.wallet.observeSwapWatch(h.trade,h.readers);
  return {initialSpend:beforeFork.second.latest?.matches[0]?.spend?.txid,reorg:reorg.second.outcome,current:current.second.outcome,
   standardBlocked,zeroBudgetBlocked,unchanged,result:result.outcome,depth:result.second_verified_reorg_floor,
   spendReorg:spendReorg.second.outcome,spendReorgBlocked:await blocked()};
 },{original:tip(hashes[2],headers),fork:tip(hash(shallow),[...headers.slice(0,2),shallow]),
  displaced:{...tip(hash(deeper),[headers[0],changedSpend,deeper]),spendingBlock:hash(changedSpend)},spend});
 expect(outcome).toEqual({initialSpend:spend.txid,reorg:'chain_reorg',current:'observed',standardBlocked:true,zeroBudgetBlocked:true,
  unchanged:true,result:'redeemed',depth:'1',spendReorg:'chain_reorg',spendReorgBlocked:true});
});
test('wallet settlement reviews an isolated encrypted recovery copy while new observation stays prohibited',async({page,browser})=>{
 await installWalletSettlement(page);const source=await page.evaluate(async()=>{const h=window.settlementHarness;return {packet:await h.wallet.exportRecoveryBackup(new Uint8Array(32).fill(53)),trade:h.trade,fundings:h.fundings};});
 const context=await browser.newContext();try{const target=await context.newPage();await installWalletSettlement(target);const r=await target.evaluate(async source=>{
  const h=window.settlementHarness;for(const wallet of Object.values(h.wallets))wallet.close();await new Promise((resolve,reject)=>{const q=indexedDB.deleteDatabase('purity-signet-wallet-v1');q.onsuccess=resolve;q.onerror=()=>reject(q.error);q.onblocked=()=>reject(Error('temporary fixture database still open'));});
  Object.assign(h.fundings,source.fundings);const restored=await h.W.restoreRecoveryBackup(source.packet,new Uint8Array(32).fill(53),new Uint8Array(32).fill(63),h.provider);
  try{const before=await h.journal(),review=await restored.reviewSwapSettlement(source.trade,h.readers,h.policy,'1'),blocked=await restored.observeSwapWatch(source.trade,h.readers).then(()=>false,e=>/read-only recovery/.test(String(e)));return {review,blocked,unchanged:JSON.stringify(before)===JSON.stringify(await h.journal())};}finally{restored.close();for(const reader of Object.values(h.readers))reader.close();}
 },source);expect(r.blocked&&r.unchanged).toBe(true);expect(r.review.trade_id).toBe(source.trade);expect(r.review.recovery_reactivated).toBe(false);expect(r.review.receipt_authorized).toBe(false);}finally{await context.close();}
});
