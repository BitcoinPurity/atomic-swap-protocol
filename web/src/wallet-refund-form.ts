import {signingUint} from './wallet-signing.js';
import type {FundingFeePolicy} from './chain-backend.js';
export type RefundForm={fee_sat:string;local_fee_cap:string;local_min_net_amount:string};
export type RefundFeeForm={target_blocks:string;min_sat_per_kvb:string;max_sat_per_kvb:string;require_estimate:boolean};
export function refundDraft(values:RefundForm):RefundForm{
 if(Object.keys(values).sort().join()!=='fee_sat,local_fee_cap,local_min_net_amount'||signingUint(values.fee_sat)===0n||signingUint(values.local_fee_cap)<signingUint(values.fee_sat)||signingUint(values.local_min_net_amount)===0n)throw Error('Refund signature parameter invalid');return {...values};
}
export function refundFeePolicy(values:RefundFeeForm):FundingFeePolicy{
 if(Object.keys(values).sort().join()!=='max_sat_per_kvb,min_sat_per_kvb,require_estimate,target_blocks'||typeof values.require_estimate!=='boolean'||signingUint(values.target_blocks)===0n||signingUint(values.target_blocks)>1008n||signingUint(values.min_sat_per_kvb)===0n||signingUint(values.max_sat_per_kvb)<signingUint(values.min_sat_per_kvb)||signingUint(values.max_sat_per_kvb)>2100000000000000n)throw Error('Refund dispatch cost policy is ineffective.');return {...values};
}
