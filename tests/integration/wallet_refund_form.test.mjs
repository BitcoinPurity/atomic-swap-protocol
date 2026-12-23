import test from 'node:test';
import assert from 'node:assert/strict';
import {refundDraft,refundFeePolicy} from '../../web/dist/wallet-refund-form.js';
test('refund form preserves canonical integer fees/caps/net amounts and bounded explicit fee policy',()=>{
 const values={fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'1'};assert.deepEqual(refundDraft(values),values);assert.deepEqual(refundFeePolicy({target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false}),{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false});
});
test('refund form rejects ambiguous/overflow numbers, altered fields and unsafe fee bounds',()=>{
 const good={fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'1'};for(const change of [{fee_sat:'01'},{fee_sat:'1e3'},{fee_sat:'18446744073709551616'},{fee_sat:1000},{fee_sat:'0'},{local_fee_cap:'999'},{local_min_net_amount:'0'},{leg:'second'}])assert.throws(()=>refundDraft({...good,...change}));
 const policy={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false};for(const change of [{target_blocks:'0'},{target_blocks:'1009'},{min_sat_per_kvb:'0'},{max_sat_per_kvb:'999'},{max_sat_per_kvb:'2100000000000001'},{require_estimate:'false'},{extra:true}])assert.throws(()=>refundFeePolicy({...policy,...change}));
});
