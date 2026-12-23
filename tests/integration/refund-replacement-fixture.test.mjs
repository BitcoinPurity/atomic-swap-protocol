import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {environment} from '../helpers/browser-funding-runtime.mjs';
import {matureRefund,refundRequest,refundReview} from '../helpers/refund-review.mjs';
const wasm=createRequire(import.meta.url)('../../target/wasm-node/purity_wasm.js');
test('replacement fixture creates independently matching signed lower-fee parent and capped replacement on both chains',()=>{
 for(const leg of ['first','second']){
  const e=environment('SELL','maker',leg);matureRefund(e.f,leg);
  const parent=refundRequest(e.f,leg,{fee_sat:'500'}),next=refundRequest(e.f,leg,{fee_sat:'1000'});
  assert.equal(parent.request.fee_sat,'500');assert.notEqual(parent.expected.txid,next.expected.txid);
  for(const value of [parent,next]){const r=refundReview(e.f,leg,value.request);try{const record=JSON.parse(r.finish(e.f.now));assert.equal(record.signed_tx_hex,value.expected.raw);assert.equal(record.txid,value.expected.txid);assert.equal(record.fee_sat,value.request.fee_sat);}finally{r.free();}}
  assert.throws(()=>refundRequest(e.f,leg,{fee_sat:'1001'}));
 }
});
