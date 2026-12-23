import {installSignetWalletCancellation} from './signet-wallet-cancel.mjs';
export async function installPendingAbortCancellation(page,options={},failure='sign') {
 await installSignetWalletCancellation(page,options);
 await page.evaluate(async failure=>{
  const h=window.fundingHarness,id=h.wallet.id;h.wallet.close();h.abortCalls=0;
  h.wallet=await h.W.open(id,h.unlock,{...h.w,sign_signet_swap_control(...args){h.abortCalls++;if(failure==='sign')throw Error('fixture ABORT result unknown');return h.w.sign_signet_swap_control(...args);},sign_signet_funding_cancel(...args){h.cancelCalls.sign++;if(h.timeline.at(-1)!=='prepared')throw Error('cancellation signed before strict intent');return h.w.sign_signet_funding_cancel(...args);}});h.wallets[h.party]=h.wallet;
  const put=IDBObjectStore.prototype.put;if(failure==='completion')IDBObjectStore.prototype.put=function(value,key){if(String(key).startsWith('swap-terminal/'+id+'/')){this.transaction.abort();throw Error('fixture ABORT completion unavailable');}return put.call(this,value,key);};
  try{const failed=await h.wallet.stageSwapAbort(h.trade,'USER_ABORT','300',()=>true).then(()=>false,()=>true);if(!failed)throw Error('fixture ABORT unexpectedly completed');}finally{IDBObjectStore.prototype.put=put;}
  h.pendingAbort=await h.wallet.getSwapTermination(h.trade);if(h.pendingAbort.local_abort?.status!=='prepared'||h.abortCalls!==1)throw Error('fixture has no strict unknown ABORT');
  h.cutoff=h.watch.ownership[h.watch.ownership.local_leg==='first'?'first_funding_utc':'second_funding_utc'];
  h.terminalDigest=async()=>{const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});let rows;try{rows=await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readonly'),q=tx.objectStore('funding').getAll(IDBKeyRange.bound('swap-terminal/'+id+'/','swap-terminal/'+id+'/~'));tx.oncomplete=()=>resolve(q.result);tx.onabort=()=>reject(tx.error);});}finally{db.close();}if(rows.length!==1)throw Error('fixture terminal is missing or duplicated');const row=rows[0],iv=Uint8Array.from(row.iv.match(/../g),x=>parseInt(x,16)),data=new Uint8Array(iv.length+row.ciphertext.byteLength);data.set(iv);data.set(new Uint8Array(row.ciphertext),iv.length);return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),n=>n.toString(16).padStart(2,'0')).join('');};
  h.pendingDigest=await h.terminalDigest();
 },failure);
}
