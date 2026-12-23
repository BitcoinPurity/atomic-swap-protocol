import {installSignetWalletCancellation} from './signet-wallet-cancel.mjs';
import {attachCandidateDispatch} from './signet-candidate-dispatch.mjs';
export async function attachCancelUI(page) {
  await page.evaluate(async()=>{
    const h=window.fundingHarness,root=document.getElementById('signet-cancel-panel');if(!root)throw Error('missing product cancellation panel');
    const {mountSignetCancelUI}=await import('/dist/signet-cancel-ui.js');root.replaceChildren();h.owner=h.wallet;
    h.ui=mountSignetCancelUI({wallet:()=>h.owner,busy:()=>!!h.active,cancel:()=>h.active?.abort(),withReaders:async(signal,use)=>{signal.throwIfAborted();return use(h.readers,signal);},run:async(output,pending,failure,task)=>{h.active=new AbortController();output.textContent=pending;h.ui.update();try{await task(h.active.signal);}catch(e){h.lastUIError=String(e);if(!h.active.signal.aborted)output.textContent=failure;}finally{h.active=null;h.ui.update();}}});
    document.getElementById('signet-wallet-panel').open=true;
  });
}
export async function installCancelUI(page,options={}) {await installSignetWalletCancellation(page,options);await attachCancelUI(page);}
export async function wireCancelUITransport(page) {
  await page.evaluate(async()=>{const h=window.fundingHarness;h.root=(await h.wallet.getSwapFundingCancelCandidates(h.trade))[0];h.endpoint='https://'+h.root.chain+'.example/query';h.delivery={uploads:0,preflight:0,broadcast:0,mode:'stable',failIntent:false,failResult:false};const reader=h.readers[h.root.chain],mtps=new Map();for(const r of Object.values(h.readers)){const get=r.getVerifiedSnapshot.bind(r);r.getVerifiedSnapshot=async(...args)=>{const t=await get(...args);if(!mtps.has(t.chain+'/'+t.tip_hash))mtps.set(t.chain+'/'+t.tip_hash,t.mtp);t.mtp=mtps.get(t.chain+'/'+t.tip_hash);return t;};}reader.getFundingCancelMempoolHint=async(tip,endpoint,txid)=>({source:'signet_core_funding_cancel_mempool_hint',endpoint,txid,wtxid:null,tip_hash:tip.tip_hash,tip_height:tip.height,mempool_sequence:'1',funds_authorized:false,broadcast_authorized:false});});
  await page.evaluate(()=>{
    const h=window.fundingHarness,add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put,transaction=IDBDatabase.prototype.transaction,phases=new WeakMap(),restore=h.restoreWrites;
    IDBDatabase.prototype.transaction=function(...args){const tx=transaction.apply(this,args);if(args[1]==='readwrite'&&args[2]?.durability==='strict'){const state={phase:null};phases.set(tx,state);tx.addEventListener('complete',()=>{if(state.phase)h.timeline.push(state.phase);});}return tx;};
    const write=(method,self,args)=>{const key=args[1];if(typeof key==='string'&&key.startsWith('cancel-replacement/'+h.wallet.id+'/')){const state=phases.get(self.transaction);if(!state)throw Error('UI replacement intent was not strict');state.phase=h.timeline.at(-1)==='sign'?'replacement-signed':'prepared';}return method.apply(self,args);};
    IDBObjectStore.prototype.add=function(...args){return write(add,this,args);};IDBObjectStore.prototype.put=function(...args){return write(put,this,args);};h.restoreWrites=()=>{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;IDBDatabase.prototype.transaction=transaction;restore();};
  });
  await attachCandidateDispatch(page);
}
