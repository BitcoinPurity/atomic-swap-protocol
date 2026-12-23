import {signingUint} from './wallet-signing.js';
import {refundDraft,refundFeePolicy,type RefundForm,type RefundFeeForm} from './wallet-refund-form.js';
export const participantRiskFields=['min_confirmations','min_chainwork_delta','mtp_advance','mtp_lag','confirmation_budget','observation_budget','reorg_margin','fee_bump_margin','max_age'] as const;
export type ParticipantRiskForm=Record<typeof participantRiskFields[number],string>&{require_mempool:boolean;require_replacement:boolean};
export type ParticipantRedeemForm=RefundForm&{clock_uncertainty:string;allow_refund_race:boolean;policy:ParticipantRiskForm;fee_policy:RefundFeeForm};
type Binding={role:string;terms:Readonly<Record<string,unknown>>};
export function participantRedeemDraft(v:ParticipantRedeemForm,b:Binding):ParticipantRedeemForm{
 const bad=()=>Error('Participant Exchange Form Invalid');if(b.role!=='Participant'||!v||Object.keys(v).sort().join()!=='allow_refund_race,clock_uncertainty,fee_policy,fee_sat,local_fee_cap,local_min_net_amount,policy'||typeof v.allow_refund_race!=='boolean')throw bad();refundDraft({fee_sat:v.fee_sat,local_fee_cap:v.local_fee_cap,local_min_net_amount:v.local_min_net_amount});refundFeePolicy(v.fee_policy);
 if(signingUint(v.clock_uncertainty)<signingUint((b.terms.risk as Record<string,string>).clock_uncertainty_seconds))throw bad();const p=v.policy;if(!p||Object.keys(p).sort().join()!==[...participantRiskFields,'require_mempool','require_replacement'].sort().join()||typeof p.require_mempool!=='boolean'||typeof p.require_replacement!=='boolean')throw bad();for(const k of participantRiskFields)signingUint(p[k]);if(signingUint(p.min_confirmations)===0n||signingUint(p.min_confirmations)>0xffffffffn||signingUint(p.confirmation_budget)===0n||signingUint(p.observation_budget)===0n||signingUint(p.max_age)===0n||signingUint(p.max_age)>30n)throw bad();return structuredClone(v);
}
export function participantRedeemRequests(values:ParticipantRedeemForm,b:Binding){const {fee_policy,...parameters}=participantRedeemDraft(values,b);return {parameters_json:JSON.stringify(parameters),fee_policy};}
