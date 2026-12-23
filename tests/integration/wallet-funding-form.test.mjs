import test from 'node:test';
import assert from 'node:assert/strict';
const locator={root_height:'2',root_vout:'0',outpoint_txid:'aa'.repeat(32),outpoint_vout:'0',steps:[]};
const values={locators_json:JSON.stringify([locator]),fee_sat:'1000',local_fee_cap:'1000',local_cpfp_reserve:'12000',first_funding_height:'',max_own_amount:'100000000',min_root_depth:'1',min_first_confirmations:'1',min_first_chainwork_delta:'1',max_fee_sat:'1000',max_tip_age_seconds:'30',min_refund_headroom_seconds:'3600'};
test('funding form preserves exact integers and positive ancestry locators without assigning authority',async()=>{
 const {fundingDraft}=await import('../../web/dist/wallet-funding-form.js');const d=fundingDraft(values,'Initiator');assert.deepEqual(d.locators,[locator]);assert.equal(d.fee_sat,'1000');assert.equal(d.policy.max_own_amount,'100000000');assert.equal(d.first_funding_height,undefined);assert.equal(fundingDraft({...values,first_funding_height:'102'},'Participant').first_funding_height,'102');
});
test('funding form rejects ambiguity, duplicate inputs, private fields, overflow and role mismatch',async()=>{
 const {fundingDraft}=await import('../../web/dist/wallet-funding-form.js');for(const v of [{...values,fee_sat:'01000'},{...values,fee_sat:'1001'},{...values,max_fee_sat:'999'},{...values,min_root_depth:'0'},{...values,max_own_amount:'18446744073709551616'},{...values,locators_json:'[]'},{...values,locators_json:JSON.stringify([locator,locator])},{...values,locators_json:JSON.stringify([{...locator,key:'secret'}])},{...values,locators_json:JSON.stringify([{...locator,steps:[{txid:'ab'.repeat(32),height:2,next_output_vout:'0'}]}])},{...values,first_funding_height:'102'}])assert.throws(()=>fundingDraft(v,'Initiator'));assert.throws(()=>fundingDraft(values,'Participant'));assert.throws(()=>fundingDraft(values,'unknown'));
});
