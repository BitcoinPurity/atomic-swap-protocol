import test from 'node:test';
import assert from 'node:assert/strict';
import * as funding from '../../web/dist/wallet-funding.js';
const binding={binding_id:'11'.repeat(32),trade_id:'22'.repeat(32),agreement_id:'33'.repeat(32)},id='44'.repeat(32),nonce='55'.repeat(32);
const record={format:'purity-local-wallet-funding-disclosure-v1',nonce,session_id:id,...binding,operation:'QUEUE_FUNDING',endpoint:'https://chain.example/v1/query',txid:'66'.repeat(32),wtxid:'77'.repeat(32),request_digest:'88'.repeat(32),fee_policy:{target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false},approved_at_utc:'100',expires_at_utc:'130',status:'approved',attempts:[],closed_at_utc:null,result:null};
test('local funding disclosure history validates exact identity, scope and completed queue without granting current authority',()=>{
 assert.deepEqual(funding.validateFundingDisclosure(record,binding,id,nonce),record);
 const done={...record,status:'completed',attempts:[{op:'funding_preflight',started_at_utc:'101'}],closed_at_utc:'102',result:{action_id:'funding:'+record.txid}};
 assert.deepEqual(funding.validateFundingDisclosure(done,binding,id,nonce),done);
});
test('disclosure history rejects ambiguous state, wrong identity, unbounded budget, credentials and malformed fee policy',()=>{
 assert.equal(typeof funding.validateFundingDisclosure,'function');
 for(const change of [{nonce:'99'.repeat(32)},{session_id:'99'.repeat(16)},{expires_at_utc:'131'},{endpoint:'https://user:password@chain.example/api'},{status:'attempted'},{result:{action_id:'funding:'+record.txid}},{attempts:[{op:'broadcast',started_at_utc:'101'}]},{fee_policy:{...record.fee_policy,require_estimate:'false'}},{extra:true}])assert.throws(()=>funding.validateFundingDisclosure({...record,...change},binding,id,nonce));
});
