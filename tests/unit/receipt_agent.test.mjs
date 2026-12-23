import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {verifyNativeReceiptAgents} from '../regtest/verify_multi_taker.mjs';

function example() {
 const p=JSON.parse(gunzipSync(readFileSync('tests/fixtures/protocol-history/phase6-receipt-transport-2026-10-07/forward-final.json.gz')));
 p.native_receipt_agents=[];
 for(let trade_index=0;trade_index<2;trade_index++)for(const party of [0,1]) {
  const made=p.local_receipt_proposals.find(r=>r.trade_index===trade_index&&r.party===party&&r.kind==='created');
  const e=made.receipt.proposal_event,proof=p.live_receipts[trade_index*2+party].receipt;
  const history=made.local_receipt_proposals,decoded=p.local_receipt_transports.find(r=>r.trade_index===trade_index&&r.party===party&&r.mode==='single_accept').decoded[0];
  const cases=['default_disabled','review_only','wrong_approval','created_not_sent','creation_revoked','cached_not_renewed','send_only','restart_revoked'].map((kind,i)=>({kind,
   cycle:{receipt_proposals:i===0?[]:[{trade_id:e.payload.trade_id,receipt_id:proof.receipt_id,receipt_body:proof.receipt_body,
    status:i===2?'approval_mismatch':i===3?'prepared':i===5?'already_prepared':'candidate',...([3,5].includes(i)?{event:e}:{})}],
    relay_outbox:i===6?[{status:{message_type:'RECEIPT_PROPOSE',status:'transport_accepted',attempts:2,accepted_relays:2}}]:[]},
   snapshot:{local_receipt_proposals:i<3?null:history,latest_proposal_unacked:i<3?null:i<6,
    pending_proposals:i>=3&&i<6?made.pending_proposals:[],public_receipt_signing_or_publication:false},
   decoded:i<6?[[],[]]:[decoded,decoded],
   receipt_config:{trade_id:e.payload.trade_id,...([3,6].includes(i)?{send_receipt_proposals:true}:{}),
    ...(i>0?{receipt_proposal:{...([2,3,5].includes(i)?{approve:{receipt_id:i===2?'ab'.repeat(32):proof.receipt_id,
     lifetime_seconds:i===5?600:3600}}:{})}}:{})}}));
  p.native_receipt_agents.push({trade_index,party,cases,source_unchanged:true});
 }
 return p;
}

test('native receipt report separates review, exact creation and transport without renewal',()=>{
 assert.deepEqual(verifyNativeReceiptAgents(example()),{native_receipt_agents:4,native_receipt_agent_cases:32});
});
test('native receipt report rejects early transmission, unauthorized signing and renewed cached events',()=>{
 for(const mutate of [r=>{r.cases[1].snapshot.local_receipt_proposals=r.cases[3].snapshot.local_receipt_proposals;},
  r=>{r.cases[3].decoded=r.cases[6].decoded;},r=>{r.cases[5].cycle.receipt_proposals[0].event.expires_at='1';},
  r=>{r.cases[6].snapshot.public_receipt_signing_or_publication=true;},r=>{r.source_unchanged=false;},
  r=>{r.cases[2].cycle.receipt_proposals[0].receipt_id='ab'.repeat(32);}]) {
  const p=example();mutate(p.native_receipt_agents[0]);assert.throws(()=>verifyNativeReceiptAgents(p));
 }
});
