import assert from 'node:assert/strict';
import {verifyMarketProof} from './wallet-market-proof.mjs';

export function verifyMultiTakerMarketProof(proof,side,initiator){
 assert.equal(proof.format,'purity-wallet-market-two-takers-v1');
 assert.equal(proof.trades.length,2);assert.equal(proof.maker_states.length,2);
 const records=proof.trades.map(p=>{verifyMarketProof(p,side,initiator,'200000000');return p.market_transcript;});
 assert.deepEqual(records[1].order,records[0].order);
 for(const select of [p=>p.take.author_pubkey,p=>p.take.event_id,p=>p.accept.event_id,p=>p.accept.payload.trade_id,p=>p.accept.payload.agreement_id,p=>p.accept.payload.settlement.secret_hash])assert.notEqual(select(records[0]),select(records[1]));
 const keys=records.map(p=>['first','second'].flatMap(leg=>['redeem_pubkey','refund_pubkey'].map(key=>p.accept.payload.settlement[leg][key])));
 assert.equal(new Set(keys.flat()).size,8);
 for(const p of records){assert.equal(p.accept.payload.settlement.secret_size,'32');assert.match(p.accept.payload.settlement.secret_hash,/^[0-9a-f]{64}$/);}
 const order=records[0].order;
 for(const [i,state] of proof.maker_states.entries()){
  assert.equal(state.funds_authorized,false);const ledger=JSON.parse(state.ledger_json);
  assert.equal(ledger.format,'purity-browser-maker-ledger-v1');assert.equal(ledger.order_id,order.event_id);assert.equal(ledger.maker_pubkey,order.author_pubkey);assert.deepEqual(JSON.parse(ledger.order_json),order);assert.equal(ledger.closed,false);
  assert.equal(ledger.remaining_amount,'200000000');assert.equal(ledger.reserved_amount,String(BigInt(i+1)*100000000n));assert.equal(ledger.available_amount,String(BigInt(1-i)*100000000n));assert.equal(ledger.entries.length,i+1);assert.equal(state.outbox.length,i+1);
  for(let j=0;j<=i;j++){
   const entry=ledger.entries[j],out=state.outbox[j],r=records[j];assert.equal(entry.kind,'Accept');assert.deepEqual(JSON.parse(entry.take_json),r.take);assert.deepEqual(JSON.parse(entry.accept_json),r.accept);
   assert.equal(out.action_id,r.accept.event_id+':ACCEPT');assert.deepEqual(JSON.parse(out.event_json),r.accept);assert.equal(out.transport_authorized,false);assert.match(out.session_id,/^[0-9a-f]{64}$/);
  }
 }
 assert.notEqual(proof.maker_states[1].outbox[0].session_id,proof.maker_states[1].outbox[1].session_id);
 assert.deepEqual(proof.first_accept_after,records[0].accept);assert.deepEqual(proof.cold_maker_state,proof.maker_states[1]);
 return true;
}
