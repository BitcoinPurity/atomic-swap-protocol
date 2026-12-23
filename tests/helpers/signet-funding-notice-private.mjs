import {installUnknownFundingNoticeSignature} from './signet-funding-notice-signature-recovery.mjs';
export async function installRecoveredFundingNoticePrivate(page,options={}){
 const source=await installUnknownFundingNoticeSignature(page,options);
 await page.evaluate(async()=>{const h=window.fundingHarness;h.recoveredNotice=await h.recoverNotice();h.recoveryBeforePrivate=await h.wallet.getSwapFundingNoticeIntent(h.trade);const id=h.wallet.id;h.wallet.close();
  h.privateMode='normal';h.privateSeals=0;h.privateCommitted=false;h.privateTimeline=[];h.onPrivatePrepared=()=>{};h.onPrivateSeal=()=>{};
  h.privateVerifier={...h.noticeRecoveryVerifier,seal_signet_local_funding_notice(...a){h.privateSeals++;h.privateSeed=a[0];h.privateEntropy=a[4];h.privateTimeline.push('seal:'+h.privateCommitted);let args=a;if(h.privateMode==='nonce'){args=[...a];args[4]=new Uint8Array(a[4]);args[4][0]^=1;}let raw;try{raw=h.w.seal_signet_local_funding_notice(...args);}finally{if(args!==a)args[4].fill(0);}h.privateRaw=raw;h.onPrivateSeal();if(h.privateMode==='throw')throw Error('fixture private result unknown');return h.privateMode==='malformed'?'{}':raw;}};
  h.wallet=await h.W.open(id,h.unlock,h.privateVerifier);h.wallets[h.party]=h.wallet;h.privateSlot=h.noticeSlot.replace('local-funding-notice/','funding-notice-private/');
  const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;
  const change=(fn,self,v,k)=>{if(k===h.privateSlot){if(self.transaction.durability!=='strict')throw Error('PRIVATE intent not strict');if(h.privateMode==='intent'||h.privateMode==='completion'&&h.privateSeals>0){self.transaction.abort();throw Error('fixture private write failed');}if(!h.privateCommitted)self.transaction.addEventListener('complete',()=>{h.privateCommitted=true;h.privatePendingBytes=v.ciphertext.byteLength;h.privateTimeline.push('prepared');h.onPrivatePrepared();},{capture:true,once:true});}return fn.call(self,v,k);};
  IDBObjectStore.prototype.add=function(v,k){return change(add,this,v,k);};IDBObjectStore.prototype.put=function(v,k){return change(put,this,v,k);};
  h.preparePrivate=(approve=()=>true,signal)=>h.wallet.prepareRecoveredSwapFundingNoticePrivate(h.trade,approve,signal);
  h.coldPrivate=async()=>{h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.privateVerifier);h.wallets[h.party]=h.wallet;};
  h.cleanupPrivate=()=>{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;h.cleanupNotice();};
 });return source;
}
