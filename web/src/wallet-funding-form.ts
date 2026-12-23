import {signingUint} from './wallet-signing.js';
import type {IsolatedInputLocator} from './chain-backend.js';
import type {WalletFundingRiskPolicy} from './wallet-funding.js';
import type {FundingFeePolicy} from './chain-backend.js';

export const fundingPolicyFields=['max_own_amount','min_root_depth','min_first_confirmations','min_first_chainwork_delta','max_fee_sat','max_tip_age_seconds','min_refund_headroom_seconds'] as const;
export type FundingForm=Record<typeof fundingPolicyFields[number]|'locators_json'|'fee_sat'|'local_fee_cap'|'local_cpfp_reserve'|'first_funding_height',string>;
export function fundingDraft(values:FundingForm,role:string){
 const bad=()=>Error('The financial form is invalid.; Please enter a positive input path that regulates the integer and this transaction key');
 if(!['Initiator','Participant'].includes(role))throw bad();
 const policy={} as Record<typeof fundingPolicyFields[number],string>;
 for(const name of fundingPolicyFields){if(signingUint(values[name])===0n)throw bad();policy[name]=values[name];}
 for(const name of ['fee_sat','local_fee_cap','local_cpfp_reserve'] as const)if(signingUint(values[name])===0n)throw bad();
 if(signingUint(values.fee_sat)>signingUint(values.local_fee_cap)||signingUint(values.local_fee_cap)>signingUint(policy.max_fee_sat)||values.locators_json.length>65536)throw bad();
 const locators=fundingInputLocators(values.locators_json);
 if(role==='Initiator'&&values.first_funding_height!==''||role==='Participant'&&values.first_funding_height==='')throw bad();
 const height=role==='Participant'?values.first_funding_height:undefined;if(height!==undefined)signingUint(height);
 return {locators:locators as IsolatedInputLocator[],fee_sat:values.fee_sat,local_fee_cap:values.local_fee_cap,local_cpfp_reserve:values.local_cpfp_reserve,policy:policy as WalletFundingRiskPolicy,...(height===undefined?{}:{first_funding_height:height})};
}

export function fundingTransportDraft(values:FundingForm & {target_blocks:string;min_sat_per_kvb:string;max_sat_per_kvb:string;require_estimate:boolean},role:string){
 const plan=fundingDraft(values,role),target=signingUint(values.target_blocks),min=signingUint(values.min_sat_per_kvb),max=signingUint(values.max_sat_per_kvb);
 if(target===0n||target>1008n||min===0n||max<min||max>2100000000000000n||typeof values.require_estimate!=='boolean')throw Error('The cost strategy for sending funds is ineffective');
 const fee_policy:FundingFeePolicy={target_blocks:values.target_blocks,min_sat_per_kvb:values.min_sat_per_kvb,max_sat_per_kvb:values.max_sat_per_kvb,require_estimate:values.require_estimate};
 return {locators:plan.locators,fee_policy,...(plan.first_funding_height===undefined?{}:{first_funding_height:plan.first_funding_height})};
}

export function fundingInputLocators(raw:string):IsolatedInputLocator[]{
 const bad=()=>Error('Invalid path for entering funds');if(typeof raw!=='string'||raw.length>65536)throw bad();
 const locators:unknown=JSON.parse(raw);if(!Array.isArray(locators)||locators.length===0||locators.length>32)throw bad();
 const seen=new Set<string>();
 for(const l of locators){
  if(!l||Object.keys(l).sort().join()!=='outpoint_txid,outpoint_vout,root_height,root_vout,steps'||typeof l.outpoint_txid!=='string'||!/^[0-9a-f]{64}$/.test(l.outpoint_txid)||!Array.isArray(l.steps)||l.steps.length>128)throw bad();
  for(const name of ['root_height','root_vout','outpoint_vout'])signingUint(l[name]);
  for(const s of l.steps){if(!s||Object.keys(s).sort().join()!=='height,next_output_vout,txid'||typeof s.txid!=='string'||!/^[0-9a-f]{64}$/.test(s.txid))throw bad();signingUint(s.height);signingUint(s.next_output_vout);}
  const key=l.outpoint_txid+':'+l.outpoint_vout;if(seen.has(key))throw bad();seen.add(key);
 }
 return locators as IsolatedInputLocator[];
}
