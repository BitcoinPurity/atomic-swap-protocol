import {installSignetWalletCancellation} from './signet-wallet-cancel.mjs';
export async function installSignetCancellationDispatch(page,options={}){
 const {electrum=false,...funding}=options;
 await installSignetWalletCancellation(page,funding);
 await page.evaluate(async electrum=>{
  const h=window.fundingHarness;
  if(typeof h.wallet.preflightSwapFundingCancel!=='function'||typeof h.wallet.broadcastSwapFundingCancel!=='function'||typeof h.wallet.getSwapFundingCancelSubmissions!=='function')throw Error('missing wallet cancellation dispatch');
  if(electrum){
   const {PUBLIC_SIGNET_ELECTRUM}=await import('/dist/signet-electrum.js');
   h.cancelMode.pool=false;
   h.cancelMode.position='absent';
   for(const [chain,reader] of Object.entries(h.readers)){
    const endpoint=PUBLIC_SIGNET_ELECTRUM[chain],snapshot=reader.getVerifiedSnapshot.bind(reader),hints=reader.getOutpointStatusHints.bind(reader);
    Object.defineProperty(reader,'electrumEndpoint',{value:endpoint});
    reader.getVerifiedSnapshot=async(...args)=>{const tip=await snapshot(...args);tip.sources=[endpoint];return tip;};
    reader.getOutpointStatusHints=async(...args)=>(await hints(...args)).slice(0,1).map(value=>({...value,endpoint,
     source:'signet_public_outpoint_hint',mempool_sequence:null}));
    reader.getIndexedTransactionPosition=async(tip,script,txid,signal)=>{
     signal?.throwIfAborted();
     if(txid===h.staged?.cancel_txid&&script===h.staged.return_script)
      return {height:null,block_hash:null,mempool:h.cancelMode.cancelPosition==='mempool',available:false};
     if(txid!==h.original.template.txid||script!==h.watch.ownership[h.watch.ownership.local_leg].script_pubkey)
      throw Error('unexpected indexed transaction lookup');
     return {height:h.cancelMode.position==='confirmed'?tip.height:null,block_hash:h.cancelMode.position==='confirmed'?tip.tip_hash:null,
      mempool:h.cancelMode.position==='mempool',available:false};
    };
    reader.getFundingCancelMempoolHint=async(tip,endpoint,txid)=>({source:'signet_public_funding_cancel_mempool_hint',endpoint,txid,
     wtxid:h.staged.cancel_wtxid,tip_hash:tip.tip_hash,tip_height:tip.height,mempool_sequence:null,funds_authorized:false,broadcast_authorized:false});
    reader.getFundingPackageHint=()=>{throw Error('unexpected service policy request');};
   }
  }
  await h.wallet.stageSwapAbort(h.trade,'USER_ABORT','300',()=>true);h.staged=await h.cancel();
  h.endpoint=h.readers[h.original.template.chain].electrumEndpoint??'https://'+h.original.template.chain+'.example/query';h.delivery={uploads:0,preflight:0,broadcast:0,approvals:0,mode:'stable',failIntent:false,failResult:false,race:false};h.dispatchTrace=[];
  const mtps=new Map();for(const [chain,reader] of Object.entries(h.readers)){const get=reader.getVerifiedSnapshot.bind(reader),recheck=reader.recheckVerifiedTip.bind(reader);reader.getVerifiedSnapshot=async(...args)=>{const tip=await get(...args),key=chain+'/'+tip.tip_hash;if(!mtps.has(key))mtps.set(key,tip.mtp);tip.mtp=mtps.get(key);return tip;};reader.recheckVerifiedTip=async(...args)=>{if(h.delivery.race&&h.dispatchTrace.includes('attempt')&&!h.raced){h.raced=true;await h.addJournalInput();}return recheck(...args);};}
  const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put,transaction=IDBDatabase.prototype.transaction,phases=new WeakMap(),restore=h.restoreWrites;
  IDBDatabase.prototype.transaction=function(...args){const tx=transaction.apply(this,args);if(args[1]==='readwrite'&&args[2]?.durability==='strict'){const p={value:null};phases.set(tx,p);tx.addEventListener('complete',()=>{if(p.value)h.dispatchTrace.push(p.value);});}return tx;};
  function write(method,self,args){const key=args[1];if(typeof key==='string'&&key.startsWith('cancel-attempt/'+h.wallet.id+'/')){const p=phases.get(self.transaction);if(!p)throw Error('cancel attempt must use strict transaction');const phase=method===add?'attempt':'result';if((phase==='attempt'&&h.delivery.failIntent)||(phase==='result'&&h.delivery.failResult)){self.transaction.abort();throw Error('fixture cancel persistence unavailable');}p.value=phase;}return method.apply(self,args);}
  IDBObjectStore.prototype.add=function(...args){return write(add,this,args);};IDBObjectStore.prototype.put=function(...args){return write(put,this,args);};h.restoreWrites=()=>{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;IDBDatabase.prototype.transaction=transaction;restore();};
  const reader=h.readers[h.original.template.chain];
  const transport=async(action,tip,endpoint,request,save,signal,guard)=>{
   signal?.throwIfAborted();reader.assertCurrentSnapshot(tip);h.delivery[action]++;
   if(electrum&&action!=='broadcast')throw Error('unexpected Electrum server preflight');
   if(h.w.signet_funding_mempool_wtxid(request.raw,request.txid)!==request.wtxid||request.txid!==h.staged.cancel_txid||request.wtxid!==h.staged.cancel_wtxid)throw Error('wrong signed cancellation candidate');
   const wire={endpoint,chain:tip.chain,tip_hash:tip.tip_hash,tip_height:tip.height,txid:request.txid,wtxid:request.wtxid,vsize:request.vsize,fee_sat:request.fee_sat};
   await save(Object.freeze({...wire,...(action==='preflight'?{blocks:request.blocks}:{})}));
   if(h.delivery.mode==='tip-after-callback')throw Error('fixture tip recheck failed after durable attempt');
   const history=await h.wallet.getSwapFundingCancelSubmissions(h.trade),last=history.at(-1);if(last.status!=='unknown'||last.action!==action||last.scope.txid!==request.txid||h.dispatchTrace.at(-1)!=='attempt')throw Error('raw uploaded before durable unknown attempt');
   if(electrum)guard();
   h.delivery.uploads++;h.dispatchTrace.push('upload:'+action);if(h.delivery.mode==='lost')throw Error('fixture reply lost after upload');
   const {chain: _chain,...responseWire}=wire;const exact={...responseWire,source:electrum?'signet_electrum_funding_cancel_submission':action==='preflight'?'signet_core_funding_cancel_policy_hint':'signet_core_funding_cancel_submission',funds_authorized:false,broadcast_authorized:false};
   const result=action==='preflight'?{...exact,requested_blocks:request.blocks,estimate:{blocks:request.blocks,sat_per_kvb:'2000'},mempool_acceptance:h.delivery.mode==='rejected'?'rejected':'allowed'}:{...exact,state:h.delivery.mode==='unknown'?'unknown':h.delivery.mode==='rejected'?'rejected':'accepted',...(h.delivery.mode==='rejected'?{reason:'node',code:-26}:{})};
   if(h.delivery.mode==='bad-response')result.wtxid='ff'.repeat(32);return result;
  };
  reader.preflightFundingCancel=(tip,endpoint,request,save,signal)=>transport('preflight',tip,endpoint,request,save,signal);
  reader.broadcastFundingCancel=(tip,endpoint,request,save,signal,guard)=>transport('broadcast',tip,endpoint,request,save,signal,guard);
  h.approve=request=>{if(Object.hasOwn(request,'raw'))throw Error('raw in user approval');h.delivery.approvals++;h.dispatchApproval=request;return true;};
  h.preflight=approve=>h.wallet.preflightSwapFundingCancel(h.trade,h.readers,h.endpoint,'6',approve??h.approve);
  h.broadcast=(id,approve)=>h.wallet.broadcastSwapFundingCancel(h.trade,h.readers,h.endpoint,id,approve??h.approve);
 },electrum);
}
