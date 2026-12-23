import {fundingConsent} from './wallet-funding-transport-dialog.js';
import {walletSigningDigest,type WalletSigningApproval} from './wallet-signing.js';
import type {WalletFundingFeeTransportOptions} from './wallet-funding-fee-transport.js';
import type {WalletFundingFeeCandidate,WalletFundingFeeOptions} from './wallet-funding-fee.js';
export function approveFeeCandidate(q:Parameters<WalletFundingFeeOptions['approveFee']>[0],signal:AbortSignal){
 if(q.operation!=='STAGE_FUNDING_FEE'||typeof q.review.expires_at_utc!=='string')throw Error('Could not verify the fee candidate review');
 return fundingConsent('Save your fee candidate','CPFP spends the original change output. Canceling funding ends the swap, but the original funding transaction can still confirm. Keep monitoring and retain the ability to refund. Releasing inventory still requires separate confirmation evidence. This action saves the candidate locally.',[['Candidate digest',q.context],['Current fees and chain evidence',JSON.stringify(q.review)]],q.review.expires_at_utc,signal);
}
export async function approveFeeSigning(q:WalletSigningApproval,signal:AbortSignal){
 if(q.operation!=='SIGN_FUNDING_FEE'||q.body.operation!==q.operation||q.body.binding_id!==q.binding.binding_id||q.context!==await walletSigningDigest(q.body)||q.funds_authorized!==false||q.broadcast_authorized!==false)throw Error('Could not verify fee signing approval');
 const packet=JSON.parse(q.body.request_json),p=JSON.parse(packet.parameters_json);
 return fundingConsent('Sign your fee transaction','Approve only a signature for the fee transaction template below. Broadcast, secret disclosure, and inventory release are outside this approval.',[['kind',p.kind],['Your role',q.binding.role],['Original trade',q.binding.trade_id],['Exact template txid',String(q.body.template.txid)],['Fee',p.fee_sat],['Fee cap',q.body.max_fee_sat],['Approval digest',q.context]],q.body.expires_at_utc,signal);
}
export const approveFeeDisclosure:WalletFundingFeeTransportOptions['approveDisclosure']=(q,signal)=>{
 if(q.operation!=='DISCLOSE_SIGNED_FUNDING_FEE'||q.service_can_broadcast!==true)throw Error('Could not verify fee disclosure');
 return fundingConsent('Disclose your signed fee transaction','The chain service may broadcast immediately after receiving the signed transaction. Declining broadcast later cannot reverse the disclosure. Continue monitoring the original funding and refund.',[['kind',q.kind],['Chain service',q.endpoint],['txid',q.txid],['wtxid',q.wtxid],['Original trade',q.trade_id],['Candidate',q.candidate_context],['Current cost strategy',JSON.stringify(q.fee_policy)]],q.expires_at_utc,signal);
};
export function approveFeeBroadcast(q:Parameters<WalletFundingFeeTransportOptions['approve']>[0],signal:AbortSignal,candidate:WalletFundingFeeCandidate){
 if(q.operation!=='BROADCAST_FUNDING_FEE'||q.review.candidate_context!==candidate.context||typeof q.review.expires_at_utc!=='string')throw Error('Could not verify the fee broadcast review');
 return fundingConsent('Broadcast your fee transaction','The disclosed transaction may already have been broadcast. Node acceptance alone does not establish confirmation, settlement, or inventory release. The wallet does not retry an unknown outcome automatically.',[['Exact Txid',candidate.txid],['kind',candidate.kind],['Broadcast digest',q.context],['Current evidence',JSON.stringify(q.review)]],q.review.expires_at_utc,signal);
}
