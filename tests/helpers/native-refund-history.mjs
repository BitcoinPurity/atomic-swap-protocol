import {managedEnvironment} from './managed-refunds.mjs';
import {recoveryDigest} from './browser-recovery-approval.mjs';

export async function nativeRefundHistory(side='SELL',party='maker',leg='first',replacement=false,admission='replacement'){
 const e=await managedEnvironment(side,party,leg);await e.stage();await e.dispatch();
 if(replacement){await e.stage(true);await e.dispatch();}
 const {snapshot,revision}=await e.writer.read();
 const {emergency_refunds:candidates,emergency_refund_attempts:attempts,emergency_refund_deliveries:deliveries}=snapshot.private_material;
 const coreOutpoint=(hint,chain,prior)=>({...hint,source:'core_outpoint_hint',node_version:chain==='bitcoin'?'310100':'290400',
  mempool_sequence:'1',rbf:'always',mempool_utxo:prior?null:hint.chain_utxo,
  spend:prior?{txid:prior.txid,wtxid:prior.wtxid,raw_hex:prior.raw_hex}:null});
 const corePackage=(hint,prior)=>({source:'core_mempool_package_hint',txid:prior.txid,tip_hash:hint.tip_hash,tip_height:hint.tip_height,
  tip_mtp:hint.tip_mtp,tip_chainwork:hint.tip_chainwork,node_version:hint.node_version,mempool_sequence:hint.mempool_sequence,
  rbf:'always',base_fee_sat:prior.fee_sat,package_fee_sat:prior.fee_sat,package_count:'1',funds_authorized:false,broadcast_authorized:false});
 for(const [index,candidate] of candidates.entries()){
  const {review,record}=candidate.body,attempt=attempts[index],body=attempt.body,assessment=body.assessment;
  for(const observation of [review.plan.funding_observation,record.funding_observation,assessment.record.funding_observation])observation.source='browser_header_proof';
  assessment.node_hint.source='core_policy_hint';assessment.node_hint.mempool_acceptance='allowed';
  if(index){
   review.predecessor.context=candidates[index-1].context;
   review.node_hint=coreOutpoint(review.node_hint,review.chain,review.predecessor);
   review.package_hint=corePackage(review.node_hint,review.predecessor);
  }else review.node_hint=coreOutpoint(review.node_hint,review.chain);
  body.node_hint=coreOutpoint(body.node_hint,review.chain,index&&admission==='replacement'?review.predecessor:null);
  if(index&&admission==='replacement'){body.admission='replacement';body.package_hint=corePackage(body.node_hint,review.predecessor);}
  candidate.context=recoveryDigest(index?'Purity/BrowserRefundReplacement/v1':'Purity/BrowserEmergencyRefund/v1',review);
  body.candidate_context=candidate.context;
  attempt.context=recoveryDigest(index?'Purity/BrowserRefundReplacementDispatch/v1':'Purity/BrowserEmergencyRefundDispatch/v1',body);
  deliveries[index].attempt_context=attempt.context;
 }
 return {snapshot,revision,epoch:e.writer.epoch};
}
