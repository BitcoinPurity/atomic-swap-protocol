import {loadTradingPage} from './browser-load-navigation.mjs';
import {expect} from '@playwright/test';

export async function verifyInstalledSpendSuccessor({browser,page,data,original,mode='refund'}) {
 expect(['refund','redeem']).toContain(mode);
 data={settings:data.settings,backup_hex:data.backup_hex,unlock:data.unlock,id:data.id,kind:data.kind,parent:data.parent,order:data.order};
 const captured=await page.evaluate(async({data,original,mode})=>{
  const w=await import('/wasm/purity_wasm.js');await w.default();
  const {BrowserWalletRecoveryLineage:L}=await import('/dist/local-wallet.js'),{RecoveryBundle}=await import('/dist/wallet-recovery-bundle.js'),{canonicalJson:canon}=await import('/dist/canonical.js');
  const backup=Uint8Array.from(data.backup_hex.match(/../g),x=>parseInt(x,16)),unlock=Uint8Array.from(data.unlock.match(/../g),x=>parseInt(x,16));
  const read=async(name,store)=>new Promise((resolve,reject)=>{const q=indexedDB.open(name,1);q.onerror=()=>reject(q.error);q.onsuccess=()=>{const db=q.result,tx=db.transaction(store),keys=tx.objectStore(store).getAllKeys(),values=tx.objectStore(store).getAll();tx.onabort=()=>{db.close();reject(tx.error);};tx.oncomplete=()=>{db.close();resolve(keys.result.map((key,i)=>({key,value:values.result[i]})));};};});
  let h,bundle;
  try {
   h=await L.open(original.source_id,data.settings,backup,unlock,w);
   const prior=await h.exportEncrypted(),history=await h[mode==='refund'?'readInstalledRefundHistory':'readInstalledPublicRedeemHistory'](data.id);
   const recovery=(await read('purity-local-wallet-recovery-quarantine-v1','archives')).filter(r=>r.key.startsWith(original.archive_id+'/')||r.key.split('/')[1]===original.archive_id),sdk=await read('purity-swap-browser-v1','journals');
   const packet=await h.exportBundle();bundle=await RecoveryBundle.open(packet,backup,data.settings);const snapshot=bundle.readSnapshot();
   return {clock_offset_ms:Math.round(Date.now()-performance.timeOrigin-performance.now()),packet,history,recovery,sdk,source_packet_exact:await h.exportEncrypted()===prior,recovery_rows_exact:canon(snapshot.recovery_rows)===canon(recovery),sdk_rows_exact:canon(snapshot.sdk_rows)===canon(sdk),prior_packet_exact:(snapshot.prior_bundles.some(p=>p.file_id===original.source_id)?await bundle.reconstructPrior(original.source_id):bundle.readLegacyFile(original.source_id))===prior,wallet_id:snapshot.wallet_id,archive_id:snapshot.archive_id};
  } finally {bundle?.close();h?.close();backup.fill(0);unlock.fill(0);}
 },{data,original,mode});
 for(const field of ['source_packet_exact','recovery_rows_exact','sdk_rows_exact','prior_packet_exact'])expect(captured[field]).toBe(true);
 expect(captured.wallet_id).toBe(original.wallet_id);expect(captured.archive_id).toBe(original.archive_id);
 expect(captured.history.signatures.some(r=>r.txid===original.txid&&r.status==='staged')).toBe(true);
 expect(captured.history.sends.at(-1).result.state).toBe('accepted');
 const context=await browser.newContext();
 try {
  await context.addInitScript(offset=>{const clock=Date.now;Date.now=()=>clock()+offset;},captured.clock_offset_ms);
  const target=await context.newPage();await loadTradingPage(target);
  const result=await target.evaluate(async({data,original,captured,mode})=>{
   const w=await import('/wasm/purity_wasm.js');await w.default();
   const m=await import('/dist/local-wallet.js'),{canonicalJson:canon}=await import('/dist/canonical.js');
   const backup=Uint8Array.from(data.backup_hex.match(/../g),x=>parseInt(x,16)),unlock=Uint8Array.from(data.unlock.match(/../g),x=>parseInt(x,16));
   let network=0,signs=0,migrations=0,installations=0,h;
   const fetcher=fetch,send=WebSocket.prototype.send,verifier={...w};
   for(const name of ['sign_wallet_swap_funding','sign_wallet_swap_spend','sign_wallet_funding_fee'])verifier[name]=()=>{signs++;throw Error('successor restore attempted funds signing');};
   globalThis.fetch=()=>{network++;throw Error('successor restore attempted chain query');};WebSocket.prototype.send=()=>{network++;throw Error('successor restore attempted relay send');};
   const read=async(name,store)=>new Promise((resolve,reject)=>{const q=indexedDB.open(name,1);q.onupgradeneeded=()=>q.result.createObjectStore(store);q.onerror=()=>reject(q.error);q.onsuccess=()=>{const db=q.result,tx=db.transaction(store),keys=tx.objectStore(store).getAllKeys(),values=tx.objectStore(store).getAll();tx.onabort=()=>{db.close();reject(tx.error);};tx.oncomplete=()=>{db.close();resolve(keys.result.map((key,i)=>({key,value:values.result[i]})));};};});
   try {
    const empty=(await read('purity-swap-browser-v1','journals')).length===0;
    h=await m.BrowserWalletRecoveryLineage.import(data.settings,backup,unlock,captured.packet,verifier);const id=h.id,packetExact=await h.exportEncrypted()===captured.packet;
    const options={approve:q=>{if(q[data.kind==='maker'?'workspace_id':'file_id']!==id)throw Error('wrong successor migration source');migrations++;return true;}};
    let migration;
    if(data.kind==='maker'){const selected=(await h.listOrderGroups()).groups.find(g=>g.parent_session_id===data.parent&&g.order_id===data.order);if(!selected?.source_file_id)throw Error('missing successor order source');migration=await h.migrateOrderGroup(selected.source_file_id,data.parent,data.order,options);}
    else {const selected=(await h.listTakerSessions()).sessions.find(g=>g.session_id===data.id);if(!selected?.source_file_id)throw Error('missing successor taker source');migration=await h.migrateTakerSession(selected.source_file_id,data.id,options);}
    const migratedSdk=await read('purity-swap-browser-v1','journals');
    const installed=await h.installWallet({approve:q=>{if(q.operation!=='INSTALL_RECOVERED_WALLET'||q.source_id!==id||q.wallet_id!==original.wallet_id)throw Error('wrong successor install source');installations++;return true;}});
    const history=await h[mode==='refund'?'readInstalledRefundHistory':'readInstalledPublicRedeemHistory'](data.id),sdk=await read('purity-swap-browser-v1','journals'),recovery=await read('purity-local-wallet-recovery-quarantine-v1','archives');
    let ordinaryBlocked=false;try{const wallet=await m.BrowserLocalWallet.open(installed.wallet_id,data.settings,unlock,verifier);wallet.close();}catch{ordinaryBlocked=true;}
    h.close();h=await m.BrowserWalletRecoveryLineage.open(id,data.settings,backup,unlock,verifier);const cold=await h[mode==='refund'?'readInstalledRefundHistory':'readInstalledPublicRedeemHistory'](data.id),after=await read('purity-swap-browser-v1','journals');
    return {successor_id:id,fresh_context:empty,sdk_target_empty:empty,successor_packet_exact:packetExact,migration_completed:migration.report.status==='completed',installation_completed:installed.status==='completed',original_history_exact:canon(history.signatures)===canon(captured.history.signatures)&&canon(history.sends)===canon(captured.history.sends),cold_history_exact:canon(cold.signatures)===canon(history.signatures)&&canon(cold.sends)===canon(history.sends)&&cold.sdk.epoch===history.sdk.epoch,migrated_sdk_unchanged:canon(sdk)===canon(migratedSdk),cold_sdk_unchanged:canon(after)===canon(sdk),ordinary_wallet_blocked:ordinaryBlocked,recovery_only:history.recovery_only&&cold.recovery_only,funds_authorized:installed.funds_authorized,signing_authorized:installed.signing_authorized,broadcast_authorized:installed.broadcast_authorized,recovery_reactivated:history.recovery_reactivated,...(mode==='redeem'?{secret_exposure_authorized:history.secret_exposure_authorized,inventory_release_authorized:history.inventory_release_authorized,receipt_authorized:history.receipt_authorized,source_latestness_verified:history.source_latestness_verified}:{}),network_calls:network,exposed_funds_sign_calls:signs,migration_approvals:migrations,installation_approvals:installations,retained_recovery_rows:captured.recovery.every(row=>recovery.some(current=>row.key===current.key&&canon(row.value)===canon(current.value)))};
   } finally {h?.close();globalThis.fetch=fetcher;WebSocket.prototype.send=send;backup.fill(0);unlock.fill(0);}
  },{data,original,captured,mode});
  expect(result.retained_recovery_rows).toBe(true);
  const {retained_recovery_rows,...publicResult}=result;
  return {format:mode==='refund'?'purity-installed-refund-successor-evidence-v1':'purity-installed-redeem-successor-evidence-v1',...Object.fromEntries(['role','chain','source_id','archive_id','wallet_id','session_id','candidate_context','txid','wtxid','fee_sat',...(mode==='redeem'?['leg','installation_id','known_secret_hash','knowledge_source_txid','knowledge_source_wtxid','knowledge_source_block_hash']:[])].map(k=>[k,original[k]])),...publicResult,source_packet_exact:captured.source_packet_exact,recovery_rows_exact:captured.recovery_rows_exact,sdk_rows_exact:captured.sdk_rows_exact,prior_packet_exact:captured.prior_packet_exact,recovery_rows:captured.recovery.length,sdk_rows:captured.sdk.length};
 } finally {await context.close();}
}

export const verifyInstalledRefundSuccessor=verifyInstalledSpendSuccessor;
