import test from 'node:test';
import assert from 'node:assert/strict';
import {ownedRefundSignature} from '../../web/dist/wallet-refund.js';
const parameters={fee_sat:'1000',local_fee_cap:'1000',local_min_net_amount:'1'},signature='30060101010101';
const signed={status:'signed',body:{operation:'SIGN_HTLC_SPEND',request_json:JSON.stringify({...parameters,leg:'second',branch:'refund',funding_txid:'ab'.repeat(32),funding_vout:'0'})},result_json:JSON.stringify({signature_hex:signature})};
const frozen={leg:'second',txid:'ab'.repeat(32)};
test('refund queue ties its exact parameters and signature to an owned completed signing record',()=>{
 assert.equal(ownedRefundSignature(JSON.stringify({...parameters,signature_hex:signature}),[signed],frozen),signed);
 for(const history of [[],[{...signed,status:'approved'}],[{...signed,body:{...signed.body,operation:'SIGN_FUNDING'}}],[{...signed,result_json:JSON.stringify({signature_hex:'30060101010201'})}]])assert.throws(()=>ownedRefundSignature(JSON.stringify({...parameters,signature_hex:signature}),history,frozen));
});
test('a signature for another outpoint branch leg or fee cannot authorize the current refund queue',()=>{
 for(const change of [{funding_txid:'cd'.repeat(32)},{funding_vout:'1'},{branch:'redeem'},{leg:'first'},{fee_sat:'999'},{local_fee_cap:'1001'},{local_min_net_amount:'2'}]){
  const history=[{...signed,body:{...signed.body,request_json:JSON.stringify({...JSON.parse(signed.body.request_json),...change})}}];assert.throws(()=>ownedRefundSignature(JSON.stringify({...parameters,signature_hex:signature}),history,frozen));
 }
 for(const change of [{fee_sat:'01'},{fee_sat:'18446744073709551616'},{fee_sat:1000},{secret_hex:'ff'.repeat(32)}])assert.throws(()=>ownedRefundSignature(JSON.stringify({...parameters,signature_hex:signature,...change}),[signed],frozen));
});
