import {installCancelReplacement} from './signet-cancel-replacement.mjs';
export async function installCandidateDispatch(page,options={}) {
  const {legacy='none',...base}=options;await installCancelReplacement(page,base);
  await page.evaluate(async legacy=>{
    const h=window.fundingHarness;if(typeof h.wallet.preflightFundingCancelCandidate!=='function'||typeof h.wallet.broadcastFundingCancelCandidate!=='function'||typeof h.wallet.getSwapFundingCancelCandidateSubmissions!=='function')throw Error('missing latest-candidate cancellation dispatch');
    if(legacy==='unknown'){h.delivery.mode='lost';await h.preflight();h.delivery.mode='stable';}
    if(legacy==='accepted'){const p=await h.preflight();await h.broadcast(p.attempt_id);}
    h.latest=await h.replace();
  },legacy);
  await attachCandidateDispatch(page);
}
export async function attachCandidateDispatch(page) {
  await page.evaluate(async()=>{
    const h=window.fundingHarness;
    h.latest=(await h.wallet.getSwapFundingCancelCandidates(h.trade)).at(-1);h.candidateApprovals=[];h.candidateTrace=[];
    const add=IDBObjectStore.prototype.add,put=IDBObjectStore.prototype.put,transaction=IDBDatabase.prototype.transaction,phases=new WeakMap(),restore=h.restoreWrites;
    IDBDatabase.prototype.transaction=function(...args){const t=transaction.apply(this,args);if(args[1]==='readwrite'&&args[2]?.durability==='strict'){const state={phase:null};phases.set(t,state);t.addEventListener('complete',()=>{if(state.phase)h.candidateTrace.push(state.phase);});}return t;};
    const write=(method,self,args)=>{const key=args[1];if(typeof key==='string'&&key.startsWith('cancel-candidate-attempt/'+h.wallet.id+'/')){const state=phases.get(self.transaction);if(!state)throw Error('candidate attempt not strict');state.phase=method===add?'attempt':'result';if(state.phase==='attempt'&&h.delivery.failIntent||state.phase==='result'&&h.delivery.failResult){self.transaction.abort();throw Error('modeled candidate persistence failure');}}return method.apply(self,args);};
    IDBObjectStore.prototype.add=function(...args){return write(add,this,args);};IDBObjectStore.prototype.put=function(...args){return write(put,this,args);};h.restoreWrites=()=>{IDBObjectStore.prototype.add=add;IDBObjectStore.prototype.put=put;IDBDatabase.prototype.transaction=transaction;restore();};
    const reader=h.readers[h.root.chain];const transport=async(action,tip,endpoint,request,save,signal)=>{
      signal?.throwIfAborted();reader.assertCurrentSnapshot(tip);const latest=(await h.wallet.getSwapFundingCancelCandidates(h.trade)).at(-1);
      if(request.txid!==latest.cancel_txid||request.wtxid!==latest.cancel_wtxid||h.w.signet_funding_mempool_wtxid(request.raw,request.txid)!==request.wtxid)throw Error('wrong candidate raw');
      h.delivery[action]++;const wire={endpoint,chain:tip.chain,tip_hash:tip.tip_hash,tip_height:tip.height,txid:request.txid,wtxid:request.wtxid,vsize:request.vsize,fee_sat:request.fee_sat};
      await save({...wire,...(action==='preflight'?{blocks:request.blocks}:{})});
      if(h.delivery.mode==='tip-after-callback')throw Error('modeled candidate tip changed');
      const view=await h.wallet.getSwapFundingCancelCandidateSubmissions(h.trade),last=view.attempts.at(-1);if(last.status!=='unknown'||last.scope.txid!==request.txid||h.candidateTrace.at(-1)!=='attempt')throw Error('candidate disclosed before durable intent');
      h.delivery.uploads++;h.candidateTrace.push('upload:'+action);if(h.delivery.mode==='lost')throw Error('modeled candidate response lost');
      const {chain:_,...w}=wire,common={...w,source:action==='preflight'?'signet_core_funding_cancel_policy_hint':'signet_core_funding_cancel_submission',funds_authorized:false,broadcast_authorized:false};
      const response=action==='preflight'?{...common,requested_blocks:request.blocks,estimate:{blocks:request.blocks,sat_per_kvb:'2000'},mempool_acceptance:h.delivery.mode==='rejected'?'rejected':'allowed'}:{...common,state:h.delivery.mode==='unknown'?'unknown':h.delivery.mode==='rejected'?'rejected':'accepted',...(h.delivery.mode==='rejected'?{reason:'node',code:-26}:{})};if(h.delivery.mode==='bad-response')response.wtxid='ff'.repeat(32);return response;
    };
    reader.preflightFundingCancel=(...args)=>transport('preflight',...args);reader.broadcastFundingCancel=(...args)=>transport('broadcast',...args);
    h.ackIds=async()=>{const v=await h.wallet.getSwapFundingCancelCandidateSubmissions(h.trade);return [...v.legacy,...v.attempts].filter(x=>x.status==='unknown'||x.action==='broadcast'&&x.status==='accepted').map(x=>x.attempt_id).sort();};
    h.approveCandidate=request=>{h.candidateApprovals.push(request);return true;};
    h.candidatePreflight=async(approve=h.approveCandidate,ack,request_digest=h.latest.request_digest)=>h.wallet.preflightFundingCancelCandidate(h.trade,h.readers,h.endpoint,request_digest,ack??await h.ackIds(),'6',approve);
    h.candidateBroadcast=async(id,approve=h.approveCandidate,ack,request_digest=h.latest.request_digest)=>h.wallet.broadcastFundingCancelCandidate(h.trade,h.readers,h.endpoint,request_digest,ack??await h.ackIds(),id,approve);
  });
}
