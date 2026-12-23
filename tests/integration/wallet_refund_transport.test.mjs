import test from 'node:test';
import assert from 'node:assert/strict';
import {validateRefundDisclosure} from '../../web/dist/wallet-refund-transport.js';
const id='11'.repeat(32),nonce='22'.repeat(32),binding={binding_id:'33'.repeat(32),trade_id:'44'.repeat(32),agreement_id:'55'.repeat(32),role:'Initiator',terms:{first:{chain_profile:'66'.repeat(32)}}};
const base={format:'purity-local-wallet-refund-disclosure-v1',nonce,session_id:id,binding_id:binding.binding_id,trade_id:binding.trade_id,agreement_id:binding.agreement_id,operation:'BROADCAST_REFUND',leg:'first',chain_profile:'66'.repeat(32),funding_txid:'77'.repeat(32),endpoint:'https://chain.example/v1/query',txid:'88'.repeat(32),wtxid:'99'.repeat(32),request_digest:'aa'.repeat(32),fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},approved_at_utc:'10',expires_at_utc:'40',status:'approved',attempts:[],closed_at_utc:null,result:null};
test('refund disclosure validates original context endpoint expiry and accurate attempt/delivery states',()=>{
 assert.equal(validateRefundDisclosure(base,binding,id,nonce),base);
 const attempted={...base,status:'attempted',attempts:[{op:'funding_preflight',started_at_utc:'11'}]};assert.equal(validateRefundDisclosure(attempted,binding,id,nonce),attempted);
 for(const state of ['accepted','unknown','rejected']){const done={...attempted,status:'completed',attempts:[...attempted.attempts,{op:'broadcast',started_at_utc:'12'}],closed_at_utc:'13',result:{state,txid:base.txid,...(state==='rejected'?{code:-26}:{})}};assert.equal(validateRefundDisclosure(done,binding,id,nonce),done);}
 assert.equal(validateRefundDisclosure({...base,status:'unknown',closed_at_utc:'11'},binding,id,nonce).attempts.length,0);
});
test('cross operation/leg grants, malformed fees, replay context and fabricated deliveries fail',()=>{
 for(const change of [{operation:'BROADCAST_FUNDING'},{leg:'second'},{chain_profile:'aa'.repeat(32)},{session_id:'bb'.repeat(32)},{nonce:'cc'.repeat(32)},{endpoint:'https://chain.example/v1/query?token=x'},{expires_at_utc:'41'},{status:'completed',closed_at_utc:'12',result:{state:'accepted',txid:base.txid}},{status:'unknown',closed_at_utc:'12',result:{state:'accepted',txid:base.txid}},{fee_policy:{...base.fee_policy,max_sat_per_kvb:'999'}},{attempts:[{op:'funding_preflight',started_at_utc:'40'}],status:'attempted'}])assert.throws(()=>validateRefundDisclosure({...base,...change},binding,id,nonce));
});
