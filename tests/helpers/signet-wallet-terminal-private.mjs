import {installUnknownTerminalSignature} from './signet-wallet-terminal-recovery.mjs';
export async function installTerminalPrivate(page,options={}){
 const source=await installUnknownTerminalSignature(page,{advance:40,...options});
 await page.evaluate(async()=>{const h=window.fundingHarness,id=h.wallet.id;h.recoveredControl=await h.recoverControl();h.wallet.close();h.privateCalls=0;h.privateCommitted=false;h.privateMode='normal';h.privateTimeline=[];h.onPrivateSeal=()=>{};h.onPrivatePrepared=()=>{};
  h.privateVerifier={...h.controlVerifier,verify_signet_swap_control(...a){h.privateVerifySeed=a[0];return h.controlVerifier.verify_signet_swap_control(...a);},seal_signet_swap_control(...a){h.privateCalls++;h.privateSeed=a[0];h.privateEntropy=a[4];h.privateTimeline.push('seal:'+h.privateCommitted);if(!h.privateCommitted)throw Error('PRIVATE before strict intent');let raw;if(h.privateMode==='nonce'){const changed=new Uint8Array(a[4]);changed[0]^=1;try{raw=h.w.seal_signet_swap_control(...a.slice(0,4),changed);}finally{changed.fill(0);}}else raw=h.w.seal_signet_swap_control(...a);h.privateRaw=raw;h.onPrivateSeal();if(h.privateMode==='throw')throw Error('fixture PRIVATE result unknown');return h.privateMode==='malformed'?'{}':raw;}};
  h.wallet=await h.W.open(id,h.unlock,h.privateVerifier);h.wallets[h.party]=h.wallet;const {canonicalJson}=await import('/dist/canonical.js');h.privateSlot='terminal-private/'+id+'/'+Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(canonicalJson([h.trade,h.kind])))),n=>n.toString(16).padStart(2,'0')).join('');
  const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put;
  const write=(fn,self,v,k)=>{if(k===h.privateSlot){if(self.transaction.durability!=='strict')throw Error('non-strict PRIVATE intent');if(h.privateMode==='intent'||h.privateMode==='completion'&&h.privateCalls>0){self.transaction.abort();throw Error('fixture PRIVATE write failure');}if(h.privateCalls===0)self.transaction.addEventListener('complete',()=>{h.privateCommitted=true;h.pendingPrivateBytes=v.ciphertext.byteLength;h.privateTimeline.push('prepared');h.onPrivatePrepared();},{once:true});}return fn.call(self,v,k);};
  IDBObjectStore.prototype.add=function(v,k){return write(add,this,v,k);};IDBObjectStore.prototype.put=function(v,k){return write(put,this,v,k);};
  h.restorePrivateWrites=()=>{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;};
  h.preparePrivate=(approve=()=>true,signal)=>h.wallet.prepareRecoveredSwapControlPrivate(h.trade,h.kind,approve,signal);
  h.coldPrivate=async()=>{h.wallet.close();h.wallet=await h.W.open(id,h.unlock,h.privateVerifier);h.wallets[h.party]=h.wallet;};
  h.cleanupPrivate=()=>{h.restorePrivateWrites();h.cleanupControl();};
 });return source;
}
