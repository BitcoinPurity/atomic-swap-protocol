import {prepareOwnedFeeSend} from './wallet-funding-fee-send.mjs';
import {provisionTwoLeg} from './wallet-two-leg.mjs';
import {fundingPolicy} from './funding-review.mjs';
export async function prepareWalletCancellation(page,service,side='SELL'){
 await prepareOwnedFeeSend(page,service,side,'maker');
 await page.exposeFunction('mineWalletCancellation',({chain,record,now,contract})=>{
  const location=service.mineFunding(chain,record.signed_tx_hex,record.txid,Number(now)-3600);
  service.setCancellationIndex(chain,now,record,contract);return location;
 });
 await page.evaluate(()=>{const f=walletFunding,o=ownedFee;const original=f.journal.withWriter.bind(f.journal);f.journal.withWriter=job=>original(w=>{o.writer=w;return job(w);});o.cancel=async actions=>{const candidate=await o.stage(actions,'CANCEL');await actions.dispatchFundingFee({...o.dispatch,approve:()=>true,approveDisclosure:()=>true});const {snapshot}=await o.writer.read(),contract={script_pubkey:snapshot.runtime.watch.legs.first.script_pubkey,txid:snapshot.private_material.frozen_funding.txid},location=await mineWalletCancellation({chain:o.chain,record:o.record,now:f.now,contract}),binding=await f.wallet.getBinding(f.id),uncertainty=binding.terms.risk.clock_uncertainty_seconds;return {candidate_context:candidate.context,location,parameters:{chain:{min_confirmations:'1',min_chainwork_delta:'2',max_recent_reorg_depth:'0',max_age:'30'},max_clock_uncertainty:String(BigInt(uncertainty)*2n),clock_uncertainty_seconds:uncertainty,recent_reorg_depth:'0'}};};});
}

export async function prepareWalletParticipantCancellation(page,service,side='SELL'){
 await provisionTwoLeg(page,service,side,'taker');
 await page.exposeFunction('setCancellationPool',(chain,value)=>service.setFeeFunding(chain,value));
 await page.exposeFunction('setCancellationSummary',record=>service.setFundingSummary(record));
 await page.exposeFunction('mineParticipantCancellation',({chain,record,now,contract})=>{
  const location=service.mineFunding(chain,record.signed_tx_hex,record.txid,Number(now)-3600);
  service.setCancellationIndex(chain,now,record,contract);return location;
 });
 await page.evaluate(policy=>{const f=walletFunding,t=makerAccept,original=f.peerJournal.withWriter.bind(f.peerJournal);f.peerJournal.withWriter=job=>original(w=>{f.cancelWriter=w;return job(w);});window.participantCancellation={run:async job=>{const stop=new AbortController();await f.runTwoLeg(policy,'success',{signal:stop.signal,observe:async(s,a)=>{
 const wallet=f.peerWallet,id=f.peerId,binding=await wallet.getBinding(id),chain=binding.terms.second.chain_profile===binding.bitcoin_profile?'bitcoin':'purity',pub=await wallet.getSession(id),context={...t.context,order:JSON.parse(t.order.order_json),take:JSON.parse(t.take.take_json),accept:JSON.parse(t.record.accept_json)},funding=(await wallet.getSigningHistory(id)).entries.find(e=>e.body.operation==='SIGN_FUNDING'),request=JSON.parse(funding.body.request_json),parent=JSON.parse(t.w.finalize_swap_funding(JSON.stringify(context),funding.body.request_json,funding.body.unsigned_tx_hex,JSON.stringify(JSON.parse(funding.result_json).signatures),pub[chain].pubkey));
 await setCancellationPool(chain,{parent,inputs:request.inputs,change_script:request.change_script});const fee_policy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'100000',require_estimate:false},candidate=await a.stageFundingFee({kind:'CANCEL',local_abort:true,fee_policy,fee_cap:'10000',min_fee_increment_sat:'1000',min_net_amount:'546',max_quote_age_seconds:'30',input_locators:f.locators[chain],approveFee:()=>true,approveSigning:()=>true}),entry=(await wallet.getSigningHistory(id)).entries.find(e=>e.body.operation==='SIGN_FUNDING_FEE'),packet=JSON.parse(entry.body.request_json),record=JSON.parse(t.w.finalize_browser_funding_fee(JSON.stringify(context),packet.frozen_request_json,pub.identity_pubkey,packet.frozen_at_utc,packet.parameters_json,entry.body.unsigned_tx_hex,JSON.stringify(JSON.parse(entry.result_json).signatures)));
 await setCancellationSummary(record);await a.dispatchFundingFee({candidate_context:candidate.context,fee_policy,max_fee_sat:'10000',min_fee_increment_sat:'1000',max_quote_age_seconds:'30',approve:()=>true,approveDisclosure:()=>true});const {snapshot}=await f.cancelWriter.read(),contract={script_pubkey:snapshot.runtime.watch.legs.second.script_pubkey,txid:snapshot.private_material.frozen_funding.txid},location=await mineParticipantCancellation({chain,record,now:f.now,contract}),uncertainty=binding.terms.risk.clock_uncertainty_seconds;await job({actions:a,wallet,id,writer:f.cancelWriter,source:{candidate_context:candidate.context,location,parameters:{chain:{min_confirmations:'1',min_chainwork_delta:'2',max_recent_reorg_depth:'0',max_age:'30'},max_clock_uncertainty:String(BigInt(uncertainty)*2n),clock_uncertainty_seconds:uncertainty,recent_reorg_depth:'0'}}});stop.abort();}});}};},fundingPolicy);
}
