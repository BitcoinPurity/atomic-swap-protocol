import {installReadyPrivateIntent} from './signet-ready-private-intent.mjs';
export async function installReadyPrivateContinuation(page,options={}){
 await installReadyPrivateIntent(page,options);
 await page.evaluate(async()=>{const h=window.fundingHarness;h.privateMode='throw';await h.preparePrivate().then(()=>{throw Error('fixture must retain original unknown');},()=>{});h.privateMode='normal';h.originalPrivate=(await h.readyAccess.rows()).find(([k])=>k===h.privateSlot);h.originalPrivatePlain=await h.readyAccess.decode(...h.originalPrivate);const id=h.wallet.id;h.wallet.close();h.contSlot=h.privateSlot.replace('ready-private/','ready-private-continuation/');h.contSeals=0;h.contMode='normal';h.contCommitted=false;h.contTimeline=[];h.onContinuationPrepared=()=>{};h.onContinuationSeal=()=>{};
  h.contVerifier={...h.privateVerifier,seal_signet_local_ready(...a){h.contSeals++;h.contSeed=a[0];h.contEntropy=a[5];h.contTimeline.push('seal:'+h.contCommitted);let args=a;if(h.contMode==='nonce'){args=[...a];args[5]=new Uint8Array(a[5]);args[5][0]^=1;}let raw;try{raw=h.w.seal_signet_local_ready(...args);}finally{if(args!==a)args[5].fill(0);}h.onContinuationSeal();if(h.contMode==='throw')throw Error('fixture continuation completion unknown');return h.contMode==='malformed'?'{}':raw;}};
  h.wallet=await h.W.open(id,h.unlock,h.contVerifier);h.wallets[h.party]=h.wallet;
  const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put,change=(fn,self,v,k)=>{if(k===h.contSlot){if(self.transaction.durability!=='strict')throw Error('non-strict continuation');if(h.contMode==='intent'||h.contMode==='completion'&&h.contSeals>0){self.transaction.abort();throw Error('fixture continuation commit failure');}if(!h.contCommitted)self.transaction.addEventListener('complete',()=>{h.contCommitted=true;h.contPendingBytes=v.ciphertext.byteLength;h.contTimeline.push('prepared');h.onContinuationPrepared();},{once:true});}return fn.call(self,v,k);};
  IDBObjectStore.prototype.add=function(v,k){return change(add,this,v,k);};IDBObjectStore.prototype.put=function(v,k){return change(put,this,v,k);};
  h.continueReady=(approve=()=>true,signal)=>h.wallet.prepareSwapReadyPrivateContinuation(h.trade,approve,signal);
  h.coldContinuation=async()=>{h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.contVerifier);h.wallets[h.party]=h.wallet;};
  const cleanup=h.cleanupPrivate;h.cleanupContinuation=()=>{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;cleanup();};
 });
}
