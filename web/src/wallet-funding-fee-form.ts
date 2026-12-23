import {signingUint} from './wallet-signing.js';
import {fundingInputLocators} from './wallet-funding-form.js';
export type FundingFeeForm={kind:string;locators_json:string;fee_cap:string;min_fee_increment_sat:string;min_net_amount:string;max_quote_age_seconds:string;target_blocks:string;min_sat_per_kvb:string;max_sat_per_kvb:string;require_estimate:boolean;local_abort:boolean};
export function fundingFeeDraft(v:FundingFeeForm){
 const bad=()=>Error('Cost forms are invalid.; The cancellation of funds must be expressly terminated.');
 if(!['CPFP','CANCEL'].includes(v.kind)||typeof v.local_abort!=='boolean'||v.kind==='CANCEL'&&!v.local_abort||typeof v.require_estimate!=='boolean')throw bad();
 for(const key of ['fee_cap','min_fee_increment_sat','min_net_amount','max_quote_age_seconds','target_blocks','min_sat_per_kvb','max_sat_per_kvb'] as const)if(signingUint(v[key])===0n)throw bad();
 if(signingUint(v.max_quote_age_seconds)>30n||signingUint(v.target_blocks)>1008n||signingUint(v.max_sat_per_kvb)<signingUint(v.min_sat_per_kvb)||signingUint(v.max_sat_per_kvb)>2100000000000000n||signingUint(v.min_fee_increment_sat)>signingUint(v.fee_cap))throw bad();
 return {kind:v.kind as 'CPFP'|'CANCEL',input_locators:fundingInputLocators(v.locators_json),fee_cap:v.fee_cap,min_fee_increment_sat:v.min_fee_increment_sat,min_net_amount:v.min_net_amount,max_quote_age_seconds:v.max_quote_age_seconds,local_abort:v.kind==='CANCEL',fee_policy:{target_blocks:v.target_blocks,min_sat_per_kvb:v.min_sat_per_kvb,max_sat_per_kvb:v.max_sat_per_kvb,require_estimate:v.require_estimate}};
}
