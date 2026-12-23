import {installReadySigningIntent} from './signet-ready-intent-browser.mjs';
export async function installReadyPrivateIntent(page,options={}){
 const source=await installReadySigningIntent(page,options);
 await page.evaluate(async()=>{const h=window.fundingHarness;h.localReady=await h.stageReady();const id=h.wallet.id;h.wallet.close();h.privateSlot=h.readySlot.replace('ready/','ready-private/');h.privateSeals=0;h.privateCommitted=false;h.privateMode='normal';h.privateTimeline=[];h.onPrivateSeal=()=>{};h.onPrivatePrepared=()=>{};
  h.privateVerifier={...h.readyVerifier,seal_signet_local_ready(...a){h.privateSeals++;h.privateSeed=a[0];h.privateEntropy=a[5];h.privateTimeline.push('seal:'+h.privateCommitted);let args=a;if(h.privateMode==='nonce'){args=[...a];args[5]=new Uint8Array(a[5]);args[5][0]^=1;}let raw;try{raw=h.w.seal_signet_local_ready(...args);}finally{if(args!==a)args[5].fill(0);}h.privateRaw=raw;h.onPrivateSeal();if(h.privateMode==='throw')throw Error('fixture PRIVATE completion unknown');return h.privateMode==='malformed'?'{}':raw;}};
  h.wallet=await h.W.open(id,h.unlock,h.privateVerifier);h.wallets[h.party]=h.wallet;
  const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;
  const change=(fn,self,v,k)=>{if(k===h.privateSlot){if(self.transaction.durability!=='strict')throw Error('non-strict PRIVATE intent');if(h.privateMode==='intent'||h.privateMode==='completion'&&h.privateSeals>0){self.transaction.abort();throw Error('fixture PRIVATE transaction failure');}if(!h.privateCommitted)self.transaction.addEventListener('complete',()=>{h.privateCommitted=true;h.pendingPrivateBytes=v.ciphertext.byteLength;h.privateTimeline.push('prepared');h.onPrivatePrepared();},{once:true});}return fn.call(self,v,k);};
  IDBObjectStore.prototype.add=function(v,k){return change(add,this,v,k);};IDBObjectStore.prototype.put=function(v,k){return change(put,this,v,k);};
  h.preparePrivate=signal=>h.wallet.prepareSwapReadyPrivate(h.trade,signal);
  h.coldPrivate=async()=>{h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.privateVerifier);h.wallets[h.party]=h.wallet;};
  h.mountPrivateUI=async()=>{const {mountSignetReadyUI}=await import('/dist/signet-ready-ui.js');document.getElementById('signet-ready-panel').replaceChildren();h.owner=h.wallet;h.active=null;h.ui=mountSignetReadyUI({wallet:()=>h.owner,busy:()=>!!h.active,cancel:()=>h.active?.abort(),withReaders:async(s,use)=>use(h.readers,s),run:async(out,pending,failure,task)=>{h.active=new AbortController();out.textContent=pending;h.ui.update();try{await task(h.active.signal);}catch(e){h.privateUIError=String(e);out.textContent=failure;}finally{h.active=null;h.ui.update();}}});document.getElementById('signet-wallet-panel').open=true;};
  const cleanup=h.cleanupReady;h.cleanupPrivate=()=>{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;cleanup();};
 });return source;
}
