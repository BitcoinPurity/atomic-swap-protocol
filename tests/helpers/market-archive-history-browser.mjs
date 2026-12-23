import {reviewOwnedWorkspaceArchiveHistory} from './workspace-archive-history-browser.mjs';
import {expect} from '@playwright/test';
import {prepareOwnedArchiveHistory,reviewOwnedArchiveHistory} from './funded-archive-history-browser.mjs';
import {verifyMarketArchiveHistory} from './market-archive-history-proof.mjs';
export async function reviewOwnedMarketArchives(page,fixture,priorReviews,{afterReview}={}){
 const source=await page.evaluate(async fixture=>{
  const t=window[fixture],actors=[{party:'maker',id:t.maker.id,unlock:'47'.repeat(32),session:{session_id:t.pub.session_id,role:t.pub.role}},{party:'taker',id:t.taker.id,unlock:'48'.repeat(32),session:{session_id:t.taker_pub.session_id,role:t.taker_pub.role}}];
  localStorage.setItem('purity-trading-public-v1',JSON.stringify({...t.settings,relays:['ws://127.0.0.1:18877/ws','ws://127.0.0.1:18878/ws']}));localStorage.setItem('purity-wallet-selected-v1',actors[0].id);
  const closed=[];for(const wallet of [t.maker,t.taker]){wallet.close();closed.push(await wallet.getPublic().then(()=>false,()=>true));}if(!closed.every(Boolean))throw Error('original market source still open');return {actors,closed};
 },fixture);
 const proofs=[];
 for(const actor of source.actors){
  const prior=priorReviews.find(r=>r.wallet_id===actor.id&&r.session_id===actor.session.session_id);expect(prior).toBeDefined();
  await page.reload();await expect(page.locator('#wallet-id option[value="'+actor.id+'"]')).toHaveCount(1);await page.locator('#wallet-id').selectOption(actor.id);await page.getByLabel('Wallet unlock key').fill(actor.unlock);await page.getByRole('button',{name:'Unlock selected wallet',exact:true}).click();await expect(page.locator('#wallet-status')).toContainText('Wallet unlocked');await page.getByRole('button',{name:'Lock wallet',exact:true}).click();await expect(page.locator('#wallet-status')).toContainText('Wallet locked');
  await prepareOwnedArchiveHistory(page,actor);const proof=await reviewOwnedArchiveHistory(page),required=actor.party==='maker'?(fixture==='makerControl'?['maker-control','control-publication','publication']:['maker-reject','reject-transport']):['take','take-transport','take-replies'];
  Object.assign(proof.expected,{required_families:required,record_counts:Object.fromEntries([...new Set(prior.records.map(r=>r.kind))].map(kind=>[kind,prior.records.filter(r=>r.kind===kind).length])),market_records:prior.records});
  verifyMarketArchiveHistory(proof);proof.workspace=await reviewOwnedWorkspaceArchiveHistory(page,proof);if(afterReview)await afterReview(actor,proof);proofs.push({party:actor.party,original_handles_closed:source.closed.every(Boolean),...proof});
 }
 return proofs;
}

export async function reviewOriginalArchives(page,fixture){
 return page.evaluate(async fixture=>{
  const t=window[fixture],{BrowserWalletRecoveryArchive:R}=await import('/dist/local-wallet.js'),backup=new Uint8Array(32).fill(84),sources=[{wallet:t.maker,unlock:71,ids:[t.pub.session_id,...(t.child?[t.child.session_id]:[])]},{wallet:t.taker,unlock:72,ids:[t.taker_pub.session_id]}],archives=[];
  for(const s of sources){const raw=await s.wallet.exportRecoveryArchive(backup),h=await R.import(t.settings,backup,new Uint8Array(32).fill(s.unlock),raw,t.w);archives.push({...s,raw,h});}
  const originalOpen=indexedDB.open,originalTransaction=IDBDatabase.prototype.transaction,originalFetch=fetch,originalWS=WebSocket,originalLock=navigator.locks.request;let liveReads=0,writes=0,network=0,locks=0,signs=0;
  const verifier={...t.w};for(const key of Object.keys(verifier))if(key.startsWith('sign_'))verifier[key]=()=>{signs++;throw Error('history attempted signing');};
  indexedDB.open=function(name,...args){if(name==='purity-local-wallet-sessions-v1'){liveReads++;throw Error('archive consulted ordinary sessions');}return originalOpen.call(this,name,...args);};
  IDBDatabase.prototype.transaction=function(stores,mode,...args){if(mode!==undefined&&mode!=='readonly'){writes++;throw Error('history attempted write');}return originalTransaction.call(this,stores,mode,...args);};
  globalThis.fetch=()=>{network++;throw Error('history attempted fetch');};globalThis.WebSocket=class{constructor(){network++;throw Error('history attempted socket');}};navigator.locks.request=()=>{locks++;throw Error('history attempted writer lock');};
  const reviews=[];
  try{
   for(const a of archives){for(const id of a.ids)reviews.push(await a.h.reviewMarketHistory(id,verifier));a.h.close();const cold=await R.open(a.h.id,t.settings,backup,new Uint8Array(32).fill(a.unlock),t.w);try{for(const id of a.ids){const report=await cold.reviewMarketHistory(id,verifier),prior=reviews.find(r=>r.wallet_id===a.wallet.id&&r.session_id===id),{evaluated_at_utc:now,...body}=report,{evaluated_at_utc:before,...expected}=prior;if(JSON.stringify(body)!==JSON.stringify(expected)||BigInt(now)<BigInt(before))throw Error('cold market history changed');}}finally{cold.close();}}
   const order=JSON.parse(t.order.order_json);return {reviews,liveReads,writes,network,locks,signs,cold_equal:true,configuration:{side:order.payload.side,initiator:order.payload.initiator_party}};
  }finally{indexedDB.open=originalOpen;IDBDatabase.prototype.transaction=originalTransaction;globalThis.fetch=originalFetch;globalThis.WebSocket=originalWS;navigator.locks.request=originalLock;for(const a of archives)a.h.close();}
 },fixture);
}

export function checkReadonly(r,side,initiator){
 expect(r.configuration).toEqual({side,initiator});
 expect(r.cold_equal).toBe(true);expect({liveReads:r.liveReads,writes:r.writes,network:r.network,locks:r.locks,signs:r.signs}).toEqual({liveReads:0,writes:0,network:0,locks:0,signs:0});
 for(const report of r.reviews){expect(report.market_history_authenticated).toBe(true);expect(report.records_validated).toBe(false);expect(report.source_latestness_verified).toBe(false);expect(report.recovery_only).toBe(true);for(const key of ['funds_authorized','signing_authorized','broadcast_authorized','secret_exposure_authorized','inventory_release_authorized','receipt_authorized','recovery_reactivated'])expect(report[key]).toBe(false);expect(report.unreviewed_rows).toEqual([]);}
}
