import {installSignetCancellationDispatch} from './signet-cancel-dispatch.mjs';
export async function installCancelContinuation(page,options={}) {
  const {unknownAction='preflight',...funding}=options;
  await installSignetCancellationDispatch(page,funding);
  await page.evaluate(async action=>{
    const h=window.fundingHarness;
    if(typeof h.wallet.preflightUnknownFundingCancel!=='function'||typeof h.wallet.broadcastUnknownFundingCancel!=='function')throw Error('missing explicit unknown cancellation continuation');
    if(action==='broadcast') {
      const p=await h.preflight();h.delivery.mode='lost';h.unknown=await h.broadcast(p.attempt_id);
    } else {
      h.delivery.mode='lost';h.unknown=await h.preflight();
    }
    h.delivery.mode='stable';h.continuationApprovals=[];
    h.approveContinuation=request=>{h.continuationApprovals.push(request);return h.approve(request);};
    h.continuePreflight=(id=h.unknown.attempt_id,approve=h.approveContinuation)=>h.wallet.preflightUnknownFundingCancel(h.trade,h.readers,h.endpoint,id,'6',approve);
    h.continueBroadcast=(id,root=h.unknown.attempt_id,approve=h.approveContinuation)=>h.wallet.broadcastUnknownFundingCancel(h.trade,h.readers,h.endpoint,root,id,approve);
  },unknownAction);
}
