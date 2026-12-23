import assert from 'node:assert/strict';
import {test} from 'node:test';
import {verifyStallGate} from '../regtest/verify_native_stalled_reveal.mjs';

function fixture(leg='first',creator=0) {
 const terms={trade_id:'aa'.repeat(32),first:{refund_locktime:'1800007200'},second:{refund_locktime:'1800003600'}};
 const tip=leg=>({blocks:102,bestblockhash:(leg==='first'?'bb':'cc').repeat(32),mediantime:1800000000});
 const chain=leg=>({tip:tip(leg),funding:{confirmations:1},mempool:[],utxo:{confirmations:1}});
 const before={first:chain('first'),second:chain('second')},after=structuredClone(before),other=leg==='first'?'second':'first';
 after[other].tip.blocks++;after[other].tip.bestblockhash='dd'.repeat(32);after[other].funding.confirmations++;
 const probes=()=>Array.from({length:2},()=>({secret_exposure_possible:false,observed_secret:false,queued_second_redeem_txid:null,queued_first_redeem_txid:null}));
 const e={scope:'native-stalled-reveal-refunds-v1',creator,stalled_leg:leg,before,after_risk:after,
  before_probes:probes(),after_risk_probes:probes(),final_probes:probes(),
  required_confirmations:2,policy:{reveal:{first:{min_confirmations:leg==='first'?2:1},second:{min_confirmations:leg==='second'?2:1}}},
  gate_rows:Array.from({length:2},(_,n)=>[{backend_errors:0,second_redeem_preparations:n===creator?[{trade_id:terms.trade_id,status:'preparation_rejected'}]:[]}]),
  gate_broadcast_delta:{bitcoin:0,purity:0},gate_quote_delta:{bitcoin:0,purity:0},
  gate_methods:{bitcoin:['getblockheader','gettxout'],purity:['getblockheader','gettxout']},
  mock_time:Number(terms[leg].refund_locktime)+2,waiting_tip:tip(leg),restarted_tip:tip(leg),
  waiting_rows:Array.from({length:2},()=>[{refund_preparations:[{trade_id:terms.trade_id,status:'waiting_for_lock'}]}]),
  waiting_mempool:[],restart_wait_rows:[[{refund_preparations:[{trade_id:terms.trade_id,status:'waiting_for_lock'}]}]],
  inventory_before:{remaining:100,reserved:50,trades:{},closed:false},inventory_final:{remaining:100,reserved:50,trades:{},closed:true},
  refunds:{first:{txid:'ee'.repeat(32),confirmed:{confirmations:1}},second:{confirmed:{confirmations:1}}},
  recovery:{source_before:{writer_epoch:10,sealed_rows:[10,[['trade',1,'ciphertext']],[]]},source_after:{writer_epoch:11,sealed_rows:[11,[['trade',1,'ciphertext']],[]]},ordinary_rejected_rows:[{refund_preparations:[{trade_id:terms.trade_id,status:'local_policy_rejected'}]}],
   imported:{recovery_only:true,pending_count:0},denied_prepare:{exit_code:0,result:{status:'not_approved'}},
   prepared:{exit_code:0,result:{status:'staged',txid:'ee'.repeat(32)}},
   denied_dispatch:{exit_code:0,result:{dispatch:{state:'not_approved'}}},
   sent:{exit_code:0,result:{dispatch:{state:'broadcast',outcome:{state:'accepted',txid:'ee'.repeat(32)}}}},
   final:{recovery_only:true,pending_count:0,emergency_refund_count:1,
    dispatch:{state:'observed',status:{state:'confirmed_spend',refund:true,txid:'ee'.repeat(32)}}},
   broadcasts:{denied_prepare:0,prepared:0,denied_dispatch:0,sent:1,final:0}}};
 return {e,terms};
}
test('accessible stalled chain rejects first reveal and requires MTP for refunds in all role/leg configurations',()=>{
 for(const leg of ['first','second'])for(const creator of [0,1]){const {e,terms}=fixture(leg,creator);assert.equal(verifyStallGate(e,terms),leg);}
});
test('stall evidence cannot claim progressing chain, secret exposure, fee/signing effects or early refunds',()=>{
 for(const change of [e=>{e.after_risk.first.tip.blocks++;},e=>{e.required_confirmations=1;},
  e=>{e.after_risk.second.tip.blocks=102;},e=>{e.after_risk_probes[0].secret_exposure_possible=true;},
  e=>{e.final_probes[1].observed_secret=true;},e=>{e.gate_quote_delta.purity=1;},
  e=>{e.gate_broadcast_delta.bitcoin=1;},e=>{e.gate_methods.purity.push('signrawtransactionwithkey');},
  e=>{e.gate_rows[0][0].second_redeem_preparations=[];},e=>{e.waiting_tip.mediantime=1800007201;},
  e=>{e.restarted_tip.blocks++;},e=>{e.waiting_mempool=['ff'.repeat(32)];},
  e=>{e.waiting_rows[0][0].refund_preparations[0].status='queued';},e=>{e.inventory_final.reserved=0;},
  e=>{e.refunds.second.confirmed.confirmations=0;}]) {
  const {e,terms}=fixture();change(e);assert.throws(()=>verifyStallGate(e,terms));
 }
});

test('paused Initiator refund requires separate isolated preparation and dispatch approval',()=>{
 for(const change of [e=>{delete e.recovery;},e=>{e.recovery.imported.recovery_only=false;},
  e=>{e.recovery.ordinary_rejected_rows[0].refund_preparations[0].status='queued';},
  e=>{e.recovery.denied_prepare.result.status='staged';},e=>{e.recovery.denied_dispatch.result.dispatch.state='broadcast';},
  e=>{e.recovery.prepared.result.txid='ff'.repeat(32);},e=>{e.recovery.sent.result.dispatch.outcome.state='unknown';},
  e=>{e.recovery.final.recovery_only=false;},e=>{e.recovery.final.pending_count=1;},
  e=>{e.recovery.final.dispatch.status.refund=false;},e=>{e.recovery.broadcasts.denied_dispatch=1;},
  e=>{e.recovery.broadcasts.final=1;}]) {
  const {e,terms}=fixture();change(e);assert.throws(()=>verifyStallGate(e,terms));
 }
});

test('export takeover changes writer epoch once while preserving all source ciphertext rows',()=>{
 for(const change of [e=>{e.recovery.source_after.writer_epoch=10;},e=>{e.recovery.source_after.writer_epoch=12;},
  e=>{e.recovery.source_after.sealed_rows[1][0][2]='changed';},e=>{e.recovery.source_after.sealed_rows[2].push('new-action');}]) {
  const {e,terms}=fixture();change(e);assert.throws(()=>verifyStallGate(e,terms));
 }
});
