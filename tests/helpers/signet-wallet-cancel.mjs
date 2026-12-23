import {installSignetFundingUI} from './signet-funding-ui.mjs';
export async function installSignetWalletCancellation(page,options={}){
 const {inputCount=1,...fundingOptions}=options;await installSignetFundingUI(page,fundingOptions);
 await page.evaluate(async inputCount=>{
  const h=window.fundingHarness;
  if(typeof h.wallet.stageSwapFundingCancel!=='function'||typeof h.wallet.getSwapFundingCancel!=='function')throw Error('missing wallet Signet funding cancellation');
  const own=await h.wallet.getSwapReady(h.trade),peer=await h.wallet.getSwapPeerReady(h.trade),pair=h.party===h.initiator?[JSON.parse(own.event_json),JSON.parse(peer.inner_event_json)]:[JSON.parse(peer.inner_event_json),JSON.parse(own.event_json)],chain=h.watch.ownership[h.watch.ownership.local_leg].chain;
  const locators=[h.locator];
  if(inputCount>1){const reader=h.readers[chain],base=h.locator.outpoint_txid,aliases=new Set();for(let i=1;i<inputCount;i++){const txid=(1000+i).toString(16).padStart(64,'0');aliases.add(txid);locators.push({...h.locator,outpoint_txid:txid,ancestry:h.locator.ancestry.map(a=>({...a,txid}))});}
   const proof=reader.verifyIsolatedInput.bind(reader),point=reader.getConfirmedOutpoint.bind(reader),hints=reader.getOutpointStatusHints.bind(reader);
   reader.verifyIsolatedInput=async(tip,other,opposite,locator,...args)=>{if(!aliases.has(locator.outpoint_txid))return proof(tip,other,opposite,locator,...args);return {...await proof(tip,other,opposite,h.locator,...args),outpoint_txid:locator.outpoint_txid};};
   reader.getConfirmedOutpoint=async(tip,script,height,txid,...args)=>{if(!aliases.has(txid))return point(tip,script,height,txid,...args);const r=await point(tip,script,height,base,...args);return {...r,output:{...r.output,txid}};};
   reader.getOutpointStatusHints=async(tip,txid,...args)=>aliases.has(txid)?(await hints(tip,base,...args)).map(v=>({...v,txid})):hints(tip,txid,...args);
  }
  const preview=await h.wallet.prepareFunding(chain,h.readers,locators,h.inputPolicy,{context:h.contexts[h.party],leg:h.watch.ownership.local_leg,...h.fees,initiator_ready:pair[0],participant_ready:pair[1]});
  await h.wallet.freezeFunding(preview);
  const first=await h.wallet.getSwapPeerFundingNotice(h.trade),signed=await h.wallet.stageFundingSignature(preview,h.policy,()=>true,first?{first_notice:JSON.parse(first.event_json),creation_height:'327131'}:undefined);
  const id=h.wallet.id;h.wallet.close();h.cancelMode={pool:true,rbf:'always',fee:'1000',spender:'original',sign:'ok',complete:true};h.cancelCalls={sign:0,approval:0};h.timeline=[];
  const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put,transaction=IDBDatabase.prototype.transaction,phases=new WeakMap();
  IDBDatabase.prototype.transaction=function(...args){const tx=transaction.apply(this,args);if(args[1]==='readwrite'&&args[2]?.durability==='strict'){const state={phase:null};phases.set(tx,state);tx.addEventListener('complete',()=>{if(state.phase)h.timeline.push(state.phase);});}return tx;};
  function observe(method,self,args){const [value,key]=args;if(typeof key==='string'&&key.startsWith('funding-cancel/'+id+'/')){const phase=method===add?'prepared':'signed';if(phase==='signed'&&!h.cancelMode.complete){self.transaction.abort();throw Error('fixture completion unavailable');}const state=phases.get(self.transaction);if(!state)throw Error('cancellation write was not strict');state.phase=phase;}return method.apply(self,args);}
  IDBObjectStore.prototype.add=function(...args){return observe(add,this,args);};IDBObjectStore.prototype.put=function(...args){return observe(put,this,args);};h.restoreWrites=()=>{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;IDBDatabase.prototype.transaction=transaction;};
  const verifier={...h.w,sign_signet_funding_cancel(...args){h.cancelCalls.sign++;if(h.timeline.at(-1)!=='prepared')throw Error('intent was not committed before signing');h.timeline.push('sign');if(h.cancelMode.sign==='throw')throw Error('fixture signer outcome unknown');const out=JSON.parse(h.w.sign_signet_funding_cancel(...args));if(h.cancelMode.sign==='race')h.racing=h.addJournalInput();if(h.cancelMode.sign==='corrupt')out.signed_tx_hex=out.signed_tx_hex.slice(0,-2)+'01';return JSON.stringify(out);}};
  h.wallet=await h.W.open(id,h.unlock,verifier);h.wallets[h.party]=h.wallet;
  const reader=h.readers[chain],hint=reader.getOutpointStatusHints.bind(reader),pool=reader.getFundingMempoolHint.bind(reader);
  reader.getOutpointStatusHints=async(...args)=>{const hs=await hint(...args);return hs.map(v=>({...v,chain_utxo:h.cancelMode.spender==='confirmed'?null:v.chain_utxo,mempool_utxo:h.cancelMode.pool?null:v.mempool_utxo,spending_txid:h.cancelMode.spender==='foreign'?'ff'.repeat(32):h.cancelMode.pool?signed.template.txid:null}));};
  reader.getFundingMempoolHint=async(...args)=>({...await pool(...args),wtxid:h.cancelMode.pool?signed.wtxid:null});
  reader.getFundingPackageHint=async(tip,endpoint,txid)=>({source:'signet_core_funding_package_hint',endpoint,txid,wtxid:signed.wtxid,tip_hash:tip.tip_hash,tip_height:tip.height,node_version:chain==='bitcoin'?'310100':'290400',rbf:h.cancelMode.rbf,mempool_sequence:'1',base_fee_sat:'1000',base_vsize:signed.vsize,package_fee_sat:h.cancelMode.fee,package_vsize:h.cancelMode.fee==='1000'?signed.vsize:String(Number(signed.vsize)+100),package_count:h.cancelMode.fee==='1000'?'1':'2',modified_package_fee_sat:h.cancelMode.fee,replacement_fee_floor_sat:h.cancelMode.fee,funds_authorized:false,broadcast_authorized:false,secret_exposure_authorized:false});
  h.cancelParameters={fee_sat:'5000',local_fee_cap:'20000',min_fee_increment_sat:'1000',local_min_net_amount:'546',max_tip_age_seconds:'30'};h.original=signed;
  h.cancel=approve=>h.wallet.stageSwapFundingCancel(h.trade,h.readers,h.cancelParameters,approve??(request=>{h.cancelCalls.approval++;h.approved=request;return true;}));
  h.addJournalInput=async()=>{const db=await new Promise((resolve,reject)=>{const q=indexedDB.open('purity-signet-wallet-v1');q.onsuccess=()=>resolve(q.result);q.onerror=()=>reject(q.error);});try{await new Promise((resolve,reject)=>{const tx=db.transaction('funding','readwrite',{durability:'strict'});tx.objectStore('funding').add(true,'input/'+id+'/'+'fe'.repeat(32));tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});}finally{db.close();}};
  for(const reader of Object.values(h.readers)){const recheck=reader.recheckVerifiedTip.bind(reader);reader.recheckVerifiedTip=async(...args)=>{if(h.racing)await h.racing;return recheck(...args);};}
 },inputCount);
}
