import test from 'node:test';
import assert from 'node:assert/strict';
import {validateFirstRedeemDisclosure} from '../../web/dist/wallet-first-redeem-transport.js';
const id='11'.repeat(32),nonce='22'.repeat(32),binding={binding_id:'33'.repeat(32),trade_id:'44'.repeat(32),agreement_id:'55'.repeat(32),role:'Initiator',terms:{second:{chain_profile:'66'.repeat(32)}}},fee={target_blocks:'6',min_sat_per_kvb:'1000',max_sat_per_kvb:'10000',require_estimate:false};
const base={format:'purity-local-wallet-first-redeem-disclosure-v1',nonce,session_id:id,binding_id:binding.binding_id,trade_id:binding.trade_id,agreement_id:binding.agreement_id,operation:'BROADCAST_REDEEM',leg:'second',chain_profile:'66'.repeat(32),funding_txid:'77'.repeat(32),endpoint:'https://chain.example/v1/query',txid:'88'.repeat(32),wtxid:'99'.repeat(32),request_digest:'aa'.repeat(32),raw_digest:'ab'.repeat(32),exposure_id:'ac'.repeat(32),policy:{first_fee:fee,second_fee:fee,first_node_version:'310100',second_node_version:'290400',require_full_rbf:false},approved_at_utc:'10',expires_at_utc:'40',status:'approved',attempts:[],closed_at_utc:null,result:null};
test('first redeem disclosure binds exposure, raw digest and exact endpoint with accurate delivery states',()=>{
 assert.equal(validateFirstRedeemDisclosure(base,binding,id,nonce),base);
 const attempted={...base,status:'attempted',attempts:[{op:'funding_preflight',started_at_utc:'11'}]};assert.equal(validateFirstRedeemDisclosure(attempted,binding,id,nonce),attempted);
 for(const state of ['accepted','unknown','rejected']){const done={...attempted,status:'completed',attempts:[...attempted.attempts,{op:'broadcast',started_at_utc:'12'}],closed_at_utc:'13',result:{state,txid:base.txid,...(state==='rejected'?{code:-26}:{})}};assert.equal(validateFirstRedeemDisclosure(done,binding,id,nonce),done);}
 assert.equal(validateFirstRedeemDisclosure({...base,status:'unknown',closed_at_utc:'11'},binding,id,nonce).attempts.length,0);
});
test('first redeem disclosure rejects foreign role, wrong operation, plaintext and fabricated receipt',()=>{
 assert.throws(()=>validateFirstRedeemDisclosure(base,{...binding,role:'Participant'},id,nonce));
 for(const change of [{operation:'BROADCAST_REFUND'},{leg:'first'},{chain_profile:'ab'.repeat(32)},{nonce:'ff'.repeat(32)},{raw_digest:'00'},{secret_hex:'01'.repeat(32)},{endpoint:'https://chain.example/v1/query?token=x'},{expires_at_utc:'41'},{policy:{...base.policy,first_node_version:'0'}},{policy:{...base.policy,second_fee:{...fee,max_sat_per_kvb:'999'}}},{status:'completed',closed_at_utc:'12',result:{state:'accepted',txid:base.txid}},{status:'unknown',closed_at_utc:'12',result:{state:'accepted',txid:base.txid}}])assert.throws(()=>validateFirstRedeemDisclosure({...base,...change},binding,id,nonce));
});
